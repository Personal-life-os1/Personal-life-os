//! Read-only calculations. Nothing here is stored; every figure is derived from the ledger on request.
//! Period boundaries come from the interface, so "this month" follows the user's own calendar.
use crate::{db::setting, finance::*, life, money, util::*};
use rusqlite::Connection;
use rust_xlsxwriter::{Color, Format, FormatAlign, Workbook, Worksheet, XlsxError};
use serde_json::{json, Value};
use std::collections::BTreeMap;

pub fn reporting(c: &Connection) -> String {
    setting(c, "reporting_currency").unwrap_or_else(|| book(c))
}

/// Income and expense by category for a period, each entry valued at its own transaction date.
fn flows(c: &Connection, from: &str, to: &str, rep: &str) -> R<BTreeMap<(String, i64), i64>> {
    let bk = book(c);
    let mut m = BTreeMap::new();
    for r in rows(c, "SELECT class, owner_id, currency, date, SUM(amount_minor) AS a, SUM(base_minor) AS b FROM v_entries WHERE owner_type='category' AND date BETWEEN ?1 AND ?2 GROUP BY class, owner_id, currency, date", &[&from, &to])? {
        let v = if r.s("currency")? == rep { r.i("a")? } else { exchange(c, r.i("b")?, &bk, rep, &r.s("date")?)? };
        let class = r.s("class")?;
        let sign = if class == "income" { -1 } else { 1 };
        *m.entry((class, r.i("owner_id")?)).or_insert(0) += sign * v;
    }
    Ok(m)
}
fn total(m: &BTreeMap<(String, i64), i64>, class: &str) -> i64 {
    m.iter().filter(|(k, _)| k.0 == class).map(|(_, v)| v).sum()
}

struct Position { accounts: i64, savings: i64, assets: i64, owed: i64, lent: i64 }
impl Position {
    fn net(&self) -> i64 { self.accounts + self.savings + self.assets + self.lent - self.owed }
    fn json(&self, savings_accounts: i64) -> Value {
        json!({"accounts": self.accounts, "savings": self.savings + savings_accounts, "assets": self.assets, "debts": self.owed, "lent": self.lent,
               "total_assets": self.accounts + self.savings + self.assets + self.lent, "net_worth": self.net()})
    }
}
/// What was owned and owed at the end of a day, valued at that day's rates.
fn position(c: &Connection, date: &str, rep: &str) -> R<(Position, i64)> {
    let mut p = Position { accounts: 0, savings: 0, assets: 0, owed: 0, lent: 0 };
    for r in rows(c, "SELECT owner_type, class, currency, SUM(amount_minor) AS a FROM v_entries WHERE owner_type IN('account','savings','asset','debt') AND date<=?1 GROUP BY owner_type, class, currency", &[&date])? {
        let v = exchange(c, r.i("a")?, &r.s("currency")?, rep, date)?;
        match (r.s("owner_type")?.as_str(), r.s("class")?.as_str()) {
            ("account", _) => p.accounts += v,
            ("savings", _) => p.savings += v,
            ("asset", _) => p.assets += v,
            (_, "liability") => p.owed -= v,
            _ => p.lent += v,
        }
    }
    let mut sa = 0;
    for r in rows(c, "SELECT v.currency, SUM(v.amount_minor) AS a FROM v_entries v JOIN accounts a ON a.id=v.owner_id AND a.type='savings' WHERE v.owner_type='account' AND v.date<=?1 GROUP BY v.currency", &[&date])? {
        sa += exchange(c, r.i("a")?, &r.s("currency")?, rep, date)?;
    }
    Ok((p, sa))
}

fn range(a: &Value) -> R<(String, String)> {
    Ok((a.date("from")?, a.date("to")?))
}

/// Actual spending against each budget. `month` and `year` are the current periods.
pub fn budgets(c: &Connection, month: &Value, year: &Value) -> R<Vec<Value>> {
    let (m, y) = (range(month)?, range(year)?);
    let mut v = rows(c, "SELECT b.*, k.name AS category FROM budgets b JOIN categories k ON k.id=b.category_id WHERE b.deleted_at IS NULL ORDER BY b.period DESC, b.id", &[])?;
    for b in &mut v {
        let (f, t) = if b["period"] == "monthly" { &m } else { &y };
        let fl = flows(c, f, t, &b.s("currency")?)?;
        let spent = fl.get(&("expense".into(), b.i("category_id")?)).copied().unwrap_or(0);
        b["spent_minor"] = json!(spent);
        b["pct"] = json!(spent * 100 / b.i("amount_minor")?);
        b["from"] = json!(f);
        b["to"] = json!(t);
    }
    Ok(v)
}

fn trend(c: &Connection, periods: &[Value], rep: &str) -> R<Vec<Value>> {
    let t = today();
    let acc = accounts(c)?;
    let unset: Vec<&Value> = acc.as_array().unwrap().iter().filter(|x| x.b("unset")).collect();
    let mut out = vec![];
    for p in periods {
        let (f, to) = range(p)?;
        let fl = flows(c, &f, &to, rep)?;
        let (pos, sa) = position(c, &to.clone().min(t.clone()), rep)?;
        let (i, x) = (total(&fl, "income"), total(&fl, "expense"));
        let end = to.clone().min(t.clone());
        let mut own = pos.accounts + pos.savings + pos.assets;
        for u in &unset {
            let b = scalar(c, "SELECT SUM(amount_minor) FROM v_entries WHERE owner_type='account' AND owner_id=?1 AND date<=?2", &[&u.i("id")?, &end])?;
            own -= exchange(c, b, &u.s("currency")?, rep, &end)?;
        }
        out.push(json!({"own": own, "key": p["key"], "from": f, "to": to, "income": i, "expense": x, "net": i - x, "savings": pos.savings + sa, "debts": pos.owed, "net_worth": own + pos.lent - pos.owed}));
    }
    Ok(out)
}

/// Income, spending, debts and possessions side by side. They are never netted against each other here.
/// arguments: month, year
pub fn parts(c: &Connection, a: &Value) -> R<Value> {
    let mut v = parts_in(c, a, &reporting(c))?;
    v["also"] = json!(also(c, |cur| parts_in(c, a, cur))?);
    Ok(v)
}
/// The same figures in the other currencies the user wants to see. Each is worked out from the records
/// themselves, so an amount entered in a currency reappears in it exactly. A missing rate is reported, not guessed.
pub fn also(c: &Connection, f: impl Fn(&str) -> R<Value>) -> R<Vec<Value>> {
    let main = reporting(c);
    let list = setting(c, "show_currencies").unwrap_or_else(|| "AFN,SAR,USD".into());
    list.split(',').filter(|x| !x.is_empty() && *x != main).map(|cur| match f(cur) {
        Err(x) if x.code == "NO_RATE" => Ok(json!({"currency": cur, "missing": x.detail})),
        r => r,
    }).collect()
}
fn parts_in(c: &Connection, a: &Value, rep: &str) -> R<Value> {
    let sums = |p: &Value| -> R<(i64, i64)> { let (f, t) = range(p)?; let m = flows(c, &f, &t, rep)?; Ok((total(&m, "income"), total(&m, "expense"))) };
    let ((im, xm), (iy, xy)) = (sums(&a["month"])?, sums(&a["year"])?);
    let (p, sa) = position(c, &today(), rep)?;
    let acc = accounts(c)?;
    let unset: Vec<&Value> = acc.as_array().unwrap().iter().filter(|x| x.b("unset")).collect();
    // An account still waiting for its real balance says nothing about what is owned.
    let money = p.accounts - unset.iter().map(|x| exchange(c, x.i("balance_minor")?, &x.s("currency")?, rep, &today())).sum::<R<i64>>()?;
    let any = |sql: &str| scalar(c, sql, &[]).map(|n| n > 0);
    Ok(json!({
        "currency": rep, "income_month": im, "income_year": iy, "expense_month": xm, "expense_year": xy, "owed": p.owed, "lent": p.lent,
        "money": money, "goals": p.savings, "savings": p.savings + sa, "things": p.assets, "own": money + p.savings + p.assets,
        "unset": unset.iter().map(|x| json!({"id": x["id"], "name": x["name"], "currency": x["currency"], "later": x["balance_minor"].as_i64() >= Some(0)})).collect::<Vec<_>>(),
        "has_income": any("SELECT COUNT(*) FROM v_entries WHERE owner_type='category' AND class='income'")?,
        "has_expense": any("SELECT COUNT(*) FROM v_entries WHERE owner_type='category' AND class='expense'")?,
        "has_savings": any("SELECT COUNT(*) FROM v_entries v WHERE owner_type='savings' OR (owner_type='account' AND owner_id IN(SELECT id FROM accounts WHERE type='savings'))")?,
        "has_debt": any("SELECT COUNT(*) FROM v_entries WHERE owner_type='debt'")?,
    }))
}

/// arguments: months (12 periods, oldest first), month, year
pub fn dashboard(c: &Connection, a: &Value) -> R<Value> {
    let rep = reporting(c);
    let t = today();
    let (mf, mt) = range(&a["month"])?;
    let fl = flows(c, &mf, &mt, &rep)?;
    let (pos, sa) = position(c, &t, &rep)?;
    let (inc, exp) = (total(&fl, "income"), total(&fl, "expense"));
    let mut fin = pos.json(sa);
    fin["income"] = json!(inc);
    fin["expense"] = json!(exp);
    fin["net"] = json!(inc - exp);
    let in30 = add_days(&t, 30)?;
    let hb = life::habits(c)?;
    let goals: Vec<Value> = life::goals(c)?.as_array().unwrap().iter().filter(|g| g["achieved_at"].is_null()).cloned().collect();
    Ok(json!({
        "currency": rep, "finance": fin,
        "accounts": accounts(c)?.as_array().unwrap().iter().filter(|x| !x.b("archived")).collect::<Vec<_>>(),
        "trend": trend(c, a["months"].as_array().unwrap_or(&vec![]), &rep)?,
        "budgets": budgets(c, &a["month"], &a["year"])?,
        "tasks": rows(c, "SELECT * FROM tasks WHERE deleted_at IS NULL AND completed_at IS NULL AND due_date<=?1 ORDER BY due_date, priority DESC", &[&t])?,
        "tasks_done": scalar(c, "SELECT COUNT(*) FROM tasks WHERE deleted_at IS NULL AND substr(completed_at,1,10)=?1", &[&t])?,
        "appointments": life::calendar(c, &t, &add_days(&t, 14)?)?.into_iter().filter(|x| x["source"] == "calendar_events").take(6).collect::<Vec<_>>(),
        "goals": goals, "habits": hb,
        "payments": life::payments(c, &add_days(&t, -365)?, &in30)?,
        "documents": rows(c, "SELECT id,title,type,expiry_date FROM documents WHERE deleted_at IS NULL AND expiry_date<=?1 ORDER BY expiry_date LIMIT 6", &[&add_days(&t, 90)?])?,
        "reminders": rows(c, "SELECT * FROM notifications WHERE read_at IS NULL ORDER BY id DESC LIMIT 6", &[])?,
        "activity": rows(c, "SELECT * FROM audit_logs WHERE entity NOT IN('session','settings') ORDER BY id DESC LIMIT 8", &[])?,
    }))
}

/// Income, expenses, money set aside and debt repaid in a period, each on its own.
fn moved(c: &Connection, f: &str, t: &str, rep: &str) -> R<Value> {
    let m = flows(c, f, t, rep)?;
    Ok(json!({"currency": rep, "income": total(&m, "income"), "expense": total(&m, "expense"),
        "saved": moved_kind(c, f, t, rep, "owner_type='savings'")?,
        "repaid": moved_kind(c, f, t, rep, "kind='debt_payment' AND owner_type='debt' AND class='liability'")?}))
}
fn moved_kind(c: &Connection, f: &str, t: &str, rep: &str, cond: &str) -> R<i64> {
    let (bk, mut s) = (book(c), 0);
    for r in rows(c, &format!("SELECT date, SUM(base_minor) AS a FROM v_entries WHERE {cond} AND date BETWEEN ?1 AND ?2 GROUP BY date"), &[&f, &t])? {
        s += exchange(c, r.i("a")?, &bk, rep, &r.s("date")?)?;
    }
    Ok(s)
}
fn by_category(c: &Connection, f: &str, t: &str, rep: &str) -> R<Vec<Value>> {
    let names: BTreeMap<i64, String> = rows(c, "SELECT id,name FROM categories", &[])?.iter().map(|r| Ok((r.i("id")?, r.s("name")?))).collect::<R<_>>()?;
    let mut v: Vec<Value> = flows(c, f, t, rep)?.iter().map(|((k, id), v)| json!({"kind": k, "category_id": id, "category": names.get(id), "amount": v})).collect();
    v.sort_by_key(|x| -x["amount"].as_i64().unwrap());
    Ok(v)
}
/// Every day of a period with what came in and went out, quiet days included.
fn by_day(c: &Connection, f: &str, t: &str, rep: &str) -> R<Vec<Value>> {
    let bk = book(c);
    let mut m: BTreeMap<String, (i64, i64)> = BTreeMap::new();
    let mut d = f.to_string();
    while d.as_str() <= t && m.len() < 400 {
        let next = add_days(&d, 1)?;
        m.insert(d, (0, 0));
        d = next;
    }
    for r in rows(c, "SELECT date, class, currency, SUM(amount_minor) AS a, SUM(base_minor) AS b FROM v_entries WHERE owner_type='category' AND date BETWEEN ?1 AND ?2 GROUP BY date, class, currency", &[&f, &t])? {
        let v = if r.s("currency")? == rep { r.i("a")? } else { exchange(c, r.i("b")?, &bk, rep, &r.s("date")?)? };
        if let Some(x) = m.get_mut(&r.s("date")?) { if r["class"] == "income" { x.0 -= v } else { x.1 += v } }
    }
    Ok(m.into_iter().map(|(k, (i, x))| json!({"key": k, "income": i, "expense": x})).collect())
}
/// The largest single expenses of a period.
fn largest(c: &Connection, f: &str, t: &str, rep: &str) -> R<Vec<Value>> {
    let bk = book(c);
    let mut v = rows(c, "SELECT v.transaction_id AS id, v.date, SUM(v.base_minor) AS b, t.description, t.payee, k.name AS category FROM v_entries v
        JOIN transactions t ON t.id=v.transaction_id JOIN categories k ON k.id=v.owner_id
        WHERE v.owner_type='category' AND v.class='expense' AND v.date BETWEEN ?1 AND ?2 GROUP BY v.transaction_id, v.owner_id ORDER BY b DESC, v.date DESC LIMIT 6", &[&f, &t])?;
    for r in &mut v { r["amount"] = json!(exchange(c, r.i("b")?, &bk, rep, &r.s("date")?)?); }
    Ok(v)
}
/// arguments: from, to, months (periods inside the range), month, year
pub fn report(c: &Connection, a: &Value) -> R<Value> {
    let rep = reporting(c);
    let (f, t) = range(a)?;
    let end = t.clone().min(today());
    let (mut pos, sa) = position(c, &end, &rep)?;
    // An account still waiting for its real balance says nothing about what is owned.
    let acc = accounts(c)?;
    let unset: Vec<&Value> = acc.as_array().unwrap().iter().filter(|x| x.b("unset")).collect();
    for u in &unset {
        let b = scalar(c, "SELECT SUM(amount_minor) FROM v_entries WHERE owner_type='account' AND owner_id=?1 AND date<=?2", &[&u.i("id")?, &end])?;
        pos.accounts -= exchange(c, b, &u.s("currency")?, &rep, &end)?;
    }
    let m = moved(c, &f, &t, &rep)?;
    let prev = if a["prev"].is_object() {
        let (pf, pt) = range(&a["prev"])?;
        let mut v = moved(c, &pf, &pt, &rep)?;
        v["categories"] = json!(by_category(c, &pf, &pt, &rep)?);
        v
    } else { Value::Null };
    let days = if a["days"].is_object() { let (df, dt) = range(&a["days"])?; by_day(c, &df, &dt, &rep)? } else { vec![] };
    Ok(json!({
        "currency": rep, "from": f, "to": t, "income": m["income"], "expense": m["expense"], "net": m.i("income")? - m.i("expense")?, "saved": m["saved"], "repaid": m["repaid"],
        "also": also(c, |cur| moved(c, &f, &t, cur))?, "prev": prev, "days": days, "largest": largest(c, &f, &t, &rep)?,
        "categories": by_category(c, &f, &t, &rep)?, "position": pos.json(sa),
        "unset": unset.iter().map(|x| json!({"id": x["id"], "name": x["name"], "currency": x["currency"], "later": x["balance_minor"].as_i64() >= Some(0)})).collect::<Vec<_>>(),
        "transfers": moved_kind(c, &f, &t, &rep, "kind='transfer' AND owner_type='account' AND base_minor>0")?,
        "revaluation": moved_kind(c, &f, &t, &rep, "kind='valuation' AND owner_type='asset'")?,
        "trend": trend(c, a["months"].as_array().unwrap_or(&vec![]), &rep)?,
        "accounts": acc, "budgets": budgets(c, &a["month"], &a["year"])?,
    }))
}

/// Any table on screen as an Excel sheet. arguments: title, heads, rows (text or numbers), rtl
pub fn table_xlsx(a: &Value) -> R<Vec<u8>> {
    let x = |e: XlsxError| ed("FILE", e);
    let mut s = Worksheet::new();
    let name: String = a.s("title")?.chars().filter(|c| !"[]:*?/\\'".contains(*c)).take(31).collect();
    s.set_name(&name).map_err(x)?;
    s.set_right_to_left(a.b("rtl"));
    let head = Format::new().set_bold().set_font_color(Color::White).set_background_color(Color::RGB(0x14263F));
    let number = Format::new().set_num_format("#,##0.00;[Red]-#,##0.00");
    let none = vec![];
    for (i, h) in a["heads"].as_array().unwrap_or(&none).iter().enumerate() {
        s.write_with_format(0, i as u16, h.as_str().unwrap_or(""), &head).map_err(x)?;
        s.set_column_width(i as u16, 20).map_err(x)?;
    }
    for (r, row) in a["rows"].as_array().unwrap_or(&none).iter().enumerate() {
        for (i, v) in row.as_array().unwrap_or(&none).iter().enumerate() {
            match v {
                Value::Number(n) => s.write_with_format(r as u32 + 1, i as u16, n.as_f64().unwrap_or(0.0), &number).map_err(x)?,
                // write_string never turns text into a formula
                _ => s.write_string(r as u32 + 1, i as u16, v.as_str().unwrap_or("")).map_err(x)?,
            };
        }
    }
    s.set_freeze_panes(1, 0).map_err(x)?;
    let mut wb = Workbook::new();
    wb.push_worksheet(s);
    wb.save_to_buffer().map_err(x)
}

/// Excel workbook of a report. `labels` maps English text to the interface language.
pub fn xlsx(c: &Connection, a: &Value) -> R<Vec<u8>> {
    let l = |s: &str| a["labels"][s].as_str().unwrap_or(s).to_string();
    let rtl = a.b("rtl");
    let r = report(c, a)?;
    let rep = r.s("currency")?;
    let dec = decimals(c, &rep)?;
    let x = |e: XlsxError| ed("FILE", e);
    let mut wb = Workbook::new();
    let head = Format::new().set_bold().set_font_color(Color::White).set_background_color(Color::RGB(0x14263F)).set_align(FormatAlign::Center);
    let title = Format::new().set_bold().set_font_size(16).set_font_color(Color::RGB(0x14263F));
    let bold = Format::new().set_bold();
    let num = |d: u32| Format::new().set_num_format(if d == 0 { "#,##0;[Red]-#,##0".to_string() } else { let z = "0".repeat(d as usize); format!("#,##0.{z};[Red]-#,##0.{z}") });
    let sheet = |name: &str, heads: &[String], widths: &[f64]| -> R<Worksheet> {
        let mut s = Worksheet::new();
        let n: String = name.chars().filter(|c| !"[]:*?/\\".contains(*c)).take(31).collect();
        s.set_name(&n).map_err(x)?;
        s.set_right_to_left(rtl);
        for (i, h) in heads.iter().enumerate() { s.write_with_format(0, i as u16, h, &head).map_err(x)?; }
        for (i, w) in widths.iter().enumerate() { s.set_column_width(i as u16, *w).map_err(x)?; }
        if !heads.is_empty() { s.set_freeze_panes(1, 0).map_err(x)?; }
        Ok(s)
    };
    let mut s = sheet(&l("Summary"), &[], &[34.0, 20.0, 10.0])?;
    s.write_with_format(0, 0, l("Financial report"), &title).map_err(x)?;
    s.write(1, 0, format!("{} – {}", a.os("from_label").unwrap_or(r.s("from")?), a.os("to_label").unwrap_or(r.s("to")?))).map_err(x)?;
    let p = &r["position"];
    let lines = [("Total income", &r["income"]), ("Total expenses", &r["expense"]), ("Net cash flow", &r["net"]), ("Transfers between accounts", &r["transfers"]), ("Moved to savings", &r["saved"]),
        ("Debt repaid", &r["repaid"]), ("Asset valuation changes", &r["revaluation"]), ("Account balances", &p["accounts"]), ("Total savings", &p["savings"]), ("Outstanding debts", &p["debts"]), ("Total assets", &p["total_assets"]), ("Net worth", &p["net_worth"])];
    for (i, (k, v)) in lines.iter().enumerate() {
        let row = i as u32 + 3;
        s.write_with_format(row, 0, l(k), &bold).map_err(x)?;
        s.write_with_format(row, 1, money::to_decimal(v.as_i64().unwrap_or(0), dec), &num(dec)).map_err(x)?;
        s.write(row, 2, &rep).map_err(x)?;
    }
    wb.push_worksheet(s);

    let mut s = sheet(&l("By category"), &[l("Type"), l("Category"), l("Amount"), l("Currency")], &[14.0, 28.0, 18.0, 10.0])?;
    for (i, k) in r["categories"].as_array().unwrap().iter().enumerate() {
        let n = i as u32 + 1;
        s.write(n, 0, l(if k["kind"] == "income" { "Income" } else { "Expense" })).map_err(x)?;
        s.write(n, 1, l(&k.os("category").unwrap_or_default())).map_err(x)?;
        s.write_with_format(n, 2, money::to_decimal(k["amount"].as_i64().unwrap(), dec), &num(dec)).map_err(x)?;
        s.write(n, 3, &rep).map_err(x)?;
    }
    wb.push_worksheet(s);

    let mut s = sheet(&l("Transactions"), &[l("Date"), l("Type"), l("Description"), l("Category"), l("Account"), l("Amount"), l("Currency"), l("Payee"), l("Notes")], &[12.0, 16.0, 30.0, 22.0, 22.0, 16.0, 10.0, 20.0, 30.0])?;
    let tx = list_tx(c, &json!({"from": r["from"], "to": r["to"], "limit": 100000}))?;
    for (i, t) in tx.as_array().unwrap().iter().enumerate() {
        let n = i as u32 + 1;
        let d = decimals(c, &t.s("currency")?)?;
        let k = t.s("kind")?;
        for (col, v) in [(0, t.s("date")?), (1, l(&format!("tx:{k}"))), (2, t.os("description").unwrap_or_default()), (3, l(&t.os("category_name").unwrap_or_default())), (4, t.os("account_name").unwrap_or_default()), (6, t.s("currency")?), (7, t.os("payee").unwrap_or_default()), (8, t.os("notes").unwrap_or_default())] {
            s.write(n, col, v).map_err(x)?;
        }
        s.write_with_format(n, 5, money::to_decimal(t.i("amount_minor")?, d), &num(d)).map_err(x)?;
    }
    wb.push_worksheet(s);

    let mut s = sheet(&l("Accounts"), &[l("Account"), l("Balance"), l("Currency"), format!("{} ({rep})", l("Value"))], &[28.0, 18.0, 10.0, 20.0])?;
    for (i, k) in r["accounts"].as_array().unwrap().iter().enumerate() {
        let n = i as u32 + 1;
        let d = decimals(c, &k.s("currency")?)?;
        s.write(n, 0, k.s("name")?).map_err(x)?;
        s.write_with_format(n, 1, money::to_decimal(k.i("balance_minor")?, d), &num(d)).map_err(x)?;
        s.write(n, 2, k.s("currency")?).map_err(x)?;
        if let Some(v) = k.oi("report_minor") { s.write_with_format(n, 3, money::to_decimal(v, dec), &num(dec)).map_err(x)?; }
    }
    wb.push_worksheet(s);
    wb.save_to_buffer().map_err(x)
}
