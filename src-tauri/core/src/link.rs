//! Keeps an iPhone and a computer the same, directly over the home network.
//!
//! The computer holds the main copy. The phone writes each change into a log (`sync_ops`) in the same
//! database transaction as the change itself. When the two meet, the computer performs the logged commands
//! on its own data, inside its own checks, and then hands back its whole encrypted database. So changes made
//! on both sides while apart are all kept, and the books are balanced by the same engine as ever.
//!
//! Pairing: the computer shows a one-time code. SPAKE2 turns it into a strong key without revealing anything
//! that would let a listener guess the code. The phone then receives the computer's master key and a random
//! key of its own, which every later meeting uses in the same way. Nothing passes through any server.
use crate::{api::*, crypto::*, db, finance, font, util::*};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use spake2::{Ed25519Group, Identity, Password, Spake2};
use std::{
    collections::HashSet,
    fs,
    io::{Read, Write},
    net::{IpAddr, Ipv4Addr, SocketAddr, TcpListener, TcpStream, ToSocketAddrs},
    path::Path,
    sync::{atomic::{AtomicUsize, Ordering}, Arc, MutexGuard},
    thread,
    time::{Duration, Instant},
};

pub const PORT: u16 = 47625;
const HELLO: &[u8; 8] = b"PLOSLNK1";
const PROTO: i64 = 1;
const CODE_LIFE: Duration = Duration::from_secs(600);
const CODE_TRIES: u32 = 5;
const PIECE: usize = 1 << 20;
const LARGEST: usize = 1 << 30;

// ---------------------------------------------------------------- what each side remembers

#[derive(Serialize, Deserialize, Clone, Default)]
pub(crate) struct Peer { id: String, name: String, key: String, last: i64 }
/// `link.json`, sealed with the master key. It stays out of backups, so restoring one never moves a pairing.
#[derive(Serialize, Deserialize, Clone, Default)]
pub(crate) struct LinkFile { id: String, phone: bool, peers: Vec<Peer>, hosts: Vec<String> }
struct Code { secret: String, shown: String, until: Instant, tries: u32 }
#[derive(Default)]
pub(crate) struct LinkMem { file: Option<LinkFile>, code: Option<Code>, listening: bool, changes: u64, error: Option<String> }

pub fn is_phone(c: &Connection) -> bool { db::setting(c, "link_role").as_deref() == Some("phone") }

/// After restoring a backup: a phone's pending changes refer to records that may no longer be the same.
pub(crate) fn restored(c: &Connection) -> R<()> {
    c.execute_batch("DELETE FROM sync_ops; DELETE FROM sync_map; DELETE FROM sync_peers; DELETE FROM app_settings WHERE key LIKE 'link_%'")?;
    Ok(())
}

/// Settings that belong to one device. The first list never leaves it; the second is copied once, when pairing.
const OWN: &[&str] = &["app_version", "last_auto_backup", "auto_backup", "backup_keep", "backup_folder", "auto_update", "cloud_enabled", "cloud_url", "cloud_user", "cloud_pass"];
const LOOK: &[&str] = &["language", "theme", "calendar", "numerals", "week_start", "auto_lock"];

// ---------------------------------------------------------------- the phone's log

const TABLES: &[&str] = &["accounts", "categories", "transactions", "budgets", "debts", "savings_goals", "assets", "recurring_items", "tasks", "calendar_events",
    "goals", "goal_milestones", "habits", "notes", "documents", "attachments", "exchange_rates"];
fn tops(c: &Connection) -> R<Vec<i64>> {
    TABLES.iter().map(|t| scalar(c, &format!("SELECT MAX(id) FROM {t}"), &[])).collect()
}
fn made(c: &Connection, before: &[i64]) -> R<Vec<(&'static str, Vec<i64>)>> {
    let mut out = vec![];
    for (t, b) in TABLES.iter().zip(before) {
        let ids: Vec<i64> = rows(c, &format!("SELECT id FROM {t} WHERE id>?1 ORDER BY id"), &[b])?.iter().filter_map(|r| r.oi("id")).collect();
        if !ids.is_empty() { out.push((*t, ids)); }
    }
    Ok(out)
}
fn table(name: &str) -> Option<&'static str> { TABLES.iter().find(|t| **t == name).copied() }
/// Which arguments of a command name a record, and in which table.
fn refs(cmd: &str, a: &Value) -> Vec<(&'static str, &'static str)> {
    let mut v = vec![("account_id", "accounts"), ("to_account_id", "accounts"), ("category_id", "categories"), ("debt_id", "debts"), ("asset_id", "assets"), ("recurring_id", "recurring_items")];
    let id = match cmd {
        "save" | "delete" | "restore" => a.os("entity").and_then(|x| table(&x)),
        "tasks.toggle" => Some("tasks"),
        "habits.toggle" => Some("habits"),
        "goals.milestone" => Some("goal_milestones"),
        "recurring.post" | "recurring.skip" => Some("recurring_items"),
        "rates.delete" => Some("exchange_rates"),
        "attach.delete" => Some("attachments"),
        _ => None,
    };
    v.extend(id.map(|t| ("id", t)));
    v.push(("goal_id", if cmd == "savings.move" { "savings_goals" } else { "goals" }));
    if let Some(t) = match a.os("owner_type").as_deref() { Some("transaction") => Some("transactions"), Some("document") => Some("documents"), Some("asset") => Some("assets"), Some("debt") => Some("debts"), _ => None } {
        v.push(("owner_id", t));
    }
    v
}
fn born(c: &Connection, t: &str, id: i64) -> Option<String> {
    if t == "goal_milestones" { return None; }
    c.query_row(&format!("SELECT created_at FROM {t} WHERE id=?1"), [id], |r| r.get(0)).ok()
}
/// Run a command; on a paired phone, also remember it if it changed anything.
pub(crate) fn logged(c: &Connection, cmd: &str, a: &Value, f: impl FnOnce() -> R<Value>) -> R<Value> {
    if !is_phone(c) || cmd == "notifications.read" { return f(); }
    let mut a = a.clone();
    if cmd == "settings.set" {
        if let Some(o) = a.as_object_mut() { o.retain(|k, _| !OWN.contains(&k.as_str()) && !LOOK.contains(&k.as_str())); }
        if a.as_object().is_none_or(Map::is_empty) { return f(); }
    }
    let changes = || scalar(c, "SELECT total_changes()", &[]);
    let (n, before) = (changes()?, tops(c)?);
    let known: Vec<Value> = refs(cmd, &a).into_iter().filter_map(|(k, t)| a.oi(k).map(|id| json!({"k": k, "t": t, "id": id, "born": born(c, t, id)}))).collect();
    let r = f()?;
    if changes()? == n { return Ok(r); }
    let new: Map<String, Value> = made(c, &before)?.into_iter().map(|(t, ids)| (t.to_string(), json!(ids))).collect();
    c.execute("INSERT INTO sync_ops(at,body) VALUES(?1,?2)", params![now(), json!({"cmd": cmd, "args": a, "refs": known, "new": new}).to_string()])?;
    Ok(r)
}

// ---------------------------------------------------------------- the computer repeats it

fn ours(c: &Connection, dev: &str, r: &Value) -> R<i64> {
    let (t, id) = (table(&r.s("t")?).ok_or_else(|| e("INVALID_DATA"))?, r.i("id")?);
    let mut here = match c.query_row("SELECT ours FROM sync_map WHERE device=?1 AND tbl=?2 AND theirs=?3", params![dev, t, id], |x| x.get::<_, i64>(0)) {
        Ok(0) => return Err(e("LINK_SKIPPED")),
        Ok(x) => x,
        Err(_) => {
            // The number of a record erased for good can be given to a new one; its birth tells them apart.
            if born(c, t, id) != r.os("born") { return Err(e("NOT_FOUND")); }
            id
        }
    };
    // Editing a transaction replaces it, so follow it to its present form.
    while t == "transactions" {
        match c.query_row("SELECT replaced_by FROM transactions WHERE id=?1", [here], |x| x.get::<_, Option<i64>>(0))? { Some(n) => here = n, None => break }
    }
    Ok(here)
}
fn perform(c: &Connection, dir: &Path, dev: &str, op: &Value, erased: &mut Vec<String>) -> R<()> {
    let (cmd, mut a) = (op.s("cmd")?, op["args"].clone());
    for r in op["refs"].as_array().into_iter().flatten() { a[r.s("k")?.as_str()] = json!(ours(c, dev, r)?); }
    match cmd.as_str() {
        "attach.add" => {
            let blob = a.s("blob")?;
            if !is_blob(&blob) || !dir.join("files").join(&blob).exists() { return Err(e("LINK_FILE")); }
            attach_row(c, &a)?;
        }
        "attach.delete" => erased.push(attach_drop(c, a.i("id")?)?),
        "rates.online" => finance::save_rate(c, &a.s("currency")?, &a.date("date")?, a.i("rate_e12")?, "online")?,
        _ => { command(c, &cmd, &a)?; }
    }
    Ok(())
}
fn is_blob(s: &str) -> bool { s.len() == 32 && s.bytes().all(|b| b.is_ascii_hexdigit()) }
/// What to tell the user about a change that could not be carried over.
fn problem(op: &Value, x: &E) -> Value {
    let a = &op["args"];
    let name = ["description", "counterparty", "name", "title", "filename", "amount"].iter().find_map(|k| a.os(k)).unwrap_or_default();
    json!({"cmd": op["cmd"], "entity": a["entity"], "name": name, "code": x.code, "detail": x.detail})
}

// ---------------------------------------------------------------- the protected line

struct Line { s: TcpStream, tx: Key, rx: Key, n_tx: u64, n_rx: u64 }
fn cut(_: std::io::Error) -> E { e("LINK_CUT") }
fn nonce(n: u64) -> [u8; 24] { let mut b = [0; 24]; b[..8].copy_from_slice(&n.to_be_bytes()); b }
impl Line {
    fn new(s: TcpStream, shared: &[u8], caller: bool) -> Line {
        let k = |who: &str| -> Key { use sha2::Digest; let mut h = sha2::Sha256::new(); h.update(b"plos-link/"); h.update(who.as_bytes()); h.update([0]); h.update(shared); zeroize::Zeroizing::new(h.finalize().into()) };
        let (a, b) = (k("caller"), k("host"));
        if caller { Line { s, tx: a, rx: b, n_tx: 0, n_rx: 0 } } else { Line { s, tx: b, rx: a, n_tx: 0, n_rx: 0 } }
    }
    fn put(&mut self, d: &[u8]) -> R<()> {
        let c = seal_with(&self.tx, &nonce(self.n_tx), d)?;
        self.n_tx += 1;
        self.s.write_all(&c).map_err(cut)
    }
    fn take(&mut self, n: usize) -> R<Vec<u8>> {
        let mut b = vec![0; n + 16];
        self.s.read_exact(&mut b).map_err(cut)?;
        let d = open_with(&self.rx, &nonce(self.n_rx), &b).map_err(|_| e("LINK_REFUSED"))?;
        self.n_rx += 1;
        Ok(d)
    }
    fn send(&mut self, d: &[u8]) -> R<()> {
        self.put(&(d.len() as u64).to_be_bytes())?;
        for p in d.chunks(PIECE) { self.put(p)?; }
        self.s.flush().map_err(cut)
    }
    fn recv(&mut self) -> R<Vec<u8>> {
        let n = u64::from_be_bytes(self.take(8)?.try_into().map_err(|_| e("LINK_CUT"))?) as usize;
        if n > LARGEST { return Err(e("LINK_CUT")); }
        let mut out = Vec::new();
        while out.len() < n { let k = (n - out.len()).min(PIECE); out.extend(self.take(k)?); }
        Ok(out)
    }
    fn say(&mut self, v: &Value) -> R<()> { self.send(v.to_string().as_bytes()) }
    /// The other side's answer; an error it reports becomes an error here.
    fn hear(&mut self) -> R<Value> {
        let v: Value = serde_json::from_slice(&self.recv()?)?;
        match v.os("error") { Some(x) => Err(ed(&x, v.os("detail").unwrap_or_default())), None => Ok(v) }
    }
}
fn quick(s: &TcpStream, secs: u64) -> R<()> {
    s.set_nodelay(true)?;
    s.set_read_timeout(Some(Duration::from_secs(secs)))?;
    s.set_write_timeout(Some(Duration::from_secs(secs)))?;
    Ok(())
}
const WHO: [&[u8]; 2] = [b"plos-phone", b"plos-computer"];
/// Phone side: prove knowledge of `secret` and agree on fresh keys.
fn call_up(mut s: TcpStream, pairing: bool, id: &str, secret: &str) -> R<Line> {
    quick(&s, 20)?;
    let (st, msg) = Spake2::<Ed25519Group>::start_a(&Password::new(secret), &Identity::new(WHO[0]), &Identity::new(WHO[1]));
    let mut b = HELLO.to_vec();
    b.push(pairing as u8);
    b.extend(id.as_bytes());
    b.extend(&msg);
    s.write_all(&b).map_err(cut)?;
    let mut a = [0u8; 34];
    s.read_exact(&mut a[..1]).map_err(cut)?;
    if a[0] != 0 { return Err(e("LINK_REFUSED")); }
    s.read_exact(&mut a[1..]).map_err(cut)?;
    let k = st.finish(&a[1..]).map_err(|_| e("LINK_REFUSED"))?;
    Ok(Line::new(s, &k, true))
}

// ---------------------------------------------------------------- addresses and the code

fn private(a: Ipv4Addr) -> bool { a.is_private() || (a.octets()[0] == 100 && a.octets()[1] & 0xc0 == 64) }
/// Addresses of this device on the local network, Wi-Fi and cable first.
#[cfg(unix)]
fn addresses() -> Vec<Ipv4Addr> {
    let mut v: Vec<(bool, Ipv4Addr)> = vec![];
    unsafe {
        let mut p: *mut libc::ifaddrs = std::ptr::null_mut();
        if libc::getifaddrs(&mut p) != 0 { return vec![]; }
        let mut q = p;
        while !q.is_null() {
            let i = &*q;
            if !i.ifa_addr.is_null() && (*i.ifa_addr).sa_family as i32 == libc::AF_INET && i.ifa_flags as i32 & libc::IFF_UP != 0 {
                let a = Ipv4Addr::from(u32::from_be((*(i.ifa_addr as *const libc::sockaddr_in)).sin_addr.s_addr));
                let name = std::ffi::CStr::from_ptr(i.ifa_name).to_string_lossy();
                // A VPN also has a private address, but the phone cannot reach it.
                if private(a) && !name.starts_with("utun") && !name.starts_with("tun") && !name.starts_with("docker") { v.push((!(name.starts_with("en") || name.starts_with("wl")), a)); }
            }
            q = i.ifa_next;
        }
        libc::freeifaddrs(p);
    }
    v.sort_by_key(|x| x.0);
    v.into_iter().map(|x| x.1).collect()
}
#[cfg(not(unix))]
fn addresses() -> Vec<Ipv4Addr> {
    // Asks the system which address it would use; nothing is sent.
    let a = std::net::UdpSocket::bind("0.0.0.0:0").and_then(|s| { s.connect("192.0.2.1:9")?; s.local_addr() });
    match a.map(|a| a.ip()) { Ok(IpAddr::V4(a)) if private(a) => vec![a], _ => vec![] }
}
fn own_name() -> String {
    #[cfg(unix)]
    unsafe {
        let mut b = [0u8; 256];
        if libc::gethostname(b.as_mut_ptr().cast(), 255) == 0 { return String::from_utf8_lossy(&b).trim_end_matches('\0').to_string(); }
    }
    std::env::var("COMPUTERNAME").unwrap_or_default()
}
fn own_hosts() -> Vec<String> {
    let mut v: Vec<String> = addresses().iter().map(|a| a.to_string()).collect();
    // The name keeps working when the router hands out another address.
    let n = own_name();
    let n = n.trim_end_matches(".local").split('.').next().unwrap_or("").to_string();
    if !n.is_empty() && n != "localhost" { v.push(format!("{n}.local")); }
    v
}
/// A private address as a number below 100,000,000, so that it fits in eight digits.
fn pack(a: Ipv4Addr) -> u32 {
    let n = u32::from(a);
    match a.octets() { [192, 168, ..] => n & 0xffff, [172, ..] => 65536 + (n & 0xfffff), [10, ..] => 1_114_112 + (n & 0xff_ffff), _ => 17_891_328 + (n & 0x3f_ffff) }
}
fn unpack(n: u32) -> Option<Ipv4Addr> {
    Some(Ipv4Addr::from(match n { 0..=65535 => 0xc0a8_0000 | n, 65536..=1_114_111 => 0xac10_0000 | (n - 65536), 1_114_112..=17_891_327 => 0x0a00_0000 | (n - 1_114_112), 17_891_328..=22_085_631 => 0x6440_0000 | (n - 17_891_328), _ => return None }))
}
fn read_code(s: &str) -> R<(Ipv4Addr, String)> {
    let d: String = norm(s).chars().filter(char::is_ascii_digit).collect();
    if d.len() != 16 { return Err(e("LINK_CODE")); }
    Ok((unpack(d[..8].parse().unwrap_or(u32::MAX)).ok_or_else(|| e("LINK_CODE"))?, d[8..].into()))
}
fn dial(h: &str, port: u16, ms: u64) -> Option<TcpStream> {
    (h, port).to_socket_addrs().ok()?.filter(SocketAddr::is_ipv4).find_map(|a| TcpStream::connect_timeout(&a, Duration::from_millis(ms)).ok())
}
/// Devices near this one that answer on our port. They still have to prove who they are.
fn look_around(port: u16) -> Vec<String> {
    let Some(me) = addresses().first().copied() else { return vec![] };
    let [a, b, c, own] = me.octets();
    let all: Vec<u8> = (1..=254).filter(|x| *x != own).collect();
    let jobs: Vec<_> = all.chunks(8).map(|part| { let part = part.to_vec(); thread::spawn(move || part.into_iter().map(|d| format!("{a}.{b}.{c}.{d}")).filter(|h| dial(h, port, 350).is_some()).collect::<Vec<_>>()) }).collect();
    jobs.into_iter().flat_map(|j| j.join().unwrap_or_default()).collect()
}

// ---------------------------------------------------------------- commands

fn wall() -> i64 { chrono::Utc::now().timestamp() }
fn sha(b: &[u8]) -> String { sha256_hex(b) }
fn versions(v: &Value, other: &str) -> R<()> {
    let (p, s) = (v.oi("proto").unwrap_or(0), v.oi("schema").unwrap_or(0));
    if (p, s) == (PROTO, db::latest()) { return Ok(()); }
    let theirs_older = p < PROTO || s < db::latest();
    Err(ed("LINK_VERSION", if theirs_older { other } else if other == "phone" { "computer" } else { "phone" }))
}

impl App {
    pub(crate) fn link_mem(&self) -> MutexGuard<'_, LinkMem> { self.link.lock().unwrap_or_else(|p| p.into_inner()) }
    fn link_path(&self) -> std::path::PathBuf { self.dir.join("link.json") }
    fn link_file(&self, o: &Open) -> LinkFile {
        let mut m = self.link_mem();
        if m.file.is_none() {
            let f = fs::read_to_string(self.link_path()).ok().and_then(|s| unseal(&subkey(&o.master, "link"), &s).ok()).and_then(|b| serde_json::from_slice(&b).ok());
            m.file = Some(f.unwrap_or_else(|| LinkFile { id: hex(&random::<8>()), ..Default::default() }));
        }
        m.file.clone().unwrap()
    }
    fn link_write(&self, master: &Key, to: &Path, f: &LinkFile) -> R<()> {
        let part = to.with_extension("part");
        fs::write(&part, seal(&subkey(master, "link"), &serde_json::to_vec(f)?)?)?;
        Ok(fs::rename(part, to)?)
    }
    fn link_keep(&self, o: &Open, f: LinkFile) -> R<()> {
        self.link_write(&o.master, &self.link_path(), &f)?;
        self.link_mem().file = Some(f);
        Ok(())
    }
    pub(crate) fn link_forget(&self) {
        *self.link_mem() = LinkMem::default();
        let _ = fs::remove_file(self.link_path());
    }

    pub(crate) fn link(&self, cmd: &str, a: &Value) -> R<Value> {
        match cmd {
            "link.join" => return self.link_join(a),
            "link.sync" => {
                let r = self.link_sync(a.b("force"));
                self.link_mem().error = r.as_ref().err().map(|x| x.code.clone());
                return r;
            }
            _ => {}
        }
        let g = self.guard();
        let o = g.as_ref().ok_or_else(|| e("LOCKED"))?;
        let mut f = self.link_file(o);
        match cmd {
            "link.status" => {}
            "link.code" => {
                if f.phone { return Err(e("INVALID_DATA")); }
                let test = (self.port != PORT).then_some(Ipv4Addr::new(10, 0, 0, 1)); // a test machine may have no network
                let at = addresses().first().copied().or(test).ok_or_else(|| e("LINK_NO_WIFI"))?;
                let secret = format!("{:08}", u32::from_be_bytes(random()) % 100_000_000);
                let all = format!("{:08}{secret}", pack(at));
                let shown = all.as_bytes().chunks(4).map(|c| String::from_utf8_lossy(c).to_string()).collect::<Vec<_>>().join(" ");
                self.link_mem().code = Some(Code { secret, shown, until: Instant::now() + CODE_LIFE, tries: 0 });
            }
            "link.cancel" => self.link_mem().code = None,
            "link.unpair" => {
                if f.phone {
                    o.c.execute_batch("DELETE FROM sync_ops; DELETE FROM app_settings WHERE key LIKE 'link_%'")?;
                    f = LinkFile { id: f.id, ..Default::default() };
                } else {
                    let id = a.s("id")?;
                    f.peers.retain(|p| p.id != id);
                    for t in ["sync_map", "sync_peers"] { o.c.execute(&format!("DELETE FROM {t} WHERE device=?1"), [&id])?; }
                }
                audit(&o.c, "unpair", "link", 0, "")?;
                self.link_keep(o, f.clone())?;
            }
            _ => return Err(ed("UNKNOWN_COMMAND", cmd)),
        }
        let waiting = scalar(&o.c, "SELECT COUNT(*) FROM sync_ops", &[])?;
        let mut m = self.link_mem();
        if m.code.as_ref().is_some_and(|c| c.until <= Instant::now()) { m.code = None; }
        Ok(json!({"phone": f.phone, "peers": f.peers.iter().map(|p| json!({"id": p.id, "name": p.name, "last": p.last})).collect::<Vec<_>>(),
            "code": m.code.as_ref().map(|c| c.shown.clone()), "listening": m.listening, "changes": m.changes, "waiting": waiting, "error": m.error}))
    }

    // -------------------------------------------------------- computer

    /// Answer the phone while the application is open, unlocked and paired. Otherwise nothing listens.
    pub fn serve(self: &Arc<Self>) {
        let app = self.clone();
        let busy = Arc::new(AtomicUsize::new(0));
        thread::spawn(move || {
            let mut door: Option<TcpListener> = None;
            let mut look = Instant::now();
            loop {
                if look <= Instant::now() {
                    look = Instant::now() + Duration::from_millis(700);
                    let want = { let g = app.guard(); g.as_ref().is_some_and(|o| { let f = app.link_file(o); !f.phone && (!f.peers.is_empty() || app.link_mem().code.as_ref().is_some_and(|c| c.until > Instant::now())) }) };
                    if !want { door = None } else if door.is_none() {
                        door = TcpListener::bind(("0.0.0.0", app.port)).ok().filter(|l| l.set_nonblocking(true).is_ok());
                    }
                    app.link_mem().listening = door.is_some();
                }
                match door.as_ref().map(|d| d.accept()) {
                    Some(Ok((s, from))) => {
                        let near = matches!(from.ip(), IpAddr::V4(a) if private(a) || a.is_loopback());
                        if near && busy.load(Ordering::SeqCst) < 4 && s.set_nonblocking(false).is_ok() {
                            busy.fetch_add(1, Ordering::SeqCst);
                            let (app, busy) = (app.clone(), busy.clone());
                            thread::spawn(move || { let _ = app.answer(s); busy.fetch_sub(1, Ordering::SeqCst); });
                        }
                    }
                    _ => thread::sleep(Duration::from_millis(if door.is_some() { 60 } else { 400 })),
                }
            }
        });
    }
    fn answer(&self, mut s: TcpStream) -> R<()> {
        quick(&s, 10)?;
        let mut b = [0u8; 58];
        s.read_exact(&mut b).map_err(cut)?;
        if &b[..8] != HELLO { return Err(e("LINK_REFUSED")); }
        let (pairing, id) = (b[8] == 1, String::from_utf8_lossy(&b[9..25]).to_string());
        let secret = if pairing {
            let mut m = self.link_mem();
            // Counted before the attempt, so guesses made side by side are counted too.
            match m.code.as_mut().filter(|c| c.until > Instant::now()) {
                Some(c) => { c.tries += 1; let k = c.secret.clone(); if c.tries > CODE_TRIES { m.code = None; None } else { Some(k) } }
                None => None,
            }
        } else {
            let g = self.guard();
            g.as_ref().and_then(|o| self.link_file(o).peers.into_iter().find(|p| p.id == id).map(|p| p.key))
        };
        let Some(secret) = secret else { let _ = s.write_all(&[1]); return Err(e("LINK_REFUSED")); };
        let (st, msg) = Spake2::<Ed25519Group>::start_b(&Password::new(&secret), &Identity::new(WHO[0]), &Identity::new(WHO[1]));
        s.write_all(&[&[0u8][..], &msg].concat()).map_err(cut)?;
        let k = st.finish(&b[25..]).map_err(|_| e("LINK_REFUSED"))?;
        let mut l = Line::new(s, &k, false);
        let hello = l.hear()?; // fails here unless the caller knows the secret
        quick(&l.s, 60)?;
        let r = versions(&hello, "phone").and_then(|_| if pairing { self.answer_pair(&mut l, &id, &hello) } else { self.answer_sync(&mut l, &id, &hello) });
        if let Err(x) = &r { let _ = l.say(&json!({"error": x.code, "detail": x.detail})); }
        r
    }
    /// The database exactly as it is on disk, already encrypted, and a fingerprint of it.
    fn picture(&self) -> R<(Vec<u8>, String, Value)> {
        let mut g = self.guard();
        let o = g.as_mut().ok_or_else(|| e("LOCKED"))?;
        if db::setting(&o.c, "link_epoch").is_none() { db::set_setting(&o.c, "link_epoch", &hex(&random::<8>()))?; }
        // Payments that are due are recorded here, and only here, so that they cannot be recorded twice.
        let t = o.c.transaction()?;
        if finance::run_due(&t).is_ok() { t.commit()? } else { t.rollback()? }
        o.c.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()))?;
        let b = fs::read(self.db_path())?;
        let mut v = self.vault()?;
        v.pw_wrap.clear();
        v.pw_salt.clear();
        let info = json!({"proto": PROTO, "schema": db::latest(), "rev": sha(&b), "epoch": db::setting(&o.c, "link_epoch"), "vault": v, "name": own_name().trim_end_matches(".local"), "hosts": own_hosts()});
        Ok((b, info.s("rev")?, info))
    }
    /// Give the phone the files it asks for, one at a time.
    fn hand_files(&self, l: &mut Line) -> R<()> {
        let want = l.hear()?;
        for b in want["files"].as_array().into_iter().flatten().filter_map(Value::as_str) {
            let d = if is_blob(b) { fs::read(self.dir.join("files").join(b)).unwrap_or_default() } else { vec![] };
            l.send(&d)?;
        }
        Ok(())
    }
    fn answer_pair(&self, l: &mut Line, id: &str, hello: &Value) -> R<()> {
        let (b, _, mut info) = self.picture()?;
        let key = hex(&random::<32>());
        {
            let g = self.guard();
            info["master"] = json!(b64(g.as_ref().ok_or_else(|| e("LOCKED"))?.master.as_slice()));
        }
        info["key"] = json!(key);
        info["fonts"] = font::get(&self.dir)["items"].clone();
        l.say(&info)?;
        l.send(&b)?;
        self.hand_files(l)?;
        // The phone has everything and has checked it.
        l.hear()?;
        {
            let g = self.guard();
            let o = g.as_ref().ok_or_else(|| e("LOCKED"))?;
            let mut f = self.link_file(o);
            f.peers.retain(|p| p.id != id);
            f.peers.push(Peer { id: id.into(), name: hello.os("name").unwrap_or("iPhone".into()).chars().take(60).collect(), key, last: wall() });
            self.link_keep(o, f)?;
            for t in ["sync_map", "sync_peers"] { o.c.execute(&format!("DELETE FROM {t} WHERE device=?1"), [id])?; }
            audit(&o.c, "pair", "link", 0, "")?;
            let mut m = self.link_mem();
            m.code = None;
            m.changes += 1;
        }
        l.say(&json!({"ok": true}))
    }
    fn answer_sync(&self, l: &mut Line, id: &str, hello: &Value) -> R<()> {
        let ops = hello["ops"].as_array().cloned().unwrap_or_default();
        let files: Vec<&str> = ops.iter().filter(|o| o["cmd"] == "attach.add").filter_map(|o| o["args"]["blob"].as_str()).filter(|b| is_blob(b) && !self.dir.join("files").join(b).exists()).collect();
        l.say(&json!({ "files": files }))?;
        for b in files {
            let d = l.recv()?;
            if d.is_empty() { continue; }
            let part = self.dir.join("files").join(format!("{b}.part"));
            fs::write(&part, d)?;
            fs::rename(part, self.dir.join("files").join(b))?;
        }
        let (ack, problems) = self.repeat(id, hello, &ops)?;
        let (b, rev, mut info) = self.picture()?;
        let same = hello.os("base").as_deref() == Some(&rev);
        let fonts = font::get(&self.dir)["items"].clone();
        info["font"] = json!(sha(fonts.to_string().as_bytes()));
        if hello["font"] != info["font"] && fonts.as_array().is_some_and(|x| !x.is_empty()) { info["fonts"] = fonts; }
        info["ack"] = json!(ack);
        info["problems"] = json!(problems);
        info["same"] = json!(same);
        l.say(&info)?;
        if !same { l.send(&b)?; self.hand_files(l)?; }
        let g = self.guard();
        if let Some(o) = g.as_ref() {
            let mut f = self.link_file(o);
            if let Some(p) = f.peers.iter_mut().find(|p| p.id == id) { p.last = wall(); }
            self.link_keep(o, f)?;
        }
        Ok(())
    }
    /// Perform what the phone recorded, each change on its own, and exactly once however often it is sent.
    fn repeat(&self, dev: &str, hello: &Value, ops: &[Value]) -> R<(i64, Vec<Value>)> {
        let mut g = self.guard();
        let o = g.as_mut().ok_or_else(|| e("LOCKED"))?;
        let (base, epoch) = (hello.os("base").unwrap_or_default(), db::setting(&o.c, "link_epoch"));
        let old = one(&o.c, "SELECT base,seq,problems FROM sync_peers WHERE device=?1", &[&dev]).ok();
        let done = old.as_ref().map_or(0, |x| x["seq"].as_i64().unwrap_or(0));
        // If the previous answer was lost on the way, its problems are told again.
        let mut problems: Vec<Value> = if ops.iter().any(|x| x.oi("seq").unwrap_or(0) <= done) { old.as_ref().and_then(|x| serde_json::from_str(x["problems"].as_str()?).ok()).unwrap_or_default() } else { vec![] };
        let fresh: Vec<&Value> = ops.iter().filter(|x| x.oi("seq").unwrap_or(0) > done).collect();
        let Some(last) = fresh.last().map(|x| x.i("seq")).transpose()? else { return Ok((done, problems)) };
        let mut erased = vec![];
        let mut t = o.c.transaction()?;
        if old.is_none_or(|x| x["base"] != json!(base)) { t.execute("DELETE FROM sync_map WHERE device=?1", [dev])?; }
        for op in fresh {
            let before = tops(&t)?;
            let mut gone = vec![];
            let sp = t.savepoint()?;
            let r = if hello.os("epoch") != epoch { Err(e("LINK_RESTORED")) } else { at_time(&op.s("at")?, || perform(&sp, &self.dir, dev, op, &mut gone)) };
            match &r { Ok(()) => { sp.commit()?; erased.extend(gone); } Err(_) => drop(sp) }
            let here = if r.is_ok() { made(&t, &before)? } else { vec![] };
            for (tb, theirs) in op["new"].as_object().into_iter().flatten() {
                let mine = here.iter().find(|x| x.0 == tb).map(|x| x.1.as_slice()).unwrap_or(&[]);
                for (i, id) in theirs.as_array().into_iter().flatten().enumerate() {
                    t.execute("INSERT OR REPLACE INTO sync_map(device,tbl,theirs,ours) VALUES(?1,?2,?3,?4)", params![dev, tb, id.as_i64(), mine.get(i).copied().unwrap_or(0)])?;
                }
            }
            // Deleting what is already gone is what the user wanted anyway.
            if let Err(x) = r { if !(x.code == "NOT_FOUND" && matches!(op["cmd"].as_str(), Some("delete" | "attach.delete" | "rates.delete"))) { problems.push(problem(op, &x)); } }
        }
        t.execute("INSERT INTO sync_peers(device,base,seq,problems) VALUES(?1,?2,?3,?4) ON CONFLICT(device) DO UPDATE SET base=excluded.base,seq=excluded.seq,problems=excluded.problems", params![dev, base, last, json!(problems).to_string()])?;
        t.commit()?;
        for b in erased { shred(&self.dir.join("files").join(b)); }
        self.link_mem().changes += 1;
        Ok((last, problems))
    }

    // -------------------------------------------------------- phone

    /// Take the computer's files that are not here yet, and return the ids of the ones it no longer has.
    fn fetch_files(&self, l: &mut Line, c: &Connection, to: &Path, have: Option<&Path>) -> R<()> {
        fs::create_dir_all(to)?;
        let want: Vec<String> = rows(c, "SELECT blob FROM attachments", &[])?.iter().filter_map(|r| r.os("blob")).filter(|b| is_blob(b) && !have.is_some_and(|h| h.join(b).exists())).collect();
        l.say(&json!({ "files": want }))?;
        for b in want { let d = l.recv()?; if !d.is_empty() { fs::write(to.join(b), d)?; } }
        Ok(())
    }
    /// Write the received database and prove it is whole before anything here is touched.
    fn receive(&self, d: &[u8], info: &Value, master: &Key, to: &Path) -> R<Connection> {
        if sha(d) != info.s("rev")? { return Err(e("LINK_CUT")); }
        fs::write(to.join("life.db"), d)?;
        let c = db::open(&to.join("life.db"), &subkey(master, "database"))?;
        if finance::verify_ledger(&c)?["ok"] != true { return Err(e("LINK_CUT")); }
        Ok(c)
    }
    /// Carry over what belongs to this phone, mark the copy as the phone's, and close it.
    fn dress(&self, new: Connection, live: &Connection, info: &Value, ack: i64, first: bool) -> R<()> {
        for k in OWN.iter().chain(if first { &[] } else { LOOK }) {
            new.execute("DELETE FROM app_settings WHERE key=?1", [k])?;
            if let Some(v) = db::setting(live, k) { db::set_setting(&new, k, &v)?; }
        }
        for t in ["notifications", "backup_history"] {
            if first && t == "notifications" { continue; }
            new.execute(&format!("DELETE FROM {t}"), [])?;
            for r in rows(live, &format!("SELECT * FROM {t}"), &[])? {
                let r = r.as_object().unwrap();
                let names: Vec<&str> = r.keys().map(String::as_str).collect();
                let marks: Vec<String> = (1..=names.len()).map(|i| format!("?{i}")).collect();
                new.execute(&format!("INSERT INTO {t}({}) VALUES({})", names.join(","), marks.join(",")), rusqlite::params_from_iter(r.values().map(|v| match v {
                    Value::Null => rusqlite::types::Value::Null, Value::Number(n) => n.as_i64().unwrap_or(0).into(), v => v.as_str().unwrap_or_default().to_string().into(),
                })))?;
            }
        }
        for (k, v) in [("link_role", "phone".to_string()), ("link_base", info.s("rev")?), ("link_epoch", info.s("epoch")?)] { db::set_setting(&new, k, &v)?; }
        new.execute_batch("DELETE FROM sync_ops; DELETE FROM sync_map; DELETE FROM sync_peers;")?;
        // Numbering goes on from the last change the computer has, or it would take new ones for old.
        new.execute("DELETE FROM sqlite_sequence WHERE name='sync_ops'", [])?;
        new.execute("INSERT INTO sqlite_sequence(name,seq) VALUES('sync_ops',?1)", [ack])?;
        new.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()))?;
        new.close().map_err(|x| x.1)?;
        Ok(())
    }
    /// Exchange the data in one step that survives a power cut: a complete folder is put in place, then moved in.
    fn swap_link(&self, g: &mut Option<Open>, t: Tmp, master: Key) -> R<()> {
        for s in ["-wal", "-shm"] { let _ = fs::remove_file(t.0.join(format!("life.db{s}"))); }
        fs::rename(&t.0, self.dir.join("incoming"))?;
        *g = None; // closes the database
        self.promote()?;
        let c = db::open(&self.db_path(), &subkey(&master, "database"))?;
        let used: HashSet<String> = rows(&c, "SELECT blob FROM attachments", &[])?.iter().filter_map(|r| r.os("blob")).collect();
        for x in fs::read_dir(self.dir.join("files"))?.flatten() { if !used.contains(&*x.file_name().to_string_lossy()) { let _ = fs::remove_file(x.path()); } }
        self.link_mem().file = None;
        *g = Some(Open { c, master });
        Ok(())
    }
    /// Finish an exchange. Also run at start, in case the application was stopped in the middle of one.
    pub(crate) fn promote(&self) -> R<()> {
        let from = self.dir.join("incoming");
        if !from.exists() { return Ok(()); }
        fs::create_dir_all(self.dir.join("files"))?;
        for x in fs::read_dir(from.join("files")).into_iter().flatten().flatten() { fs::rename(x.path(), self.dir.join("files").join(x.file_name()))?; }
        for n in ["vault.json", "link.json"] { if from.join(n).exists() { fs::rename(from.join(n), self.dir.join(n))?; } }
        if from.join("life.db").exists() {
            remove_db(&self.db_path());
            fs::rename(from.join("life.db"), self.db_path())?;
        }
        Ok(fs::remove_dir_all(from)?)
    }

    fn link_join(&self, a: &Value) -> R<Value> {
        let _one = self.cloud.lock().unwrap_or_else(|p| p.into_inner());
        let (at, secret) = read_code(&a.s("code")?)?;
        let host = a.os("host").unwrap_or_else(|| at.to_string());
        let pw = a.s("password")?;
        let id = {
            let g = self.guard();
            let o = g.as_ref().ok_or_else(|| e("LOCKED"))?;
            let f = self.link_file(o);
            if !f.phone && !f.peers.is_empty() { return Err(e("INVALID_DATA")); }
            self.vault()?.open_password(&pw, &self.device()?)?;
            f.id
        };
        // The first try makes the iPhone ask whether the local network may be used, and fails meanwhile.
        let until = Instant::now() + Duration::from_secs(if a.b("quick") { 1 } else { 25 });
        let s = loop {
            if let Some(s) = dial(&host, self.port, 2500) { break s; }
            if Instant::now() > until { return Err(e("LINK_OFFLINE")); }
            thread::sleep(Duration::from_millis(700));
        };
        let wrong = |x: E| if matches!(x.code.as_str(), "LINK_REFUSED" | "LINK_CUT") { e("LINK_CODE") } else { x };
        let mut l = call_up(s, true, &id, &secret).map_err(wrong)?;
        l.say(&json!({"proto": PROTO, "schema": db::latest(), "name": a.os("name").unwrap_or("iPhone".into())}))?;
        let info = l.hear().map_err(wrong)?;
        quick(&l.s, 60)?;
        versions(&info, "computer")?;
        let m: [u8; 32] = unb64(&info.s("master")?)?.try_into().map_err(|_| e("CRYPTO"))?;
        let master: Key = zeroize::Zeroizing::new(m);
        let t = Tmp::new(&self.dir)?;
        let d = l.recv()?;
        let new = self.receive(&d, &info, &master, &t.0)?;
        self.fetch_files(&mut l, &new, &t.0.join("files"), None)?;
        let mut g = self.guard();
        let o = g.as_ref().ok_or_else(|| e("LOCKED"))?;
        // What was on the phone before is kept as a backup, which opens with the phone's old recovery code.
        self.backup(o, &self.backups, "pre-sync")?;
        self.dress(new, &o.c, &info, 0, true)?;
        let mut v: Vault = serde_json::from_value(info["vault"].clone())?;
        v.set_password(&master, &pw, &self.device()?)?;
        fs::write(t.0.join("vault.json"), serde_json::to_vec_pretty(&v)?)?;
        let peer = Peer { id: "computer".into(), name: info.os("name").unwrap_or_default(), key: info.s("key")?, last: wall() };
        let mut hosts: Vec<String> = serde_json::from_value(info["hosts"].clone()).unwrap_or_default();
        if !hosts.contains(&host) { hosts.insert(0, host); }
        self.link_write(&master, &t.0.join("link.json"), &LinkFile { id, phone: true, peers: vec![peer], hosts })?;
        l.say(&json!({"ok": true}))?;
        l.hear()?;
        let fonts = font::from_link(&self.dir, &info["fonts"])?;
        self.swap_link(&mut g, t, master)?;
        Ok(json!({"changed": true, "font": fonts, "name": info["name"]}))
    }

    fn link_sync(&self, force: bool) -> R<Value> {
        let Ok(_one) = self.cloud.try_lock() else { return Ok(json!({"busy": true})) };
        let mut problems: Vec<Value> = vec![];
        let (mut sent, mut fonts) = (0, false);
        for _ in 0..4 {
            let (f, master, ops, base, epoch) = {
                let g = self.guard();
                let o = g.as_ref().ok_or_else(|| e("LOCKED"))?;
                let f = self.link_file(o);
                if !f.phone || f.peers.is_empty() { return Err(e("LINK_NONE")); }
                let ops = rows(&o.c, "SELECT seq,at,body FROM sync_ops ORDER BY seq", &[])?.into_iter().map(|r| -> R<Value> {
                    let mut b: Value = serde_json::from_str(&r.s("body")?)?;
                    b["seq"] = r["seq"].clone();
                    b["at"] = r["at"].clone();
                    Ok(b)
                }).collect::<R<Vec<_>>>()?;
                (f, o.master.clone(), ops, db::setting(&o.c, "link_base"), db::setting(&o.c, "link_epoch"))
            };
            let hello = json!({"proto": PROTO, "schema": db::latest(), "base": base, "epoch": epoch, "ops": ops, "font": font::link_mark(&self.dir)});
            let (mut l, first, at) = self.reach(&f, &hello, force)?;
            for b in first["files"].as_array().into_iter().flatten().filter_map(Value::as_str) { l.send(&if is_blob(b) { fs::read(self.dir.join("files").join(b)).unwrap_or_default() } else { vec![] })?; }
            let info = l.hear()?;
            versions(&info, "computer")?;
            sent = sent.max(ops.len());
            for p in info["problems"].as_array().into_iter().flatten() { if !problems.contains(p) { problems.push(p.clone()); } }
            if info["fonts"].is_array() { fonts |= font::from_link(&self.dir, &info["fonts"])?; }
            let same = info.b("same");
            let new = if same { None } else {
                let t = Tmp::new(&self.dir)?;
                let d = l.recv()?;
                let c = self.receive(&d, &info, &master, &t.0)?;
                self.fetch_files(&mut l, &c, &t.0.join("files"), Some(&self.dir.join("files")))?;
                Some((t, c))
            };
            let mut g = self.guard();
            let o = g.as_ref().ok_or_else(|| e("LOCKED"))?;
            if key_id(&o.master) != key_id(&master) { return Err(e("LOCKED")); }
            let mut f = self.link_file(o);
            f.peers[0].last = wall();
            if let Some(n) = info.os("name") { f.peers[0].name = n; }
            // The address that worked comes first next time.
            f.hosts = vec![at.clone()];
            f.hosts.extend(serde_json::from_value::<Vec<String>>(info["hosts"].clone()).unwrap_or_default().into_iter().filter(|h| *h != at).take(8));
            self.link_keep(o, f)?;
            // A new recovery code made on the computer opens this phone as well.
            if let (Ok(theirs), Ok(mut v)) = (serde_json::from_value::<Vault>(info["vault"].clone()), self.vault()) {
                if theirs.rc_wrap != v.rc_wrap && (theirs.kdf.mem_kib, theirs.kdf.passes) == (v.kdf.mem_kib, v.kdf.passes) { v.rc_salt = theirs.rc_salt; v.rc_wrap = theirs.rc_wrap; self.save_vault(&v)?; }
            }
            let ack = info.oi("ack").unwrap_or(0);
            if let Some((t, c)) = new {
                // Something was written while we were talking: tell the computer first, then take its copy.
                if scalar(&o.c, "SELECT COUNT(*) FROM sync_ops WHERE seq>?1", &[&ack])? > 0 { continue; }
                if !problems.is_empty() { self.backup(o, &self.backups, "pre-sync")?; }
                self.dress(c, &o.c, &info, ack, false)?;
                self.swap_link(&mut g, t, master)?;
            }
            return Ok(json!({"changed": !same, "sent": sent, "problems": problems, "font": fonts}));
        }
        Err(e("LINK_CUT"))
    }
    /// Find the computer and introduce ourselves. Another device may have its old address, so each one must prove itself.
    fn reach(&self, f: &LinkFile, hello: &Value, force: bool) -> R<(Line, Value, String)> {
        let p = &f.peers[0];
        let mut why = e("LINK_OFFLINE");
        let mut attempt = |h: &str| -> Option<(Line, Value, String)> {
            let s = dial(h, self.port, 1800)?;
            let r = call_up(s, false, &f.id, &p.key).and_then(|mut l| { l.say(hello)?; let v = l.hear()?; quick(&l.s, 60)?; Ok((l, v, h.to_string())) });
            r.map_err(|x| why = x).ok()
        };
        for h in &f.hosts { if let Some(x) = attempt(h) { return Ok(x); } }
        if force { for h in look_around(self.port) { if !f.hosts.contains(&h) { if let Some(x) = attempt(&h) { return Ok(x); } } } }
        Err(why)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn addresses_fit_in_the_code() {
        for a in ["192.168.0.1", "192.168.255.254", "172.16.0.9", "172.20.10.2", "172.31.255.255", "10.0.0.1", "10.255.255.255", "100.64.0.1", "100.127.255.255"] {
            let ip: Ipv4Addr = a.parse().unwrap();
            assert!(private(ip) && pack(ip) < 100_000_000, "{a}");
            assert_eq!(unpack(pack(ip)), Some(ip));
        }
        let c = format!("{:08}12345678", pack("192.168.1.20".parse().unwrap()));
        assert_eq!(read_code(&c).unwrap(), ("192.168.1.20".parse().unwrap(), "12345678".into()));
        let local: String = c.chars().enumerate().flat_map(|(i, x)| (i > 0 && i % 4 == 0).then_some(' ').into_iter().chain([char::from_u32(0x6f0 + x as u32 - 48).unwrap()])).collect();
        assert_eq!(read_code(&local).unwrap().1, "12345678");
        assert!(read_code("1234").is_err() && read_code("9999999912345678").is_err());
    }
}
