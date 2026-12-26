//! Single entry point used by the desktop shell. Every write runs inside one database transaction.
use crate::{backup::{self, Cloud}, crypto::*, db, entities, finance, life, link::{self, LinkMem}, reports, util::*};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::{fs, io::{Read, Write}, path::{Path, PathBuf}, sync::{Mutex, MutexGuard}, time::Duration};

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
const DEVICE: &str = "device-secret";
const MAX_FILE: usize = 50 << 20;

pub(crate) struct Open { pub(crate) c: Connection, pub(crate) master: Key }
pub struct App { pub(crate) dir: PathBuf, pub(crate) backups: PathBuf, store: Box<dyn SecretStore>, kdf: Kdf, open: Mutex<Option<Open>>, pub(crate) cloud: Mutex<()>, pub(crate) link: Mutex<LinkMem>, pub(crate) port: u16 }

impl App {
    pub fn new(dir: PathBuf, store: Box<dyn SecretStore>, kdf: Kdf) -> App {
        let app = App { backups: dir.join("backups"), dir, store, kdf, open: Mutex::new(None), cloud: Mutex::new(()), link: Mutex::default(), port: link::PORT };
        let _ = app.promote();
        app
    }
    /// Tests run several copies on one computer.
    pub fn with_port(mut self, port: u16) -> App {
        self.port = port;
        self
    }
    /// Keep backups in another folder unless the user chooses one, such as the folder an iPhone shows in Files.
    pub fn with_backups(mut self, folder: PathBuf) -> App {
        self.backups = folder;
        self
    }
    pub(crate) fn guard(&self) -> MutexGuard<'_, Option<Open>> {
        self.open.lock().unwrap_or_else(|p| p.into_inner())
    }
    pub(crate) fn db_path(&self) -> PathBuf { self.dir.join("life.db") }
    pub(crate) fn vault(&self) -> R<Vault> { Ok(serde_json::from_slice(&fs::read(self.dir.join("vault.json")).map_err(|_| e("NO_VAULT"))?)?) }
    pub(crate) fn save_vault(&self, v: &Vault) -> R<()> {
        let t = self.dir.join("vault.json.part");
        let mut f = fs::File::create(&t)?;
        f.write_all(&serde_json::to_vec_pretty(v)?)?;
        f.sync_all()?;
        fs::rename(t, self.dir.join("vault.json"))?;
        Ok(())
    }
    pub(crate) fn device(&self) -> R<Vec<u8>> {
        unb64(&self.store.get(DEVICE)?.ok_or_else(|| e("DEVICE_SECRET_MISSING"))?)
    }
    fn new_device(&self) -> R<Vec<u8>> {
        let d: [u8; 32] = random();
        self.store.set(DEVICE, &b64(&d))?;
        // Read back so a credential store that silently drops data is caught before anything depends on it.
        if self.device()? != d { return Err(e("KEYCHAIN")); }
        Ok(d.to_vec())
    }
    fn backup_dir(&self, c: &Connection) -> PathBuf {
        db::setting(c, "backup_folder").filter(|s| !s.is_empty()).map(PathBuf::from).unwrap_or(self.backups.clone())
    }

    pub fn call(&self, cmd: &str, a: &Value) -> R<Value> {
        match cmd {
            "status" => {
                let v = self.vault().ok();
                Ok(json!({"initialized": v.is_some(), "unlocked": self.guard().is_some(), "version": VERSION, "wait": v.map_or(0, |v| (v.wait_until - stamp()).max(0))}))
            }
            // Appearance only, so it also works on the lock screen.
            "font.get" => Ok(crate::font::get(&self.dir)),
            "setup" => self.setup(a),
            "unlock" => self.unlock(a),
            "recover" => self.recover(a),
            "restore_new" => self.restore_new(a),
            "backup.inspect" => {
                let (h, _) = backup::read_header(&mut fs::File::open(a.s("path")?)?)?;
                Ok(json!({"created": h.created, "kind": h.kind, "app_version": h.app_version}))
            }
            "lock" => {
                let mut g = self.guard();
                if let Some(o) = g.as_ref() { audit(&o.c, "lock", "session", 0, "")?; }
                *g = None;
                *self.link_mem() = LinkMem::default();
                Ok(json!({}))
            }
            x if x.starts_with("link.") => self.link(cmd, a),
            "cloud.sync" | "cloud.list" | "cloud.download" => self.cloud(cmd, a),
            "rates.update" => self.update_rates(a),
            _ => {
                let mut g = self.guard();
                if cmd == "backup.restore" { return self.restore(&mut g, a); }
                if cmd == "erase" { return self.erase(&mut g, a); }
                let o = g.as_mut().ok_or_else(|| e("LOCKED"))?;
                self.dispatch(o, cmd, a)
            }
        }
    }

    // ------------------------------------------------------------ session

    fn setup(&self, a: &Value) -> R<Value> {
        let mut g = self.guard();
        if self.dir.join("vault.json").exists() { return Err(e("ALREADY_SET_UP")); }
        let (pw, cur) = (a.s("password")?, a.s("currency")?);
        if pw.chars().count() < 6 { return Err(e("PASSWORD_SHORT")); }
        fs::create_dir_all(self.dir.join("files"))?;
        let master: Key = zeroize::Zeroizing::new(random());
        let code = new_recovery_code();
        let vault = Vault::create(&master, &pw, &self.new_device()?, &code, self.kdf)?;
        remove_db(&self.db_path());
        let mut c = db::open(&self.db_path(), &subkey(&master, "database"))?;
        db::migrate(&mut c)?;
        finance::decimals(&c, &cur)?;
        db::set_setting(&c, "book_currency", &cur)?;
        db::set_setting(&c, "app_version", VERSION)?;
        c.execute("INSERT INTO user_profile(id,name,created_at) VALUES(1,?1,?2)", params![a.os("name").unwrap_or_default(), now()])?;
        audit(&c, "setup", "session", 0, "")?;
        self.save_vault(&vault)?;
        *g = Some(Open { c, master });
        Ok(json!({ "recovery_code": code }))
    }
    fn throttle(&self, v: &mut Vault, r: R<Key>) -> R<Key> {
        match r {
            Ok(k) => {
                if v.fails > 0 { v.fails = 0; v.wait_until = 0; self.save_vault(v)?; }
                Ok(k)
            }
            Err(x) => {
                v.fails += 1;
                if v.fails >= 5 { v.wait_until = stamp() + (30i64 << (v.fails - 5).min(7)).min(3600); }
                self.save_vault(v)?;
                Err(x)
            }
        }
    }
    fn unlock(&self, a: &Value) -> R<Value> {
        let mut g = self.guard();
        let mut v = self.vault()?;
        if v.wait_until > stamp() { return Err(ed("WAIT", v.wait_until - stamp())); }
        let dev = self.device()?;
        let r = v.open_password(&a.s("password")?, &dev);
        let m = self.throttle(&mut v, r)?;
        *g = Some(self.start(m, &v)?);
        Ok(json!({}))
    }
    /// Forgotten password, or a lost credential-store entry: the recovery code sets a new password.
    fn recover(&self, a: &Value) -> R<Value> {
        let mut g = self.guard();
        let mut v = self.vault()?;
        if v.wait_until > stamp() { return Err(ed("WAIT", v.wait_until - stamp())); }
        let pw = a.s("password")?;
        if pw.chars().count() < 6 { return Err(e("PASSWORD_SHORT")); }
        let r = v.open_recovery(&a.s("code")?);
        let m = self.throttle(&mut v, r)?;
        v.set_password(&m, &pw, &self.new_device()?)?;
        self.save_vault(&v)?;
        let o = self.start(m, &v)?;
        audit(&o.c, "recover", "session", 0, "")?;
        *g = Some(o);
        Ok(json!({}))
    }
    fn start(&self, master: Key, v: &Vault) -> R<Open> {
        let mut c = db::open(&self.db_path(), &subkey(&master, "database"))?;
        if db::version(&c)? < db::latest() || db::setting(&c, "app_version").as_deref() != Some(VERSION) {
            let p = backup::create(&c, &self.dir, &self.backups, &master, v, "pre-update", VERSION)?;
            db::migrate(&mut c)?;
            log_backup(&c, "pre-update", &p, "none")?;
            db::set_setting(&c, "app_version", VERSION)?;
        }
        audit(&c, "unlock", "session", 0, "")?;
        Ok(Open { c, master })
    }

    // ------------------------------------------------------------ commands

    fn dispatch(&self, o: &mut Open, cmd: &str, a: &Value) -> R<Value> {
        // Erasing for good happens where the main copy is.
        if cmd == "trash.purge" && link::is_phone(&o.c) { return Err(e("LINK_COMPUTER_ONLY")); }
        match cmd {
            "font.set" => return crate::font::set(&self.dir, Path::new(&a.s("path")?)),
            "font.reset" => return crate::font::reset(&self.dir),
            "backup.create" => {
                let folder = a.os("folder").map(PathBuf::from).unwrap_or(self.backup_dir(&o.c));
                let p = self.backup(o, &folder, "manual")?;
                return Ok(json!({"path": p.to_string_lossy()}));
            }
            "backup.verify" => {
                let t = Tmp::new(&self.dir)?;
                let r = backup::unpack(Path::new(&a.s("path")?), &o.master, &t.0)?;
                audit(&o.c, "verify", "backup", 0, &a.s("path")?)?;
                return Ok(r);
            }
            "tick" => return self.tick(o, a),
            "attach.add" => return self.attach(o, a),
            "attach.get" => return self.read_file(o, a.i("id")?),
            "attach.export" => {
                let f = self.read_file(o, a.i("id")?)?;
                fs::write(a.s("path")?, unb64(&f.s("data")?)?)?;
                audit(&o.c, "export", "attachments", a.i("id")?, "")?;
                return Ok(json!({}));
            }
            "attach.delete" => {
                let id = a.i("id")?;
                let t = o.c.transaction()?;
                let r = link::logged(&t, cmd, a, || Ok(json!({ "blob": attach_drop(&t, id)? })))?;
                t.commit()?;
                shred(&self.dir.join("files").join(r.s("blob")?));
                return Ok(json!({}));
            }
            "trash.purge" => {
                let t = o.c.transaction()?;
                let blobs = entities::purge(&t)?;
                t.commit()?;
                for b in blobs { shred(&self.dir.join("files").join(b)); }
                o.c.execute_batch("VACUUM")?;
                return Ok(json!({}));
            }
            "password.change" => {
                let mut v = self.vault()?;
                let dev = self.device()?;
                v.open_password(&a.s("current")?, &dev)?;
                v.set_password(&o.master, &a.s("password")?, &dev)?;
                self.save_vault(&v)?;
                audit(&o.c, "password", "session", 0, "")?;
                return Ok(json!({}));
            }
            "recovery.new" => {
                let v = self.vault()?;
                let dev = self.device()?;
                let pw = a.s("password")?;
                v.open_password(&pw, &dev)?;
                let code = new_recovery_code();
                self.save_vault(&Vault::create(&o.master, &pw, &dev, &code, self.kdf)?)?;
                audit(&o.c, "recovery_code", "session", 0, "")?;
                return Ok(json!({ "recovery_code": code }));
            }
            "report.xlsx" | "table.xlsx" => {
                let b = if cmd == "report.xlsx" { reports::xlsx(&o.c, a)? } else { reports::table_xlsx(a)? };
                audit(&o.c, "export", "report", 0, "xlsx")?;
                return match a.os("path") {
                    Some(p) => { fs::write(p, b)?; Ok(json!({})) }
                    None => Ok(json!({ "data": b64(&b) })),
                };
            }
            "backup.list" => {
                let f = self.backup_dir(&o.c);
                let mut v = backup::scan(&f);
                if f != self.backups { v.extend(backup::scan(&self.backups)); }
                for x in &mut v {
                    if let Ok(h) = one(&o.c, "SELECT cloud_status, cloud_error, cloud_attempts FROM backup_history WHERE path=?1 ORDER BY id DESC LIMIT 1", &[&x.s("path")?]) {
                        for k in ["cloud_status", "cloud_error", "cloud_attempts"] { x[k] = h[k].clone(); }
                    }
                }
                return Ok(json!({"folder": f.to_string_lossy(), "items": v}));
            }
            _ => {}
        }
        let t = o.c.transaction()?;
        let r = link::logged(&t, cmd, a, || command(&t, cmd, a))?;
        t.commit()?;
        Ok(r)
    }

    /// Housekeeping the interface requests once a minute and right after unlocking.
    fn tick(&self, o: &mut Open, a: &Value) -> R<Value> {
        let t = o.c.transaction()?;
        // On a paired phone the computer records what repeats, so that it is never recorded twice.
        let (posted, problem) = match if link::is_phone(&t) { Ok(0) } else { finance::run_due(&t) } { Ok(n) => (n, None), Err(x) => (0, Some(x.json())) };
        if problem.is_none() { t.commit()?; } else { t.rollback()?; }
        let t = o.c.transaction()?;
        let b = reports::budgets(&t, &a["month"], &a["year"]).unwrap_or_default();
        let new = life::remind(&t, &b)?;
        t.commit()?;
        let mut backed = false;
        let mut backup_error = None;
        let day = today();
        if db::setting(&o.c, "auto_backup").as_deref() != Some("0") && db::setting(&o.c, "last_auto_backup").as_deref() != Some(&day) {
            let f = self.backup_dir(&o.c);
            // If an external drive is unplugged, still keep a copy on this computer.
            let r = self.backup(o, &f, "daily").or_else(|x| { backup_error = Some(x.json()); self.backup(o, &self.backups, "daily") });
            if r.is_ok() {
                backed = true;
                db::set_setting(&o.c, "last_auto_backup", &day)?;
                let keep = db::setting(&o.c, "backup_keep").and_then(|s| s.parse().ok()).unwrap_or(14usize).max(1);
                for x in backup::scan(&f).iter().filter(|x| x["kind"] == "daily").skip(keep) { let _ = fs::remove_file(x.s("path")?); }
            }
        }
        let pending = scalar(&o.c, "SELECT COUNT(*) FROM backup_history WHERE cloud_status IN('pending','failed') AND cloud_next<=?1", &[&stamp()])?;
        Ok(json!({"posted": posted, "problem": problem, "new": new, "backup": backed, "backup_error": backup_error, "cloud_pending": pending > 0,
            "unread": scalar(&o.c, "SELECT COUNT(*) FROM notifications WHERE read_at IS NULL", &[])?}))
    }
    pub(crate) fn backup(&self, o: &Open, folder: &Path, kind: &str) -> R<PathBuf> {
        let p = backup::create(&o.c, &self.dir, folder, &o.master, &self.vault()?, kind, VERSION)?;
        let cloud = db::setting(&o.c, "cloud_enabled").as_deref() == Some("1");
        log_backup(&o.c, kind, &p, if cloud { "pending" } else { "none" })?;
        audit(&o.c, "create", "backup", 0, kind)?;
        Ok(p)
    }
    fn attach(&self, o: &mut Open, a: &Value) -> R<Value> {
        let data = match a.os("path") { Some(p) => fs::read(p)?, None => unb64(&a.s("data")?)? };
        if data.is_empty() || data.len() > MAX_FILE { return Err(e("FILE_SIZE")); }
        let name: String = a.s("filename")?.chars().map(|c| if "/\\:*?\"<>|".contains(c) || c.is_control() { '_' } else { c }).collect();
        let blob = hex(&random::<16>());
        let p = self.dir.join("files").join(&blob);
        let mut w = EncWriter::new(fs::File::create(&p)?, &subkey(&o.master, "files"), blob.as_bytes())?;
        w.write_all(&data)?;
        w.finish()?.sync_all()?;
        let row = json!({"owner_type": a["owner_type"], "owner_id": a["owner_id"], "filename": name, "mime": a.os("mime").unwrap_or("application/octet-stream".into()), "size": data.len(), "sha256": sha256_hex(&data), "blob": blob});
        let r = (|| { let t = o.c.transaction()?; let r = link::logged(&t, "attach.add", &row, || attach_row(&t, &row))?; t.commit()?; Ok(r) })();
        if r.is_err() { let _ = fs::remove_file(p); }
        r
    }
    fn read_file(&self, o: &Open, id: i64) -> R<Value> {
        let r = one(&o.c, "SELECT * FROM attachments WHERE id=?1", &[&id])?;
        let blob = r.s("blob")?;
        let mut b = vec![];
        DecReader::new(fs::File::open(self.dir.join("files").join(&blob))?, &subkey(&o.master, "files"), blob.as_bytes())?.read_to_end(&mut b)?;
        Ok(json!({"filename": r["filename"], "mime": r["mime"], "data": b64(&b)}))
    }

    // ------------------------------------------------------------ restore and erase

    fn swap_in(&self, t: &Path) -> R<()> {
        remove_db(&self.db_path());
        fs::rename(t.join("life.db"), self.db_path())?;
        let f = self.dir.join("files");
        let _ = fs::remove_dir_all(&f);
        fs::rename(t.join("files"), f)?;
        Ok(())
    }
    /// Replace everything with a backup. It is fully verified first and the current data is backed up.
    fn restore(&self, g: &mut Option<Open>, a: &Value) -> R<Value> {
        let o = g.as_ref().ok_or_else(|| e("LOCKED"))?;
        if link::is_phone(&o.c) { return Err(e("LINK_COMPUTER_ONLY")); }
        if !a.b("confirm") { return Err(e("CONFIRM")); }
        let path = PathBuf::from(a.s("path")?);
        let t = Tmp::new(&self.dir)?;
        let info = backup::unpack(&path, &o.master, &t.0)?;
        let safety = self.backup(o, &self.backups, "pre-restore")?;
        let master = o.master.clone();
        *g = None; // closes the database
        self.swap_in(&t.0)?;
        let mut c = db::open(&self.db_path(), &subkey(&master, "database"))?;
        db::migrate(&mut c)?;
        link::restored(&c)?;
        log_backup(&c, "pre-restore", &safety, "none")?;
        audit(&c, "restore", "backup", 0, &path.file_name().unwrap_or_default().to_string_lossy())?;
        *g = Some(Open { c, master });
        Ok(info)
    }
    /// First start on a new computer: open a backup with its recovery code and choose a password.
    fn restore_new(&self, a: &Value) -> R<Value> {
        let mut g = self.guard();
        if self.dir.join("vault.json").exists() { return Err(e("ALREADY_SET_UP")); }
        let (path, pw) = (PathBuf::from(a.s("path")?), a.s("password")?);
        if pw.chars().count() < 6 { return Err(e("PASSWORD_SHORT")); }
        let (h, _) = backup::read_header(&mut fs::File::open(&path)?)?;
        let m = h.vault.open_recovery(&a.s("code")?)?;
        fs::create_dir_all(&self.dir)?;
        let t = Tmp::new(&self.dir)?;
        let info = backup::unpack(&path, &m, &t.0)?;
        self.swap_in(&t.0)?;
        let mut v = h.vault;
        v.set_password(&m, &pw, &self.new_device()?)?;
        self.save_vault(&v)?;
        let o = self.start(m, &v)?;
        link::restored(&o.c)?;
        audit(&o.c, "restore", "backup", 0, "new device")?;
        *g = Some(o);
        Ok(info)
    }
    fn erase(&self, g: &mut Option<Open>, a: &Value) -> R<Value> {
        if g.is_none() { return Err(e("LOCKED")); }
        self.vault()?.open_password(&a.s("password")?, &self.device()?)?;
        *g = None;
        // Destroying the keys makes every remaining byte unreadable; the files are then removed as well.
        shred(&self.dir.join("vault.json"));
        let _ = self.store.delete(DEVICE);
        remove_db(&self.db_path());
        let _ = fs::remove_dir_all(self.dir.join("files"));
        for x in ["font", "font-link"] { let _ = fs::remove_dir_all(self.dir.join(x)); }
        let _ = fs::remove_file(self.dir.join("font-link.mark"));
        self.link_forget();
        if a.b("backups") { let _ = fs::remove_dir_all(self.backups.clone()); }
        Ok(json!({}))
    }

    // ------------------------------------------------------------ network (only when the user enabled it)

    fn cloud(&self, cmd: &str, a: &Value) -> R<Value> {
        let _one = self.cloud.lock().unwrap_or_else(|p| p.into_inner());
        // The database lock is released during transfers so the application stays responsive offline.
        let (cl, jobs, folder) = {
            let g = self.guard();
            let o = g.as_ref().ok_or_else(|| e("LOCKED"))?;
            if db::setting(&o.c, "cloud_enabled").as_deref() != Some("1") { return Err(e("CLOUD_OFF")); }
            let s = |k: &str| db::setting(&o.c, k).unwrap_or_default();
            let due = if a.b("force") { i64::MAX } else { stamp() };
            (Cloud { url: s("cloud_url"), user: s("cloud_user"), pass: s("cloud_pass") },
             rows(&o.c, "SELECT id,path,cloud_attempts FROM backup_history WHERE cloud_status IN('pending','failed') AND cloud_next<=?1 ORDER BY id LIMIT 20", &[&due])?, self.backup_dir(&o.c))
        };
        match cmd {
            "cloud.list" => Ok(json!(cl.list()?)),
            "cloud.download" => Ok(json!({"path": cl.download(&a.s("name")?, &folder)?.to_string_lossy()})),
            _ => {
                let (mut ok, mut last) = (0, None);
                for j in jobs {
                    let p = PathBuf::from(j.s("path")?);
                    let r = if p.exists() { cl.upload(&p).map(|_| "uploaded") } else { Ok("missing") };
                    let g = self.guard();
                    let Some(o) = g.as_ref() else { break };
                    let n = j.i("cloud_attempts")? + 1;
                    match &r {
                        Ok(s) => { ok += 1; o.c.execute("UPDATE backup_history SET cloud_status=?1, cloud_attempts=?2, cloud_error=NULL WHERE id=?3", params![s, n, j.i("id")?])?; }
                        // Retry after 1, 2, 4 ... minutes, at most every 6 hours, until it succeeds.
                        Err(x) => { o.c.execute("UPDATE backup_history SET cloud_status='failed', cloud_attempts=?1, cloud_error=?2, cloud_next=?3 WHERE id=?4", params![n, x.code, stamp() + (60i64 << (n - 1).min(9)).min(21600), j.i("id")?])?; last = Some(x.json()); }
                    }
                }
                Ok(json!({"uploaded": ok, "error": last}))
            }
        }
    }
    fn update_rates(&self, _a: &Value) -> R<Value> {
        let (bk, url) = {
            let g = self.guard();
            let o = g.as_ref().ok_or_else(|| e("LOCKED"))?;
            if db::setting(&o.c, "online_rates").as_deref() != Some("1") { return Err(e("RATES_OFF")); }
            (finance::book(&o.c), db::setting(&o.c, "rates_url").unwrap_or("https://open.er-api.com/v6/latest".into()))
        };
        // Only the currency code is sent; no personal or financial data leaves the computer.
        let ag: ureq::Agent = ureq::Agent::config_builder().timeout_global(Some(Duration::from_secs(20))).build().into();
        let txt = ag.get(format!("{url}/{bk}")).call().map_err(|x| ed("RATES_OFFLINE", x))?.body_mut().read_to_string().map_err(|x| ed("RATES_OFFLINE", x))?;
        let v: Value = serde_json::from_str(&txt).map_err(|x| ed("RATES_OFFLINE", x))?;
        if v["result"] != "success" || v["base_code"] != json!(bk) { return Err(ed("RATES_OFFLINE", "unexpected reply")); }
        let mut g = self.guard();
        let o = g.as_mut().ok_or_else(|| e("LOCKED"))?;
        let t = o.c.transaction()?;
        let mut n = 0;
        for r in rows(&t, "SELECT code FROM currencies WHERE active=1", &[])? {
            let cur = r.s("code")?;
            // f64 Display never uses exponents in Rust, so the text parses exactly.
            if let Some(x) = v["rates"][&cur].as_f64().filter(|x| *x > 0.0 && cur != bk) {
                let r = crate::money::invert(crate::money::parse_rate(&format!("{x}"))?)?;
                link::logged(&t, "rates.online", &json!({"currency": cur, "date": today(), "rate_e12": r}), || { finance::save_rate(&t, &cur, &today(), r, "online")?; Ok(json!({})) })?;
                n += 1;
            }
        }
        audit(&t, "update", "exchange_rates", n, "online")?;
        t.commit()?;
        Ok(json!({ "updated": n }))
    }
}

/// Settings the interface may change. The book currency is fixed at setup because the ledger is kept in it.
const SETTINGS: &[&str] = &["reporting_currency", "language", "theme", "calendar", "numerals", "auto_lock", "reminders", "auto_backup", "backup_keep", "backup_folder",
    "cloud_enabled", "cloud_url", "cloud_user", "cloud_pass", "online_rates", "week_start", "auto_update", "show_currencies"];

pub(crate) fn command(c: &Connection, cmd: &str, a: &Value) -> R<Value> {
    let entity = || a.s("entity");
    match cmd {
        "list" => entities::list(c, &entity()?, a),
        "save" => match entity()?.as_str() {
            "accounts" => finance::save_account(c, a),
            "debts" => finance::save_debt(c, a),
            "assets" => finance::save_asset(c, a),
            "transactions" => finance::save_tx(c, a),
            "recurring_items" => {
                let mut b = a.clone();
                if let Some(acc) = a.oi("account_id") { finance::account_currency(c, acc)?; }
                if a.oi("id").is_none() { b["next_due"] = a["start_date"].clone(); }
                else if let Some(sd) = a.os("start_date") {
                    let old = one(c, "SELECT start_date,next_due FROM recurring_items WHERE id=?1", &[&a.i("id")?])?;
                    // A changed start date reschedules from there; already settled occurrences are not repeated.
                    if old.s("start_date")? != sd { b["next_due"] = json!(if sd >= old.s("next_due")? { sd } else { next_after(&sd, &a.s("freq")?, a.oi("interval").unwrap_or(1), &add_days(&old.s("next_due")?, -1)?)? }); }
                }
                entities::save(c, "recurring_items", &b)
            }
            "tasks" => {
                let mut b = a.clone();
                if a.os("freq").is_some() {
                    if a.os("due_date").is_none() { return Err(ed("REQUIRED", "due_date")); }
                    b["anchor"] = a["due_date"].clone();
                }
                entities::save(c, "tasks", &b)
            }
            "calendar_events" => {
                if a.os("end_date").is_some_and(|x| Some(x) < a.os("date")) { return Err(e("END_BEFORE_START")); }
                entities::save(c, "calendar_events", a)
            }
            x => entities::save(c, x, a),
        },
        "delete" => { let id = a.i("id")?; match entity()?.as_str() {
            "accounts" => finance::delete_account(c, id),
            "transactions" => finance::void_tx(c, id),
            "debts" => finance::delete_ledgered(c, "debts", "debt", id),
            "savings_goals" => finance::delete_ledgered(c, "savings_goals", "savings", id),
            "assets" => finance::delete_ledgered(c, "assets", "asset", id),
            x => entities::delete(c, x, id),
        } }
        "restore" => { let id = a.i("id")?; match entity()?.as_str() {
            "transactions" => finance::restore_tx(c, id),
            "debts" => finance::restore_ledgered(c, "debts", "debt", id),
            "savings_goals" => finance::restore_ledgered(c, "savings_goals", "savings", id),
            "assets" => finance::restore_ledgered(c, "assets", "asset", id),
            x => entities::restore(c, x, id),
        } }
        "trash.list" => entities::trash(c),
        "tx.list" => finance::list_tx(c, a),
        "tx.totals" => finance::tx_totals(c, a),
        "tx.entries" => finance::entries(c, a.i("id")?),
        "accounts" => finance::accounts(c),
        "accounts.balance" => finance::set_balance(c, a),
        "parts" => reports::parts(c, a),
        "debts" => finance::debts(c),
        "debts.total" => finance::debts_total(c, &a.s("direction")?),
        "debts.pay" => finance::pay_debt(c, a),
        "savings" => finance::savings(c),
        "savings.move" => finance::move_savings(c, a),
        "assets" => finance::assets(c),
        "assets.revalue" => finance::revalue_asset(c, a),
        "assets.sell" => finance::sell_asset(c, a),
        "budgets" => Ok(json!(reports::budgets(c, &a["month"], &a["year"])?)),
        "recurring.post" => finance::post_recurring(c, a.i("id")?, a.os("date")),
        "recurring.skip" => finance::skip_recurring(c, a.i("id")?),
        "currencies" => {
            let t = today();
            let mut v = rows(c, "SELECT c.*, (SELECT date FROM exchange_rates r WHERE r.currency=c.code AND date<=?1 ORDER BY date DESC LIMIT 1) AS rate_date,
                EXISTS(SELECT 1 FROM transaction_entries e WHERE e.currency=c.code) OR EXISTS(SELECT 1 FROM accounts a WHERE a.currency=c.code) AS used FROM currencies c ORDER BY c.rowid", &[&t])?;
            for r in &mut v { r["rate_e12"] = json!(finance::rate_on(c, &r.s("code")?, &t).ok()); }
            Ok(json!({"book": finance::book(c), "reporting": reports::reporting(c), "items": v}))
        }
        "currencies.save" => {
            let code = a.s("code")?.to_uppercase();
            if !code.chars().all(|x| x.is_ascii_alphanumeric()) { return Err(ed("INVALID_DATA", "code")); }
            let used = scalar(c, "SELECT EXISTS(SELECT 1 FROM transaction_entries WHERE currency=?1) OR EXISTS(SELECT 1 FROM accounts WHERE currency=?1) OR EXISTS(SELECT 1 FROM budgets WHERE currency=?1) OR EXISTS(SELECT 1 FROM savings_goals WHERE currency=?1) OR EXISTS(SELECT 1 FROM recurring_items WHERE currency=?1) OR ?1=?2", &[&code, &finance::book(c)])?;
            let old: Option<i64> = c.query_row("SELECT decimals FROM currencies WHERE code=?1", [&code], |r| r.get(0)).ok();
            let dec = a.oi("decimals").unwrap_or(2);
            // Changing decimals would silently rescale recorded amounts.
            if used != 0 && old.is_some_and(|d| d != dec) { return Err(e("DECIMALS_FIXED")); }
            c.execute("INSERT INTO currencies(code,name,symbol,decimals,active) VALUES(?1,?2,?3,?4,?5) ON CONFLICT(code) DO UPDATE SET name=excluded.name,symbol=excluded.symbol,decimals=excluded.decimals,active=excluded.active",
                params![code, a.s("name")?, a.os("symbol").unwrap_or_default(), dec, if a["active"].is_null() { 1 } else { a.b("active") as i64 }])?;
            audit(c, "update", "currencies", 0, &code)?;
            Ok(json!({}))
        }
        "rates.list" => Ok(json!(rows(c, "SELECT * FROM exchange_rates WHERE (?1='' OR currency=?1) ORDER BY date DESC, currency LIMIT 1000", &[&a.os("currency").unwrap_or_default()])?)),
        "rates.save" => {
            let r = crate::money::parse_rate(&a.s("rate")?)?;
            finance::save_rate(c, &a.s("currency")?, &a.date("date")?, if a.b("inverse") { crate::money::invert(r)? } else { r }, "manual")?;
            audit(c, "update", "exchange_rates", 0, &format!("{} {}", a.s("currency")?, a.s("date")?))?;
            Ok(json!({}))
        }
        "rates.delete" => { c.execute("DELETE FROM exchange_rates WHERE id=?1", [a.i("id")?])?; audit(c, "delete", "exchange_rates", a.i("id")?, "")?; Ok(json!({})) }
        "convert" => {
            let (f, t) = (a.s("from")?, a.s("to")?);
            let m = crate::money::parse_minor(&a.s("amount")?, finance::decimals(c, &f)?)?;
            Ok(json!({"amount_minor": finance::exchange(c, m, &f, &t, &a.os("date").unwrap_or_else(today))?, "currency": t}))
        }
        "tasks.toggle" => life::toggle_task(c, a.i("id")?),
        "goals" => life::goals(c),
        "goals.milestone" => life::milestone(c, a),
        "habits" => life::habits(c),
        "habits.toggle" => life::toggle_habit(c, a),
        "calendar" => Ok(json!(life::calendar(c, &a.s("from")?, &a.s("to")?)?)),
        "payments" => Ok(json!(life::payments(c, &a.s("from")?, &a.s("to")?)?)),
        "notifications" => Ok(json!(rows(c, "SELECT * FROM notifications ORDER BY read_at IS NOT NULL, id DESC LIMIT 200", &[])?)),
        "notifications.read" => { c.execute("UPDATE notifications SET read_at=?1 WHERE read_at IS NULL AND (?2=0 OR id=?2)", params![now(), a.oi("id").unwrap_or(0)])?; Ok(json!({})) }
        "search" => life::search(c, &a.os("q").unwrap_or_default()),
        "dashboard" => reports::dashboard(c, a),
        "report" => reports::report(c, a),
        "attach.list" => Ok(json!(rows(c, "SELECT id,filename,mime,size,created_at FROM attachments WHERE owner_type=?1 AND owner_id=?2 ORDER BY id", &[&a.s("owner_type")?, &a.i("owner_id")?])?)),
        "audit" => Ok(json!(rows(c, "SELECT * FROM audit_logs ORDER BY id DESC LIMIT 500", &[])?)),
        "verify" => finance::verify_ledger(c),
        "settings" => {
            let mut m = json!({});
            for r in rows(c, "SELECT key,value FROM app_settings", &[])? { m[r.s("key")?] = r["value"].clone(); }
            // The cloud password is write-only from the interface.
            m["cloud_pass"] = json!(if m["cloud_pass"].as_str().is_some_and(|s| !s.is_empty()) { "set" } else { "" });
            m["name"] = one(c, "SELECT name FROM user_profile WHERE id=1", &[])?["name"].clone();
            Ok(m)
        }
        "settings.set" => {
            for (k, v) in a.as_object().ok_or_else(|| e("INVALID_DATA"))? {
                let s = v.as_str().map(String::from).unwrap_or_else(|| if v.is_null() { String::new() } else { v.to_string() });
                match k.as_str() {
                    "name" => { c.execute("UPDATE user_profile SET name=?1 WHERE id=1", [&s])?; }
                    "reporting_currency" => { finance::rate_on(c, &s, &today())?; db::set_setting(c, k, &s)?; }
                    "show_currencies" => {
                        for x in s.split(',').filter(|x| !x.is_empty()) { finance::decimals(c, x)?; }
                        db::set_setting(c, k, &s)?;
                    }
                    "cloud_url" => { if !s.is_empty() { Cloud::check(&s)?; } db::set_setting(c, k, &s)?; }
                    k if SETTINGS.contains(&k) => db::set_setting(c, k, &s)?,
                    _ => return Err(ed("INVALID_DATA", k)),
                }
                audit(c, "update", "settings", 0, k)?;
            }
            Ok(json!({}))
        }
        _ => Err(ed("UNKNOWN_COMMAND", cmd)),
    }
}

pub(crate) fn attach_row(c: &Connection, a: &Value) -> R<Value> {
    c.execute("INSERT INTO attachments(owner_type,owner_id,filename,mime,size,sha256,blob,created_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
        params![a.s("owner_type")?, a.i("owner_id")?, a.s("filename")?, a.s("mime")?, a.i("size")?, a.s("sha256")?, a.s("blob")?, now()])?;
    let id = c.last_insert_rowid();
    audit(c, "create", "attachments", id, &a.s("filename")?)?;
    Ok(json!({ "id": id }))
}
/// Remove the record of a file. Returns the name of the stored file, to be erased once that is certain.
pub(crate) fn attach_drop(c: &Connection, id: i64) -> R<String> {
    let blob = one(c, "SELECT blob FROM attachments WHERE id=?1", &[&id])?.s("blob")?;
    c.execute("DELETE FROM attachments WHERE id=?1", [id])?;
    audit(c, "delete", "attachments", id, "")?;
    Ok(blob)
}
fn stamp() -> i64 { chrono::Utc::now().timestamp() }
fn log_backup(c: &Connection, kind: &str, p: &Path, cloud: &str) -> R<()> {
    c.execute("INSERT INTO backup_history(at,kind,path,size,status,cloud_status) VALUES(?1,?2,?3,?4,'ok',?5)", params![now(), kind, p.to_string_lossy(), fs::metadata(p).map_or(0, |m| m.len() as i64), cloud])?;
    Ok(())
}
pub(crate) fn remove_db(p: &Path) {
    for s in ["", "-wal", "-shm"] { let _ = fs::remove_file(format!("{}{s}", p.to_string_lossy())); }
}
pub(crate) fn shred(p: &Path) {
    if let Ok(m) = fs::metadata(p) {
        if let Ok(mut f) = fs::OpenOptions::new().write(true).open(p) { let _ = f.write_all(&vec![0u8; m.len() as usize]); let _ = f.sync_all(); }
    }
    let _ = fs::remove_file(p);
}
/// Working folder that disappears again whatever happens.
pub(crate) struct Tmp(pub(crate) PathBuf);
impl Tmp {
    pub(crate) fn new(d: &Path) -> R<Tmp> { let p = d.join(format!("tmp-{}", hex(&random::<6>()))); fs::create_dir_all(&p)?; Ok(Tmp(p)) }
}
impl Drop for Tmp { fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); } }
