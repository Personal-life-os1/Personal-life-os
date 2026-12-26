//! Two complete copies of the application, a computer and a phone, talking over real sockets.
use plos_core::{crypto::b64, util::*, App, Kdf, SecretStore, R};
use serde_json::{json, Value};
use std::{collections::HashMap, fs, io::{Read, Write}, net::{TcpListener, TcpStream}, sync::{atomic::{AtomicU16, AtomicUsize, Ordering}, Arc, Mutex}, thread, time::Duration};

#[derive(Default, Clone)]
struct Mem(Arc<Mutex<HashMap<String, String>>>);
impl SecretStore for Mem {
    fn get(&self, n: &str) -> R<Option<String>> { Ok(self.0.lock().unwrap().get(n).cloned()) }
    fn set(&self, n: &str, v: &str) -> R<()> { self.0.lock().unwrap().insert(n.into(), v.into()); Ok(()) }
    fn delete(&self, n: &str) -> R<()> { self.0.lock().unwrap().remove(n); Ok(()) }
}
const FAST: Kdf = Kdf { mem_kib: 64, passes: 1 };
static NEXT: AtomicU16 = AtomicU16::new(0);
fn port() -> u16 { 20000 + (std::process::id() % 20000) as u16 + NEXT.fetch_add(1, Ordering::SeqCst) }

struct D { app: Arc<App>, dir: tempfile::TempDir, store: Mem, port: u16 }
impl D {
    fn new(port: u16) -> D {
        let (dir, store) = (tempfile::tempdir().unwrap(), Mem::default());
        let app = Arc::new(App::new(dir.path().into(), Box::new(store.clone()), FAST).with_port(port));
        app.call("setup", &json!({"password":"secret1","currency":"SAR","name":"x"})).unwrap();
        app.call("settings.set", &json!({"auto_backup":"0"})).unwrap();
        D { app, dir, store, port }
    }
    fn ok(&self, c: &str, a: Value) -> Value { self.app.call(c, &a).unwrap_or_else(|x| panic!("{c}: {x:?}")) }
    fn err(&self, c: &str, a: Value) -> String { self.app.call(c, &a).expect_err(c).code }
    fn new_(&self, ent: &str, mut a: Value) -> i64 { a["entity"] = json!(ent); self.ok("save", a).i("id").unwrap() }
    fn acc(&self, name: &str, open: &str) -> i64 { self.new_("accounts", json!({"name":name,"type":"bank","currency":"SAR","opening":open,"date":"2026-01-01"})) }
    fn cat(&self, n: &str) -> i64 { self.ok("list", json!({"entity":"categories"})).as_array().unwrap().iter().find(|c| c["name"] == n).unwrap().i("id").unwrap() }
    fn spend(&self, acc: i64, amt: &str, d: &str) -> i64 { self.new_("transactions", json!({"kind":"expense","date":"2026-02-01","account_id":acc,"category_id":self.cat("Housing"),"amount":amt,"description":d})) }
    fn sync(&self) -> Value { self.ok("link.sync", json!({})) }
    fn names(&self) -> Vec<String> { let mut v: Vec<String> = self.ok("tx.list", json!({})).as_array().unwrap().iter().filter_map(|t| t.os("description")).collect(); v.sort(); v }
    fn count(&self, d: &str) -> usize { self.names().iter().filter(|x| *x == d).count() }
}
/// What a person sees, on either device.
fn view(d: &D) -> Value {
    assert_eq!(d.ok("verify", json!({}))["ok"], true);
    let mut v = json!({"tx": d.ok("tx.list", json!({})), "acc": d.ok("accounts", json!({})), "debts": d.ok("debts", json!({})), "sv": d.ok("savings", json!({})), "as": d.ok("assets", json!({})),
        "goals": d.ok("goals", json!({})), "habits": d.ok("habits", json!({})), "cur": d.ok("currencies", json!({})), "trash": d.ok("trash.list", json!({}))});
    for e in ["tasks", "notes", "documents", "calendar_events", "budgets", "recurring_items", "categories"] { v[e] = d.ok("list", json!({"entity": e})); }
    v
}
fn same(a: &D, b: &D) { let (x, y) = (view(a), view(b)); for (k, v) in x.as_object().unwrap() { assert_eq!(v, &y[k], "{k}"); } }
fn pair(mac: &D, phone: &D) {
    let code = mac.ok("link.code", json!({})).s("code").unwrap();
    while mac.ok("link.status", json!({}))["listening"] != true { thread::sleep(Duration::from_millis(50)); }
    phone.ok("link.join", json!({"code": code, "password": "secret1", "host": "127.0.0.1", "name": "Test phone"}));
}
fn two() -> (D, D) {
    let p = port();
    let (mac, phone) = (D::new(p), D::new(p));
    mac.app.serve();
    (mac, phone)
}

#[test]
fn both_sides_keep_every_change() {
    let (mac, phone) = two();
    let bank = mac.acc("Bank", "10000");
    let lunch = mac.spend(bank, "50", "lunch");
    let debt = mac.new_("debts", json!({"direction":"owe","counterparty":"Karim","currency":"SAR","principal":"900","date":"2026-01-01","installments":3,"first_due":"2026-02-01"}));
    mac.ok("settings.set", json!({"language":"ar"}));
    phone.acc("Trial", "1");
    pair(&mac, &phone);
    same(&mac, &phone);
    let s = phone.ok("settings", json!({}));
    assert_eq!((s["language"].clone(), s["link_role"].clone()), (json!("ar"), json!("phone")));
    assert_eq!(mac.ok("link.status", json!({}))["peers"][0]["name"], "Test phone");
    phone.sync(); // the computer noted the pairing itself
    assert_eq!(phone.sync()["changed"], false);

    // Apart: new records on both sides get the same numbers.
    let m_cash = mac.acc("Mac cash", "100");
    mac.spend(m_cash, "5", "from mac");
    mac.new_("tasks", json!({"title":"mac task"}));
    let p_cash = phone.acc("Phone cash", "200");
    assert_eq!(m_cash, p_cash);
    let tea = phone.spend(p_cash, "7", "tea");
    let tea = phone.ok("save", json!({"entity":"transactions","id":tea,"kind":"expense","date":"2026-02-01","account_id":p_cash,"category_id":phone.cat("Housing"),"amount":"8","description":"tea, corrected"})).i("id").unwrap();
    phone.new_("transactions", json!({"kind":"transfer","date":"2026-02-02","account_id":bank,"to_account_id":p_cash,"amount":"30","description":"to phone cash"}));
    phone.ok("debts.pay", json!({"debt_id":debt.to_string(),"account_id":p_cash,"date":"2026-02-03","principal":"100"}));
    let gone = phone.spend(bank, "1", "gone");
    phone.ok("delete", json!({"entity":"transactions","id":gone}));
    phone.ok("delete", json!({"entity":"transactions","id":lunch}));
    let task = phone.new_("tasks", json!({"title":"phone task"}));
    phone.ok("tasks.toggle", json!({"id":task}));
    let goal = phone.new_("goals", json!({"title":"read","area":"personal","horizon":"short"}));
    phone.ok("goals.milestone", json!({"op":"add","goal_id":goal,"title":"chapter 1"}));
    let ms = phone.ok("goals", json!({})).as_array().unwrap()[0]["milestones"][0].i("id").unwrap();
    phone.ok("goals.milestone", json!({"op":"toggle","id":ms}));
    let h = phone.new_("habits", json!({"name":"walk"}));
    phone.ok("habits.toggle", json!({"id":h,"date":today()}));
    let sv = phone.new_("savings_goals", json!({"name":"Hajj","currency":"SAR","target":"5000"}));
    phone.ok("savings.move", json!({"goal_id":sv,"account_id":p_cash,"date":"2026-02-04","amount":"20","direction":"deposit"}));
    let car = phone.new_("assets", json!({"name":"Car","type":"vehicle","currency":"SAR","value":"4000","date":"2026-01-01"}));
    phone.ok("assets.revalue", json!({"asset_id":car,"value":"3500","date":"2026-02-05"}));
    phone.ok("rates.save", json!({"currency":"USD","date":"2026-02-01","rate":"3.75"}));
    phone.ok("settings.set", json!({"show_currencies":"SAR,USD","theme":"dark"}));
    assert!(tea > 0 && phone.ok("link.status", json!({})).i("waiting").unwrap() > 15);
    let (before, r) = (mac.ok("link.status", json!({})).i("changes").unwrap(), phone.sync());
    assert_eq!(r["problems"], json!([]));
    assert!(mac.ok("link.status", json!({})).i("changes").unwrap() > before);
    same(&mac, &phone);
    assert_eq!(mac.names(), ["Bank", "Car", "Car", "Hajj", "Karim", "Karim", "Mac cash", "Phone cash", "from mac", "tea, corrected", "to phone cash"]);
    let bal = |d: &D, n: &str| d.ok("accounts", json!({})).as_array().unwrap().iter().find(|a| a["name"] == n).unwrap().i("balance_minor").unwrap();
    assert_eq!((bal(&mac, "Mac cash"), bal(&mac, "Phone cash"), bal(&mac, "Bank")), (9500, 10200, 997000));
    // looks stay with each device, shared settings follow
    assert_eq!((mac.ok("settings", json!({}))["theme"].clone(), mac.ok("settings", json!({}))["show_currencies"].clone(), phone.ok("settings", json!({}))["theme"].clone()), (Value::Null, json!("SAR,USD"), json!("dark")));
    assert_eq!(phone.ok("link.status", json!({}))["waiting"], 0);
    // and it goes on working after another round, with the numbers the computer gave
    let p_cash = phone.ok("accounts", json!({})).as_array().unwrap().iter().find(|a| a["name"] == "Phone cash").unwrap().i("id").unwrap();
    assert_ne!(p_cash, m_cash);
    phone.spend(p_cash, "2", "second round");
    phone.sync();
    same(&mac, &phone);
    assert_eq!(mac.count("second round"), 1);
    // locked: nothing answers
    mac.ok("lock", json!({}));
    thread::sleep(Duration::from_millis(1200));
    assert_eq!(phone.err("link.sync", json!({})), "LINK_OFFLINE");
    mac.ok("unlock", json!({"password":"secret1"}));
    thread::sleep(Duration::from_millis(1500));
    phone.sync();
    // the phone opens again with its own password
    drop(phone.app.call("lock", &json!({})));
    phone.ok("unlock", json!({"password":"secret1"}));
    same(&mac, &phone);
    phone.ok("link.unpair", json!({}));
    assert_eq!(phone.err("link.sync", json!({})), "LINK_NONE");
}
#[test]
fn only_the_right_code_opens() {
    let (mac, phone) = two();
    let code = mac.ok("link.code", json!({})).s("code").unwrap();
    let bad: String = { let mut c: Vec<char> = code.chars().collect(); let l = c.len() - 1; c[l] = if c[l] == '1' { '2' } else { '1' }; c.into_iter().collect() };
    let j = |c: &str, pw: &str| phone.err("link.join", json!({"code": c, "password": pw, "host": "127.0.0.1", "quick": true}));
    assert_eq!(j(&code, "wrongpw"), "WRONG_PASSWORD");
    thread::sleep(Duration::from_millis(900));
    for _ in 0..5 { assert_eq!(j(&bad, "secret1"), "LINK_CODE"); }
    // After five wrong tries even the right code is dead.
    assert_eq!(j(&code, "secret1"), "LINK_CODE");
    assert!(mac.ok("link.status", json!({}))["code"].is_null());
    assert!(mac.ok("link.status", json!({}))["peers"].as_array().unwrap().is_empty());
    // A stranger that was never paired gets nothing.
    pair(&mac, &phone);
    let other = D::new(mac.port);
    let c2 = mac.ok("link.code", json!({})).s("code").unwrap();
    other.ok("link.join", json!({"code": c2, "password": "secret1", "host": "127.0.0.1"}));
    let id = mac.ok("link.status", json!({}))["peers"][1].s("id").unwrap();
    mac.ok("link.unpair", json!({"id": id}));
    assert_eq!(other.err("link.sync", json!({})), "LINK_REFUSED");
    phone.sync();
}

/// Sits between the two and cuts the line after so many bytes from the computer.
fn cutter(to: u16) -> (u16, Arc<AtomicUsize>, Arc<Mutex<Vec<u8>>>) {
    let (p, cut, seen) = (port(), Arc::new(AtomicUsize::new(usize::MAX)), Arc::new(Mutex::new(vec![])));
    let l = TcpListener::bind(("127.0.0.1", p)).unwrap();
    let (c2, s2) = (cut.clone(), seen.clone());
    thread::spawn(move || for a in l.incoming().flatten() {
        let Ok(b) = TcpStream::connect(("127.0.0.1", to)) else { continue };
        let (mut a1, mut b1, s3) = (a.try_clone().unwrap(), b.try_clone().unwrap(), s2.clone());
        thread::spawn(move || { let mut x = [0; 4096]; while let Ok(n) = a1.read(&mut x) { if n == 0 { break; } s3.lock().unwrap().extend(&x[..n]); if b1.write_all(&x[..n]).is_err() { break; } } let _ = b1.shutdown(std::net::Shutdown::Both); });
        let (mut a, mut b, mut left, s3) = (a, b, c2.load(Ordering::SeqCst), s2.clone());
        thread::spawn(move || { let mut x = [0; 4096]; while let Ok(n) = b.read(&mut x) { let n = n.min(left); if n == 0 { break; } left -= n; s3.lock().unwrap().extend(&x[..n]); if a.write_all(&x[..n]).is_err() { break; } } let _ = a.shutdown(std::net::Shutdown::Both); let _ = b.shutdown(std::net::Shutdown::Both); });
    });
    (p, cut, seen)
}

#[test]
fn a_broken_line_never_loses_or_repeats_anything() {
    let p = port();
    let mac = D::new(p);
    mac.app.serve();
    let (mid, cut, seen) = cutter(p);
    let phone = D::new(mid);
    let bank = mac.acc("Bank SECRETNAME", "10000");
    pair(&mac, &phone);
    let mut n = 0;
    for at in [0, 1, 20, 34, 60, 100, 200, 400, 900, 1400, 2000, 4000, 9000, 60000, 200000] {
        n += 1;
        cut.store(at, Ordering::SeqCst);
        let cash = phone.acc(&format!("cash{n}"), "10");
        phone.spend(cash, "3", &format!("a{n}"));
        let _ = phone.app.call("link.sync", &json!({}));
        // more is written before the next attempt, on the account the computer may already know
        let cash = phone.ok("accounts", json!({})).as_array().unwrap().iter().find(|a| a["name"] == format!("cash{n}").as_str()).unwrap().i("id").unwrap();
        phone.spend(cash, "2", &format!("b{n}"));
        mac.spend(bank, "1", &format!("m{n}"));
        let _ = phone.app.call("link.sync", &json!({}));
        cut.store(usize::MAX, Ordering::SeqCst);
        assert_eq!(phone.sync()["problems"], json!([]), "cut at {at}");
        same(&mac, &phone);
        for x in ["a", "b", "m"] { assert_eq!(mac.count(&format!("{x}{n}")), 1, "{x} cut at {at}"); }
        assert_eq!(mac.ok("accounts", json!({})).as_array().unwrap().iter().find(|a| a["name"] == format!("cash{n}").as_str()).unwrap()["balance_minor"], 500);
    }
    // Nothing readable passed over the network.
    let s = seen.lock().unwrap();
    assert!(s.len() > 100_000);
    for w in ["SECRETNAME", "secret1", "cash1", "\"cmd\"", "SQLite format"] { assert!(!s.windows(w.len()).any(|x| x == w.as_bytes()), "{w}"); }
}

#[test]
fn conflicts_are_reported_and_kept_in_a_backup() {
    let (mac, phone) = two();
    let bank = mac.acc("Bank", "1000");
    let (x, y) = (mac.spend(bank, "10", "x"), mac.spend(bank, "20", "y"));
    pair(&mac, &phone);
    let edit = |d: &D, id: i64, amt: &str, t: &str| d.ok("save", json!({"entity":"transactions","id":id,"kind":"expense","date":"2026-02-01","account_id":bank,"category_id":d.cat("Housing"),"amount":amt,"description":t}));
    // Both edited x: the phone's version is written over the computer's newer one, not beside it.
    edit(&mac, x, "11", "x mac");
    edit(&phone, x, "12", "x phone");
    // y was deleted here and edited there.
    mac.ok("delete", json!({"entity":"transactions","id":y}));
    edit(&phone, y, "25", "y phone");
    // Both deleted the same task; and a fresh one took the number of a task erased for good.
    let t = phone.new_("tasks", json!({"title":"only phone"}));
    phone.ok("delete", json!({"entity":"tasks","id":t}));
    let r = phone.sync();
    assert_eq!(r["problems"].as_array().unwrap().len(), 1, "{r}");
    assert_eq!(r["problems"][0]["name"], "y phone");
    same(&mac, &phone);
    assert_eq!((mac.count("x phone"), mac.count("x mac"), mac.count("y phone")), (1, 0, 0));
    assert!(fs::read_dir(phone.dir.path().join("backups")).unwrap().flatten().filter(|f| f.file_name().to_string_lossy().contains("pre-sync")).count() >= 2);

    mac.ok("trash.purge", json!({}));
    let t = mac.new_("tasks", json!({"title":"old"}));
    phone.sync();
    mac.ok("delete", json!({"entity":"tasks","id":t}));
    mac.ok("trash.purge", json!({}));
    thread::sleep(Duration::from_millis(1100));
    assert_eq!(mac.new_("tasks", json!({"title":"new"})), t);
    phone.ok("save", json!({"entity":"tasks","id":t,"title":"old, edited"}));
    let r = phone.sync();
    assert_eq!(r["problems"][0]["code"], "NOT_FOUND");
    same(&mac, &phone);
    assert_eq!(mac.ok("list", json!({"entity":"tasks"}))[0]["title"], "new");
    assert_eq!(phone.err("trash.purge", json!({})), "LINK_COMPUTER_ONLY");

    // An older backup is restored on the computer while the phone has something waiting.
    let b = mac.ok("backup.create", json!({})).s("path").unwrap();
    mac.spend(bank, "1", "after backup");
    phone.sync();
    phone.spend(bank, "2", "waiting");
    mac.ok("backup.restore", json!({"path": b, "confirm": true}));
    let r = phone.sync();
    assert_eq!(r["problems"][0]["code"], "LINK_RESTORED");
    same(&mac, &phone);
    phone.spend(bank, "3", "goes on");
    assert_eq!(phone.sync()["problems"], json!([]));
    assert_eq!((mac.count("goes on"), mac.count("after backup")), (1, 0));
    same(&mac, &phone);
}

#[test]
fn files_fonts_and_repeating_payments() {
    let (mac, phone) = two();
    let bank = mac.acc("Bank", "1000");
    let doc = mac.new_("documents", json!({"title":"Passport"}));
    let big: Vec<u8> = (0..3_000_000u32).map(|i| (i.wrapping_mul(2654435761) >> 13) as u8).collect();
    mac.ok("attach.add", json!({"owner_type":"document","owner_id":doc,"filename":"scan.jpg","data":b64(&big)}));
    let ttf = [&[0u8, 1, 0, 0][..], &[7; 4000]].concat();
    fs::write(mac.dir.path().join("Bahij Mitra.ttf"), &ttf).unwrap();
    mac.ok("font.set", json!({"path": mac.dir.path().join("Bahij Mitra.ttf").to_string_lossy()}));
    pair(&mac, &phone);
    let f = phone.ok("font.get", json!({}));
    assert_eq!((f["source"].clone(), f["items"][0]["name"].clone(), f["items"][0]["data"].clone()), (json!("linked"), json!("Bahij Mitra.ttf"), json!(b64(&ttf))));
    let file = |d: &D, doc: i64, i: usize| { let id = d.ok("attach.list", json!({"owner_type":"document","owner_id":doc}))[i].i("id").unwrap(); (id, d.ok("attach.get", json!({"id":id})).s("data").unwrap()) };
    assert_eq!(file(&phone, doc, 0).1, b64(&big));

    let mine = phone.new_("documents", json!({"title":"Iqama"}));
    phone.ok("attach.add", json!({"owner_type":"document","owner_id":mine,"filename":"front.jpg","data":b64(b"front")}));
    phone.ok("attach.add", json!({"owner_type":"document","owner_id":mine,"filename":"back.jpg","data":b64(b"back")}));
    phone.ok("attach.delete", json!({"id": file(&phone, mine, 1).0}));
    phone.ok("attach.delete", json!({"id": file(&phone, doc, 0).0}));
    let r = phone.sync();
    assert_eq!(mac.ok("attach.list", json!({"owner_type":"document","owner_id":mine})).as_array().unwrap().len(), 1, "{r}");
    assert_eq!(file(&mac, mine, 0).1, b64(b"front"));
    for d in [&mac, &phone] { assert_eq!(fs::read_dir(d.dir.path().join("files")).unwrap().count(), 1); }
    same(&mac, &phone);

    // Rent falls due while both are open: the computer records it, once.
    mac.new_("recurring_items", json!({"kind":"expense","name":"Rent","currency":"SAR","amount":"100","account_id":bank,"category_id":mac.cat("Housing"),"freq":"yearly","interval":1,"start_date":today(),"auto_post":true}));
    phone.sync();
    let per = json!({"month":{"from":"2026-01-01","to":"2026-12-31"},"year":{"from":"2026-01-01","to":"2026-12-31"}});
    phone.ok("tick", per.clone());
    phone.sync();
    mac.ok("tick", per);
    phone.sync();
    same(&mac, &phone);
    assert_eq!(mac.count("Rent"), 1);

    // Stopped in the middle of an exchange: the next start finishes it.
    mac.spend(bank, "9", "while away");
    phone.sync();
    let d = phone.dir.path();
    phone.ok("lock", json!({}));
    fs::create_dir_all(d.join("incoming/files")).unwrap();
    fs::rename(d.join("life.db"), d.join("incoming/life.db")).unwrap();
    let again = D { app: Arc::new(App::new(d.into(), Box::new(phone.store.clone()), FAST).with_port(phone.port)), dir: tempfile::tempdir().unwrap(), store: phone.store.clone(), port: phone.port };
    again.ok("unlock", json!({"password":"secret1"}));
    assert!(!d.join("incoming").exists());
    same(&mac, &again);
}

#[test]
fn writing_while_the_copy_arrives() {
    let (mac, phone) = two();
    let bank = mac.acc("Bank", "100000");
    pair(&mac, &phone);
    let stop = Arc::new(AtomicUsize::new(0));
    let (app, s2) = (phone.app.clone(), stop.clone());
    let cat = phone.cat("Housing");
    let w = thread::spawn(move || { let mut n = 0; while s2.load(Ordering::SeqCst) == 0 { n += 1; app.call("save", &json!({"entity":"transactions","kind":"expense","date":"2026-02-01","account_id":bank,"category_id":cat,"amount":"1","description":format!("w{n}")})).unwrap(); thread::sleep(Duration::from_millis(23)); } n });
    for i in 0..12 { mac.spend(bank, "1", &format!("m{i}")); let _ = phone.app.call("link.sync", &json!({})); }
    stop.store(1, Ordering::SeqCst);
    let n = w.join().unwrap();
    assert_eq!(phone.sync()["problems"], json!([]));
    same(&mac, &phone);
    let names = mac.names();
    for i in 1..=n { assert_eq!(names.iter().filter(|x| **x == format!("w{i}")).count(), 1, "w{i} of {n}"); }
    for i in 0..12 { assert_eq!(mac.count(&format!("m{i}")), 1); }
}
