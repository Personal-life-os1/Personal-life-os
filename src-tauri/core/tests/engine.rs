use plos_core::{util::*, App, Kdf, SecretStore, E, R};
use serde_json::{json, Value};
use std::{collections::HashMap, fs, path::Path, sync::{Arc, Mutex}};

#[derive(Clone, Default)]
struct Mem(Arc<Mutex<HashMap<String, String>>>);
impl SecretStore for Mem {
    fn get(&self, n: &str) -> R<Option<String>> { Ok(self.0.lock().unwrap().get(n).cloned()) }
    fn set(&self, n: &str, v: &str) -> R<()> { self.0.lock().unwrap().insert(n.into(), v.into()); Ok(()) }
    fn delete(&self, n: &str) -> R<()> { self.0.lock().unwrap().remove(n); Ok(()) }
}
const FAST: Kdf = Kdf { mem_kib: 64, passes: 1 };
struct T { app: App, dir: tempfile::TempDir, store: Mem, code: String }
fn app(dir: &Path, s: &Mem) -> App { App::new(dir.into(), Box::new(s.clone()), FAST) }
fn setup(cur: &str) -> T {
    let (dir, store) = (tempfile::tempdir().unwrap(), Mem::default());
    let app = app(dir.path(), &store);
    let r = app.call("setup", &json!({"password":"secret1","currency":cur,"name":"X"})).unwrap();
    T { app, dir, store, code: r.s("recovery_code").unwrap() }
}
impl T {
    fn ok(&self, c: &str, a: Value) -> Value { self.app.call(c, &a).unwrap_or_else(|x| panic!("{c}: {x:?}")) }
    fn err(&self, c: &str, a: Value) -> String { match self.app.call(c, &a) { Err(E { code, .. }) => code, Ok(v) => panic!("{c} should fail, got {v}") } }
    fn new(&self, ent: &str, mut a: Value) -> i64 { a["entity"] = json!(ent); self.ok("save", a).i("id").unwrap() }
    fn acc(&self, name: &str, cur: &str, open: &str) -> i64 { self.new("accounts", json!({"name":name,"type":"bank","currency":cur,"opening":open,"date":"2026-01-01"})) }
    fn cat(&self, name: &str) -> i64 { self.ok("list", json!({"entity":"categories"})).as_array().unwrap().iter().find(|c| c["name"] == name).unwrap().i("id").unwrap() }
    fn bal(&self, id: i64) -> i64 { self.ok("accounts", json!({})).as_array().unwrap().iter().find(|a| a["id"] == id).unwrap().i("balance_minor").unwrap() }
    fn report(&self, f: &str, t: &str) -> Value { self.ok("report", json!({"from":f,"to":t,"months":[],"month":{"from":f,"to":t},"year":{"from":"2026-01-01","to":"2026-12-31"}})) }
    fn books(&self) { let v = self.ok("verify", json!({})); assert_eq!(v["ok"], true, "{v}"); }
}

#[test]
fn income_expense_transfer_and_net_worth() {
    let t = setup("SAR");
    let (a, b) = (t.acc("Bank", "SAR", "1000"), t.acc("Cash", "SAR", "0"));
    t.new("transactions", json!({"kind":"income","date":"2026-02-01","account_id":a,"category_id":t.cat("Salary"),"amount":"5000.10"}));
    let ex = t.new("transactions", json!({"kind":"expense","date":"2026-02-02","account_id":a,"category_id":t.cat("Housing"),"amount":"1200.05","description":"کرایه"}));
    t.new("transactions", json!({"kind":"transfer","date":"2026-02-03","account_id":a,"to_account_id":b,"amount":"300","fee":"2"}));
    assert_eq!((t.bal(a), t.bal(b)), (100000 + 500010 - 120005 - 30000 - 200, 30000));
    let r = t.report("2026-02-01", "2026-02-28");
    assert_eq!((r["income"].clone(), r["expense"].clone()), (json!(500010), json!(120205)), "transfer is not an expense, its fee is");
    assert_eq!(r["transfers"], 30000);
    assert_eq!(r["position"]["net_worth"], 100000 + 500010 - 120205);
    // edit replaces the posting, history is kept
    let e2 = t.ok("save", json!({"entity":"transactions","id":ex,"kind":"expense","date":"2026-02-02","account_id":a,"category_id":t.cat("Housing"),"amount":"1000"})).i("id").unwrap();
    assert_ne!(ex, e2);
    assert_eq!(t.report("2026-02-01", "2026-02-28")["expense"], 100200);
    // void and restore
    t.ok("delete", json!({"entity":"transactions","id":e2}));
    assert_eq!(t.report("2026-02-01", "2026-02-28")["expense"], 200);
    t.ok("restore", json!({"entity":"transactions","id":e2}));
    assert_eq!(t.report("2026-02-01", "2026-02-28")["expense"], 100200);
    assert_eq!(t.err("restore", json!({"entity":"transactions","id":ex})), "CANNOT_RESTORE");
    assert_eq!(t.err("delete", json!({"entity":"accounts","id":a})), "ACCOUNT_IN_USE");
    for (amt, code) in [("0", "AMOUNT_POSITIVE"), ("-5", "AMOUNT_POSITIVE"), ("1.234", "TOO_MANY_DECIMALS"), ("x", "INVALID_AMOUNT")] {
        assert_eq!(t.err("save", json!({"entity":"transactions","kind":"expense","date":"2026-02-02","account_id":a,"category_id":t.cat("Housing"),"amount":amt})), code);
    }
    assert_eq!(t.err("save", json!({"entity":"transactions","kind":"expense","date":"2026-02-30","account_id":a,"category_id":t.cat("Housing"),"amount":"1"})), "INVALID_DATE");
    assert_eq!(t.err("save", json!({"entity":"transactions","kind":"transfer","date":"2026-02-03","account_id":a,"to_account_id":a,"amount":"3"})), "SAME_ACCOUNT");
    // Arabic keyboard and Pashto keyboard forms of a letter find each other
    assert_eq!(t.ok("tx.list", json!({"voided":true})).as_array().unwrap().len(), 0);
    t.new("notes", json!({"title":"ګډ یادښت كتاب","body":"<p>a</p>","body_text":"a"}));
    assert_eq!(t.ok("search", json!({"q":"کتاب"})).as_array().unwrap().len(), 1);
    t.books();
}

#[test]
fn multi_currency_keeps_history() {
    let t = setup("SAR");
    let usd = t.new("accounts", json!({"name":"USD","type":"bank","currency":"USD","opening":"100","rate":"3.75","date":"2026-01-01"}));
    let sar = t.acc("SAR", "SAR", "1000");
    assert_eq!(t.err("save", json!({"entity":"accounts","name":"A","type":"cash","currency":"AFN","opening":"5"})), "NO_RATE");
    // failed command left nothing behind
    assert_eq!(t.ok("accounts", json!({})).as_array().unwrap().len(), 2);
    t.new("transactions", json!({"kind":"income","date":"2026-01-10","account_id":usd,"category_id":t.cat("Salary"),"amount":"10"}));
    let before = t.report("2026-01-01", "2026-01-31");
    assert_eq!(before["income"], 3750);
    t.ok("rates.save", json!({"currency":"USD","date":"2026-02-01","rate":"4"}));
    assert_eq!(t.report("2026-01-01", "2026-01-31")["income"], 3750, "later rates never rewrite earlier income");
    assert_eq!(t.report("2026-02-01", "2026-02-28")["position"]["net_worth"], 100000 + 110 * 400);
    assert_eq!(t.report("2026-01-01", "2026-01-31")["position"]["net_worth"], 100000 + 110 * 375);
    // spend 20 USD from the SAR account, bank charged 76 SAR: both amounts are preserved
    let x = t.new("transactions", json!({"kind":"expense","date":"2026-02-05","account_id":sar,"category_id":t.cat("Travel"),"amount":"20","currency":"USD","account_amount":"76"}));
    let v = t.ok("tx.list", json!({"id":x}));
    assert_eq!((v[0]["amount_minor"].clone(), v[0]["currency"].clone()), (json!(2000), json!("USD")));
    assert_eq!(t.bal(sar), 92400);
    assert_eq!(t.report("2026-02-01", "2026-02-28")["expense"], 7600);
    // cross-currency transfer moves value, creates no income
    t.new("transactions", json!({"kind":"transfer","date":"2026-02-06","account_id":usd,"to_account_id":sar,"amount":"50","to_amount":"199"}));
    assert_eq!((t.bal(usd), t.bal(sar)), (6000, 112300));
    let r = t.report("2026-02-01", "2026-02-28");
    assert_eq!((r["income"].clone(), r["expense"].clone()), (json!(0), json!(7600)));
    // reporting in another currency
    t.ok("settings.set", json!({"reporting_currency":"USD"}));
    let r = t.report("2026-02-01", "2026-02-28");
    assert_eq!((r["currency"].clone(), r["expense"].clone()), (json!("USD"), json!(2000)));
    assert_eq!(t.report("2026-01-01", "2026-01-31")["income"], 1000);
    assert_eq!(t.err("settings.set", json!({"reporting_currency":"EUR"})), "NO_RATE");
    // inverse quote and a zero-decimal currency
    t.ok("rates.save", json!({"currency":"IRR","date":"2026-02-01","rate":"250000","inverse":true}));
    let c = t.ok("convert", json!({"from":"SAR","to":"IRR","amount":"2","date":"2026-02-02"}));
    assert_eq!(c["amount_minor"], 500000);
    assert_eq!(t.err("currencies.save", json!({"code":"USD","name":"x","decimals":3})), "DECIMALS_FIXED");
    t.ok("currencies.save", json!({"code":"XAU","name":"Gold","decimals":4}));
    t.books();
}

#[test]
fn debts_savings_assets_never_look_like_spending() {
    let t = setup("USD");
    let a = t.acc("Bank", "USD", "1000");
    let d = t.new("debts", json!({"direction":"owe","counterparty":"Bank loan","currency":"USD","principal":"1000","date":"2026-01-05","account_id":a,"installments":3,"first_due":"2026-01-31"}));
    assert_eq!(t.bal(a), 200000);
    let v = t.ok("debts", json!({}));
    let due: Vec<_> = v[0]["installments"].as_array().unwrap().iter().map(|i| (i.s("due_date").unwrap(), i.i("amount_minor").unwrap())).collect();
    assert_eq!(due, vec![("2026-01-31".into(), 33333), ("2026-02-28".into(), 33333), ("2026-03-31".into(), 33334)]);
    let p = t.ok("debts.pay", json!({"debt_id":d,"account_id":a,"date":"2026-01-31","principal":"400","interest":"10"})).i("id").unwrap();
    let v = t.ok("debts", json!({}));
    assert_eq!((v[0]["outstanding_minor"].clone(), v[0]["interest_minor"].clone()), (json!(60000), json!(1000)));
    assert_eq!((v[0]["installments"][0]["status"].clone(), v[0]["installments"][1]["paid_minor"].clone()), (json!("paid"), json!(6667)));
    assert_eq!(t.err("debts.pay", json!({"debt_id":d,"account_id":a,"date":"2026-02-01","principal":"600.01"})), "OVERPAYMENT");
    let g = t.new("savings_goals", json!({"name":"Car","currency":"USD","target":"500"}));
    t.ok("savings.move", json!({"goal_id":g,"account_id":a,"amount":"200","direction":"deposit","date":"2026-02-01"}));
    assert_eq!(t.err("savings.move", json!({"goal_id":g,"account_id":a,"amount":"200.01","direction":"withdraw","date":"2026-02-02"})), "INSUFFICIENT_SAVINGS");
    t.ok("savings.move", json!({"goal_id":g,"account_id":a,"amount":"50","direction":"withdraw","date":"2026-02-02"}));
    let s = t.new("assets", json!({"name":"Laptop","type":"electronics","currency":"USD","value":"300","date":"2026-02-03","account_id":a}));
    t.ok("assets.revalue", json!({"asset_id":s,"value":"250","date":"2026-02-10"}));
    let r = t.report("2026-01-01", "2026-02-28");
    assert_eq!((r["income"].clone(), r["expense"].clone()), (json!(0), json!(1000)), "only loan interest is an expense");
    assert_eq!((r["repaid"].clone(), r["saved"].clone(), r["revaluation"].clone()), (json!(40000), json!(15000), json!(-5000)));
    assert_eq!(r["position"]["net_worth"], 100000 - 1000 - 5000);
    assert_eq!((r["position"]["savings"].clone(), r["position"]["debts"].clone(), r["position"]["assets"].clone()), (json!(15000), json!(60000), json!(25000)));
    t.ok("assets.sell", json!({"asset_id":s,"value":"280","account_id":a,"date":"2026-02-11"}));
    assert_eq!(t.report("2026-01-01", "2026-02-28")["position"]["net_worth"], 100000 - 1000 - 2000);
    // undo a payment, then delete and restore the whole debt
    t.ok("delete", json!({"entity":"transactions","id":p}));
    assert_eq!(t.ok("debts", json!({}))[0]["outstanding_minor"], 100000);
    let b = t.bal(a);
    t.ok("delete", json!({"entity":"debts","id":d}));
    assert_eq!(t.bal(a), b - 100000);
    t.ok("restore", json!({"entity":"debts","id":d}));
    assert_eq!(t.bal(a), b);
    assert_eq!(t.ok("debts", json!({}))[0]["outstanding_minor"], 100000, "the separately voided payment stays voided");
    // money lent is an asset, interest received is income
    let l = t.new("debts", json!({"direction":"lent","counterparty":"Ahmad","currency":"USD","principal":"100","date":"2026-02-12","account_id":a}));
    t.ok("debts.pay", json!({"debt_id":l,"account_id":a,"date":"2026-02-20","principal":"100","interest":"5"}));
    let r = t.report("2026-02-01", "2026-02-28");
    assert_eq!((r["income"].clone(), r["position"]["lent"].clone()), (json!(500), json!(0)));
    t.books();
}

#[test]
fn budgets_and_recurring() {
    let t = setup("USD");
    let a = t.acc("Bank", "USD", "1000");
    let food = t.cat("Food & groceries");
    let day = today();
    t.new("budgets", json!({"category_id":food,"period":"monthly","currency":"USD","amount":"100"}));
    assert_eq!(t.err("save", json!({"entity":"budgets","category_id":food,"period":"monthly","currency":"USD","amount":"50"})), "INVALID_DATA");
    let m = json!({"from":add_days(&day,-40).unwrap(),"to":day});
    let r = t.new("recurring_items", json!({"kind":"expense","name":"Bread","currency":"USD","amount":"30","account_id":a,"category_id":food,"freq":"weekly","interval":1,"start_date":add_days(&day,-28).unwrap(),"auto_post":true}));
    let k = t.ok("tick", json!({"month":m,"year":m}));
    assert_eq!(k["posted"], 5);
    assert_eq!(t.ok("tick", json!({"month":m,"year":m}))["posted"], 0, "never posted twice");
    let b = t.ok("budgets", json!({"month":m,"year":m}));
    assert_eq!((b[0]["spent_minor"].clone(), b[0]["pct"].clone()), (json!(15000), json!(150)));
    assert!(t.ok("notifications", json!({})).as_array().unwrap().iter().any(|n| n["kind"] == "budget_exceeded"));
    assert_eq!(t.ok("list", json!({"entity":"recurring_items"}))[0]["next_due"], json!(add_days(&day, 7).unwrap()));
    t.ok("recurring.skip", json!({"id":r}));
    assert_eq!(t.ok("list", json!({"entity":"recurring_items"}))[0]["next_due"], json!(add_days(&day, 14).unwrap()));
    // month-end anchoring
    assert_eq!(next_after("2026-01-31", "monthly", 1, "2026-02-28").unwrap(), "2026-03-31");
    assert_eq!(next_after("2024-02-29", "yearly", 1, "2027-03-01").unwrap(), "2028-02-29");
    t.books();
}

#[test]
fn spending_recorded_before_the_balance() {
    let t = setup("SAR");
    let (a, day) = (t.acc("Cash", "SAR", "12"), today());
    t.new("debts", json!({"direction":"owe","counterparty":"K","currency":"SAR","principal":"500","date":day}));
    t.new("transactions", json!({"kind":"expense","date":day,"account_id":a,"category_id":t.cat("Housing"),"amount":"708"}));
    let p = json!({"from":add_days(&day,-20).unwrap(),"to":day});
    let q = || t.ok("parts", json!({"month":p,"year":p}));
    let r = q();
    assert_eq!((r["expense_month"].clone(), r["owed"].clone(), r["own"].clone(), r["has_income"].clone()), (json!(70800), json!(50000), json!(0), json!(false)));
    assert_eq!(r["unset"][0]["name"], "Cash");
    let d = t.ok("dashboard", json!({"months":[p],"month":p,"year":p}));
    assert_eq!((d["trend"][0]["own"].clone(), d["trend"][0]["debts"].clone()), (json!(0), json!(50000)));
    t.ok("accounts.balance", json!({"account_id":a,"balance":"2000"}));
    let r = q();
    assert_eq!((t.bal(a), r["own"].clone(), r["income_month"].clone(), r["expense_month"].clone(), r["owed"].clone()), (200000, json!(200000), json!(0), json!(70800), json!(50000)));
    assert_eq!(r["unset"], json!([]));
    t.ok("accounts.balance", json!({"account_id":a,"balance":"2000"}));
    t.ok("accounts.balance", json!({"account_id":a,"balance":"-5.50"})); // a confirmed overdraft is shown as it is
    let r = q();
    assert_eq!((t.bal(a), r["own"].clone(), r["unset"].clone()), (-550, json!(-550), json!([])));
    t.books();
}

#[test]
fn total_of_all_debts() {
    let t = setup("SAR");
    let (a, day) = (t.acc("Bank", "SAR", "1000"), today());
    t.ok("rates.save", json!({"currency":"USD","date":day,"rate":"3.75"}));
    let d = t.new("debts", json!({"direction":"owe","counterparty":"A","currency":"SAR","principal":"600","date":"2026-01-01","installments":3,"first_due":add_days(&day,-1).unwrap()}));
    t.new("debts", json!({"direction":"owe","counterparty":"B","currency":"USD","principal":"100","date":"2026-01-01","due_date":add_days(&day,-1).unwrap()}));
    t.new("debts", json!({"direction":"lent","counterparty":"C","currency":"SAR","principal":"50","date":"2026-01-01"}));
    t.ok("debts.pay", json!({"debt_id":d,"account_id":a,"date":day,"principal":"150"}));
    let r = t.ok("debts.total", json!({"direction":"owe"}));
    assert_eq!((r["total"].clone(), r["paid"].clone(), r["left"].clone(), r["overdue"].clone(), r["open"].clone()), (json!(97500), json!(15000), json!(82500), json!(42500), json!(2)));
    assert_eq!(r["also"], json!([{"currency":"AFN","missing":"AFN"}, {"currency":"USD","total":26000,"paid":4000,"left":22000,"overdue":1333+10000,"open":2,"soon":5333,"soon_n":1}]));
    // the second instalment falls inside the next 30 days; what is late is not counted again
    assert_eq!((r["soon"].clone(), r["soon_n"].clone(), r["each"].as_array().unwrap().len()), (json!(20000), json!(1), 2));
    // the same figure in every chosen currency, whichever one is the main one
    let p = json!({"month":{"from":"2026-01-01","to":day},"year":{"from":"2026-01-01","to":day}});
    t.new("transactions", json!({"kind":"expense","date":day,"account_id":a,"category_id":t.cat("Housing"),"amount":"696"}));
    t.ok("rates.save", json!({"currency":"AFN","date":day,"rate":"17","inverse":true}));
    t.ok("settings.set", json!({"reporting_currency":"USD"}));
    let r = t.ok("parts", p);
    assert_eq!((r["expense_month"].clone(), r["also"][0]["currency"].clone(), r["also"][0]["expense_month"].clone()), (json!(18560), json!("AFN"), json!(1183200)));
    assert_eq!((r["also"][1]["currency"].clone(), r["also"][1]["expense_month"].clone(), r["also"][1]["owed"].clone()), (json!("SAR"), json!(69600), json!(82500)));
    assert_eq!(t.err("settings.set", json!({"show_currencies":"SAR,ZZZ"})), "UNKNOWN_CURRENCY");
    t.ok("settings.set", json!({"reporting_currency":"SAR","show_currencies":"SAR"}));
    assert_eq!(t.ok("debts.total", json!({"direction":"lent"}))["left"], 5000);
}

#[test]
fn totals_follow_the_list() {
    let t = setup("SAR");
    let (a, b) = (t.acc("Bank", "SAR", "1000"), t.acc("Dollars", "USD", "0"));
    let sums = |x: Value| { let r = t.ok("tx.totals", x); (r.i("income").unwrap(), r.i("expense").unwrap()) };
    t.ok("settings.set", json!({"show_currencies":"SAR"}));
    t.ok("rates.save", json!({"currency":"USD","date":"2026-01-01","rate":"3.75"}));
    assert_eq!(sums(json!({})), (0, 0));
    let (food, home) = (t.cat("Food & groceries"), t.cat("Housing"));
    t.new("transactions", json!({"kind":"income","date":"2026-02-01","account_id":a,"category_id":t.cat("Salary"),"amount":"5000"}));
    t.new("transactions", json!({"kind":"expense","date":"2026-02-02","account_id":a,"category_id":food,"amount":"32","description":"کیک"}));
    let gone = t.new("transactions", json!({"kind":"expense","date":"2026-02-03","account_id":a,"category_id":home,"amount":"700"}));
    t.new("transactions", json!({"kind":"transfer","date":"2026-02-03","account_id":a,"to_account_id":a + 1,"amount":"100","to_amount":"26.67","fee":"2"}));
    t.new("transactions", json!({"kind":"expense","date":"2026-03-01","account_id":b,"category_id":food,"amount":"10","rate":"3.75"}));
    let page = json!({"kinds":["income","expense","debt_payment"]});
    assert_eq!(sums(page.clone()), (500000, 3200 + 70000 + 3750), "a transfer is neither income nor expense");
    assert_eq!(sums(json!({"kinds":["expense"]})), (0, 76950));
    assert_eq!(sums(json!({"kinds":["income"]})), (500000, 0));
    assert_eq!(sums(json!({"category_id":food})), (0, 6950));
    assert_eq!(sums(json!({"account_id":b,"kinds":["expense"]})), (0, 3750));
    assert_eq!(sums(json!({"from":"2026-02-02","to":"2026-02-28","kinds":["income","expense"]})), (0, 73200));
    assert_eq!(sums(json!({"q":"کیک"})), (0, 3200));
    // the list's length limit does not shorten the total; deleted records are left out
    assert_eq!(sums(json!({"limit":1,"kinds":["expense"]})), (0, 76950));
    t.ok("delete", json!({"entity":"transactions","id":gone}));
    assert_eq!(sums(page.clone()), (500000, 6950));
    t.ok("settings.set", json!({"show_currencies":"AFN,SAR,USD"}));
    let r = t.ok("tx.totals", page);
    assert_eq!(r["also"][0], json!({"currency":"AFN","missing":"AFN"}));
}

#[test]
fn report_compares_and_explains() {
    let t = setup("SAR");
    let a = t.acc("Bank", "SAR", "1000");
    let later = t.new("accounts", json!({"name":"Pocket","type":"cash","currency":"SAR"}));
    let (food, home) = (t.cat("Food & groceries"), t.cat("Housing"));
    let spend = |d: &str, acc: i64, cat: i64, v: &str| t.new("transactions", json!({"kind":"expense","date":d,"account_id":acc,"category_id":cat,"amount":v,"description":v}));
    spend("2026-01-10", a, food, "50");
    spend("2026-02-02", a, food, "80");
    spend("2026-02-05", a, home, "300");
    spend("2026-02-05", later, food, "20");
    t.new("transactions", json!({"kind":"income","date":"2026-02-01","account_id":a,"category_id":t.cat("Salary"),"amount":"900"}));
    let d = t.new("debts", json!({"direction":"owe","counterparty":"K","currency":"SAR","principal":"500","date":"2026-01-05"}));
    t.ok("debts.pay", json!({"debt_id":d,"account_id":a,"date":"2026-02-06","principal":"100"}));
    t.ok("settings.set", json!({"show_currencies":"SAR,USD"}));
    let r = t.ok("report", json!({"from":"2026-02-01","to":"2026-02-28","months":[{"key":"2026-02-01","from":"2026-02-01","to":"2026-02-28"}],"month":{"from":"2026-02-01","to":"2026-02-28"},"year":{"from":"2026-01-01","to":"2026-12-31"},
        "prev":{"from":"2026-01-01","to":"2026-01-31"},"days":{"from":"2026-02-01","to":"2026-02-07"}}));
    assert_eq!((r["income"].clone(), r["expense"].clone(), r["repaid"].clone(), r["saved"].clone()), (json!(90000), json!(40000), json!(10000), json!(0)));
    assert_eq!((r["prev"]["income"].clone(), r["prev"]["expense"].clone(), r["prev"]["categories"][0]["amount"].clone()), (json!(0), json!(5000), json!(5000)));
    assert_eq!(r["also"], json!([{"currency":"USD","missing":"USD"}]));
    let days = r["days"].as_array().unwrap();
    assert_eq!((days.len(), days[4]["expense"].clone(), days[2]["expense"].clone(), days[0]["income"].clone()), (7, json!(32000), json!(0), json!(90000)));
    assert_eq!(days.iter().map(|x| x.i("expense").unwrap()).sum::<i64>(), 40000);
    assert_eq!((r["largest"].as_array().unwrap().len(), r["largest"][0]["amount"].clone(), r["largest"][0]["category"].clone()), (3, json!(30000), json!("Housing")));
    // the account without a balance is named, and its spending does not turn into negative money
    assert_eq!(r["unset"][0]["id"], later);
    let money = t.bal(a);
    assert_eq!((r["position"]["accounts"].clone(), r["position"]["net_worth"].clone(), r["trend"][0]["net_worth"].clone()), (json!(money), json!(money - 40000), json!(money - 40000)));
}

#[test]
fn later_income_does_not_hide_a_missing_balance() {
    let t = setup("SAR");
    let parts = || t.ok("parts", json!({"month":{"from":"2026-01-01","to":"2026-01-31"},"year":{"from":"2026-01-01","to":"2026-12-31"}}));
    let post = |k: &str, acc: i64, d: &str, cat: &str, v: &str| t.new("transactions", json!({"kind":k,"date":d,"account_id":acc,"category_id":t.cat(cat),"amount":v}));
    let new = |n: &str| t.new("accounts", json!({"name":n,"type":"bank","currency":"SAR"}));
    let a = new("Bank");
    post("expense", a, "2026-01-02", "Housing", "719");
    post("income", a, "2026-01-05", "Salary", "2000");
    let r = parts();
    assert_eq!((r["unset"][0]["id"].clone(), r["unset"][0]["later"].clone(), r["money"].clone()), (json!(a), json!(true), json!(0)));
    // none of the income was spent
    t.ok("accounts.balance", json!({"account_id":a,"balance":"2000"}));
    let r = parts();
    assert_eq!((r["unset"].clone(), r["money"].clone(), r["income_month"].clone(), r["expense_month"].clone()), (json!([]), json!(200000), json!(200000), json!(71900)));
    // agreeing with the figure shown settles it as well
    let b = new("Wallet");
    post("expense", b, "2026-01-02", "Housing", "50");
    post("income", b, "2026-01-03", "Salary", "80");
    assert_eq!(parts()["unset"][0]["id"], json!(b));
    t.ok("accounts.balance", json!({"account_id":b,"balance":"30"}));
    assert_eq!((parts()["unset"].clone(), parts()["money"].clone()), (json!([]), json!(203000)));
    // money first, or both on one day, or a starting balance: nothing to ask
    let d = new("Cash");
    post("expense", d, "2026-01-04", "Housing", "10");
    post("income", d, "2026-01-04", "Salary", "10");
    let e = t.acc("Opened", "SAR", "5");
    post("expense", e, "2026-01-01", "Housing", "9");
    post("income", e, "2026-01-02", "Salary", "10");
    assert_eq!(parts()["unset"], json!([]));
}

#[test]
fn planner() {
    let t = setup("USD");
    let day = today();
    let id = t.new("tasks", json!({"title":"Daily","freq":"daily","due_date":day,"priority":3}));
    t.ok("tasks.toggle", json!({"id":id}));
    let l = t.ok("list", json!({"entity":"tasks"}));
    assert_eq!(l.as_array().unwrap().len(), 2);
    assert_eq!(l[0]["due_date"], json!(add_days(&day, 1).unwrap()));
    t.ok("tasks.toggle", json!({"id":id}));
    t.ok("tasks.toggle", json!({"id":id}));
    assert_eq!(t.ok("list", json!({"entity":"tasks"})).as_array().unwrap().len(), 2);
    t.new("calendar_events", json!({"title":"Birthday","type":"important","date":"2020-03-05","freq":"yearly"}));
    assert_eq!(t.ok("calendar", json!({"from":"2026-01-01","to":"2027-12-31"})).as_array().unwrap().iter().filter(|x| x["title"] == "Birthday").count(), 2);
    let h = t.new("habits", json!({"name":"Walk","target_per_week":5}));
    for n in [1, 2, 3, 5] { t.ok("habits.toggle", json!({"id":h,"date":add_days(&day,-n).unwrap()})); }
    let v = t.ok("habits", json!({}));
    assert_eq!((v[0]["streak"].clone(), v[0]["week"].clone()), (json!(3), json!(4)));
    assert_eq!(t.err("habits.toggle", json!({"id":h,"date":add_days(&day,1).unwrap()})), "FUTURE_DATE");
    let g = t.new("goals", json!({"title":"Learn","target_date":add_days(&day,3).unwrap()}));
    for x in ["a", "b"] { t.ok("goals.milestone", json!({"op":"add","goal_id":g,"title":x})); }
    let mid = t.ok("goals", json!({}))[0]["milestones"][0]["id"].clone();
    t.ok("goals.milestone", json!({"op":"toggle","id":mid}));
    assert_eq!(t.ok("goals", json!({}))[0]["progress"], 50);
    t.new("documents", json!({"title":"Passport","type":"identification","expiry_date":add_days(&day,20).unwrap()}));
    let k = t.ok("tick", json!({"month":{"from":day,"to":day},"year":{"from":day,"to":day}}));
    let kinds: Vec<_> = k["new"].as_array().unwrap().iter().map(|n| n["kind"].as_str().unwrap()).collect();
    assert!(kinds.contains(&"document_expiring") && kinds.contains(&"goal_due"), "{kinds:?}");
    assert_eq!(t.ok("tick", json!({"month":{"from":day,"to":day},"year":{"from":day,"to":day}}))["new"], json!([]));
}

#[test]
fn password_lock_and_recovery() {
    let t = setup("USD");
    t.acc("Bank", "USD", "12.34");
    t.ok("lock", json!({}));
    assert_eq!(t.err("accounts", json!({})), "LOCKED");
    assert_eq!(t.err("unlock", json!({"password":"wrong"})), "WRONG_PASSWORD");
    t.ok("unlock", json!({"password":"secret1"}));
    assert_eq!(t.err("password.change", json!({"current":"nope","password":"another1"})), "WRONG_PASSWORD");
    t.ok("password.change", json!({"current":"secret1","password":"another1"}));
    t.ok("lock", json!({}));
    for _ in 0..5 { t.err("unlock", json!({"password":"secret1"})); }
    assert_eq!(t.err("unlock", json!({"password":"another1"})), "WAIT", "guessing is slowed down");
    // clear the wait as time would, then lose the credential-store entry
    let p = t.dir.path().join("vault.json");
    let mut v: Value = serde_json::from_slice(&fs::read(&p).unwrap()).unwrap();
    v["wait_until"] = json!(0);
    fs::write(&p, v.to_string()).unwrap();
    t.store.delete("device-secret").unwrap();
    assert_eq!(t.err("unlock", json!({"password":"another1"})), "DEVICE_SECRET_MISSING");
    assert_eq!(t.err("recover", json!({"code":"AAAA","password":"newpass1"})), "WRONG_RECOVERY_CODE");
    let mut v: Value = serde_json::from_slice(&fs::read(&p).unwrap()).unwrap();
    v["wait_until"] = json!(0);
    fs::write(&p, v.to_string()).unwrap();
    t.ok("recover", json!({"code":t.code.to_lowercase(),"password":"newpass1"}));
    assert_eq!(t.ok("accounts", json!({}))[0]["balance_minor"], 1234);
}

#[test]
fn nothing_readable_on_disk() {
    let t = setup("USD");
    t.new("notes", json!({"title":"TOPSECRETWORD","body":"x","body_text":"x"}));
    let d = t.new("documents", json!({"title":"Passport"}));
    let f = t.ok("attach.add", json!({"owner_type":"document","owner_id":d,"filename":"a/b.txt","mime":"text/plain","data":plos_core::crypto::b64(b"TOPSECRETWORD file")})).i("id").unwrap();
    let g = t.ok("attach.get", json!({"id":f}));
    assert_eq!((g["filename"].clone(), plos_core::crypto::unb64(g["data"].as_str().unwrap()).unwrap()), (json!("a_b.txt"), b"TOPSECRETWORD file".to_vec()));
    t.ok("backup.create", json!({}));
    fn walk(p: &Path, n: &mut i32) {
        for x in fs::read_dir(p).unwrap() {
            let x = x.unwrap().path();
            if x.is_dir() { walk(&x, n) } else {
                *n += 1;
                let b = fs::read(&x).unwrap();
                assert!(!b.windows(13).any(|w| w == b"TOPSECRETWORD"), "{x:?}");
                assert!(!b.starts_with(b"SQLite format 3"));
            }
        }
    }
    let mut n = 0;
    walk(t.dir.path(), &mut n);
    assert!(n >= 4);
}

#[test]
fn backup_restore_damage_and_new_computer() {
    let t = setup("USD");
    let a = t.acc("Bank", "USD", "500");
    let d = t.new("documents", json!({"title":"Deed"}));
    let big: Vec<u8> = (0..300_000u32).map(|i| (i % 251) as u8).collect();
    t.ok("attach.add", json!({"owner_type":"document","owner_id":d,"filename":"deed.pdf","data":plos_core::crypto::b64(&big)}));
    let p = t.ok("backup.create", json!({})).s("path").unwrap();
    assert_eq!(t.ok("backup.verify", json!({"path":p}))["files"], 1);
    t.new("transactions", json!({"kind":"expense","date":"2026-02-02","account_id":a,"category_id":t.cat("Housing"),"amount":"100"}));
    t.ok("delete", json!({"entity":"documents","id":d}));
    t.ok("trash.purge", json!({}));
    assert_eq!(t.bal(a), 40000);
    assert_eq!(t.err("backup.restore", json!({"path":p})), "CONFIRM");
    // every kind of damage is refused and leaves current data alone
    let good = fs::read(&p).unwrap();
    let bad = t.dir.path().join("bad.plosbackup");
    for (i, m) in [(good.len() / 2, 0), (good.len() - 1, 0), (200, 0), (0, 1), (0, 2)] {
        let mut b = good.clone();
        match m { 1 => b.truncate(good.len() - 5000), 2 => b.extend(b"extra"), _ => b[i] ^= 1 }
        fs::write(&bad, b).unwrap();
        let c = t.err("backup.restore", json!({"path":bad.to_str().unwrap(),"confirm":true}));
        assert!(["BACKUP_DAMAGED", "NOT_A_BACKUP", "OTHER_VAULT"].contains(&c.as_str()), "{c}");
    }
    assert_eq!(t.bal(a), 40000);
    t.ok("backup.restore", json!({"path":p,"confirm":true}));
    assert_eq!(t.bal(a), 50000);
    let f = t.ok("attach.list", json!({"owner_type":"document","owner_id":d}))[0]["id"].clone();
    assert_eq!(plos_core::crypto::unb64(t.ok("attach.get", json!({"id":f}))["data"].as_str().unwrap()).unwrap(), big);
    let kinds: Vec<_> = t.ok("backup.list", json!({}))["items"].as_array().unwrap().iter().map(|x| x["kind"].clone()).collect();
    assert!(kinds.contains(&json!("pre-restore")), "current data is saved before a restore");
    assert!(!fs::read_dir(t.dir.path()).unwrap().any(|x| x.unwrap().file_name().to_string_lossy().starts_with("tmp-")));
    // another computer: other credential store, only the file and the recovery code
    let (d2, s2) = (tempfile::tempdir().unwrap(), Mem::default());
    let n = app(d2.path(), &s2);
    let arg = |code: &str| json!({"path":p,"code":code,"password":"brandnew"});
    assert_eq!(n.call("restore_new", &arg("ABCD")).unwrap_err().code, "WRONG_RECOVERY_CODE");
    n.call("restore_new", &arg(&t.code)).unwrap();
    assert_eq!(n.call("accounts", &json!({})).unwrap()[0]["balance_minor"], 50000);
    n.call("lock", &json!({})).unwrap();
    n.call("unlock", &json!({"password":"brandnew"})).unwrap();
    // a stranger's backup is refused
    let o = setup("USD");
    assert_eq!(o.err("backup.restore", json!({"path":p,"confirm":true})), "OTHER_VAULT");
    // erase
    assert_eq!(n.call("erase", &json!({"password":"x"})).unwrap_err().code, "WRONG_PASSWORD");
    n.call("erase", &json!({"password":"brandnew","backups":true})).unwrap();
    assert_eq!(n.call("status", &json!({})).unwrap()["initialized"], false);
    assert!(!d2.path().join("life.db").exists());
}

#[test]
fn update_makes_a_backup_first() {
    let t = setup("USD");
    // pretend the data was last opened by another version
    let c = || t.ok("backup.list", json!({}))["items"].as_array().unwrap().iter().filter(|x| x["kind"] == "pre-update").count();
    assert_eq!(c(), 0);
    let v: Value = serde_json::from_slice(&fs::read(t.dir.path().join("vault.json")).unwrap()).unwrap();
    let vault: plos_core::crypto::Vault = serde_json::from_value(v).unwrap();
    let m = vault.open_recovery(&t.code).unwrap();
    t.ok("lock", json!({}));
    let db = plos_core::db::open(&t.dir.path().join("life.db"), &plos_core::crypto::subkey(&m, "database")).unwrap();
    db.execute("UPDATE app_settings SET value='0.0.1' WHERE key='app_version'", []).unwrap();
    drop(db);
    t.ok("unlock", json!({"password":"secret1"}));
    assert_eq!(c(), 1);
}

#[test]
fn database_itself_rejects_bad_postings() {
    let t = setup("USD");
    let a = t.acc("Bank", "USD", "5");
    let vault: plos_core::crypto::Vault = serde_json::from_slice(&fs::read(t.dir.path().join("vault.json")).unwrap()).unwrap();
    let m = vault.open_recovery(&t.code).unwrap();
    t.ok("lock", json!({}));
    let c = plos_core::db::open(&t.dir.path().join("life.db"), &plos_core::crypto::subkey(&m, "database")).unwrap();
    let f = |s: &str| c.execute(s, []).unwrap_err().to_string();
    assert!(f("UPDATE transaction_entries SET amount_minor=1").contains("LEDGER_LOCKED"));
    assert!(f("DELETE FROM transaction_entries").contains("LEDGER_LOCKED"));
    assert!(f("UPDATE transactions SET amount_minor=1").contains("LEDGER_LOCKED"));
    assert!(f("DELETE FROM audit_logs").contains("AUDIT_LOCKED"));
    c.execute("INSERT INTO transactions(kind,date,amount_minor,currency,created_at) VALUES('income','2026-01-01',5,'USD','')", []).unwrap();
    let id = c.last_insert_rowid();
    c.execute(&format!("INSERT INTO transaction_entries(transaction_id,ledger_id,currency,amount_minor,base_minor,rate_e12) VALUES({id},1,'USD',5,5,1)"), []).unwrap();
    assert!(f(&format!("UPDATE transactions SET posted=1 WHERE id={id}")).contains("LEDGER_UNBALANCED"));
    let _ = a;
}

/// Minimal WebDAV server that can be told to fail.
fn dav(files: Arc<Mutex<HashMap<String, Vec<u8>>>>, fail: Arc<Mutex<bool>>) -> String {
    let s = tiny_http::Server::http("127.0.0.1:0").unwrap();
    let url = format!("http://{}/dav", s.server_addr());
    std::thread::spawn(move || for mut q in s.incoming_requests() {
        let mut b = vec![];
        q.as_reader().read_to_end(&mut b).unwrap();
        let name = q.url().rsplit('/').next().unwrap().to_string();
        let auth = q.headers().iter().any(|h| h.field.equiv("Authorization") && h.value.as_str() == "Basic dTpw");
        let (code, body) = if *fail.lock().unwrap() { (503, vec![]) } else if !auth { (401, vec![]) } else {
            match q.method().as_str() {
                "PUT" => { files.lock().unwrap().insert(name, b); (201, vec![]) }
                "GET" => files.lock().unwrap().get(&name).map_or((404, vec![]), |f| (200, f.clone())),
                "PROPFIND" => (207, files.lock().unwrap().keys().map(|k| format!("<d:href>/dav/{k}</d:href>")).collect::<String>().into_bytes()),
                _ => (405, vec![]),
            }
        };
        let _ = q.respond(tiny_http::Response::from_data(body).with_status_code(code));
    });
    url
}

#[test]
fn cloud_backup_retries_after_failure() {
    let t = setup("USD");
    let (files, fail) = (Arc::new(Mutex::new(HashMap::new())), Arc::new(Mutex::new(true)));
    let url = dav(files.clone(), fail.clone());
    assert_eq!(t.err("cloud.sync", json!({})), "CLOUD_OFF", "nothing is sent until enabled");
    assert_eq!(t.err("settings.set", json!({"cloud_url":"http://example.com"})), "CLOUD_HTTPS");
    assert_eq!(t.err("settings.set", json!({"cloud_url":"http://localhost.evil.com"})), "CLOUD_HTTPS");
    t.ok("settings.set", json!({"cloud_url":url,"cloud_user":"u","cloud_pass":"p","cloud_enabled":"1"}));
    assert_eq!(t.ok("settings", json!({}))["cloud_pass"], "set");
    t.ok("backup.create", json!({}));
    let st = || t.ok("backup.list", json!({}))["items"][0]["cloud_status"].clone();
    assert_eq!(st(), "pending");
    assert_eq!(t.ok("cloud.sync", json!({}))["uploaded"], 0);
    assert_eq!(st(), "failed");
    *fail.lock().unwrap() = false;
    assert_eq!(t.ok("cloud.sync", json!({}))["uploaded"], 0, "waits before retrying");
    assert_eq!(t.ok("cloud.sync", json!({"force":true}))["uploaded"], 1);
    assert_eq!(st(), "uploaded");
    let l = t.ok("cloud.list", json!({}));
    for x in fs::read_dir(t.dir.path().join("backups")).unwrap() { fs::remove_file(x.unwrap().path()).unwrap(); }
    let p = t.ok("cloud.download", json!({"name":l[0]}))["path"].clone();
    t.ok("backup.restore", json!({"path":p,"confirm":true}));
    assert_eq!(t.err("cloud.download", json!({"name":"../../x.plosbackup"})), "INVALID_DATA");
}

#[test]
fn online_rates_are_opt_in() {
    let t = setup("SAR");
    assert_eq!(t.err("rates.update", json!({})), "RATES_OFF");
    let s = tiny_http::Server::http("127.0.0.1:0").unwrap();
    let url = format!("http://{}", s.server_addr());
    let h = std::thread::spawn(move || {
        let q = s.recv().unwrap();
        let u = q.url().to_string();
        q.respond(tiny_http::Response::from_string(r#"{"result":"success","base_code":"SAR","rates":{"SAR":1,"USD":0.2666667,"AFN":17.5,"IRR":0.00001,"ZZZ":3}}"#)).unwrap();
        u
    });
    t.ok("settings.set", json!({"online_rates":"1"}));
    t.ok("lock", json!({}));
    let vault: plos_core::crypto::Vault = serde_json::from_slice(&fs::read(t.dir.path().join("vault.json")).unwrap()).unwrap();
    let c = plos_core::db::open(&t.dir.path().join("life.db"), &plos_core::crypto::subkey(&vault.open_recovery(&t.code).unwrap(), "database")).unwrap();
    plos_core::db::set_setting(&c, "rates_url", &url).unwrap();
    drop(c);
    t.ok("unlock", json!({"password":"secret1"}));
    assert_eq!(t.ok("rates.update", json!({}))["updated"], 3);
    assert_eq!(h.join().unwrap(), "/SAR", "only the currency code is sent");
    assert_eq!(t.ok("convert", json!({"from":"SAR","to":"AFN","amount":"100"}))["amount_minor"], 175000);
    assert_eq!(t.err("rates.update", json!({})), "RATES_OFFLINE");
}

#[test]
fn excel_export() {
    let t = setup("USD");
    let a = t.acc("بانک", "USD", "1000");
    t.new("transactions", json!({"kind":"income","date":"2026-02-01","account_id":a,"category_id":t.cat("Salary"),"amount":"50"}));
    let b = t.ok("report.xlsx", json!({"from":"2026-01-01","to":"2026-12-31","months":[],"month":{"from":"2026-01-01","to":"2026-01-31"},"year":{"from":"2026-01-01","to":"2026-12-31"},"rtl":true,"labels":{"Summary":"لنډیز","Salary":"معاش"}}));
    let x = plos_core::crypto::unb64(b["data"].as_str().unwrap()).unwrap();
    assert!(x.starts_with(b"PK") && x.len() > 5000);
    let x2 = t.ok("table.xlsx", json!({"title":"د قرضونو [لېست]","rtl":true,"heads":["نوم","اندازه"],"rows":[["=1+1",12.5],["کریم",-3]]}));
    assert!(plos_core::crypto::unb64(x2["data"].as_str().unwrap()).unwrap().starts_with(b"PK"));
    if let Ok(p) = std::env::var("XLSX_OUT") { fs::write(p, x).unwrap(); }
}
