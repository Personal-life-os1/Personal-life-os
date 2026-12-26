//! Double-entry ledger and everything that posts to it.
use crate::{db::setting, money::*, util::*};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};

const ONE: i64 = SCALE as i64;

pub fn book(c: &Connection) -> String {
    setting(c, "book_currency").unwrap_or_else(|| "USD".into())
}
pub fn decimals(c: &Connection, cur: &str) -> R<u32> {
    c.query_row("SELECT decimals FROM currencies WHERE code=?1", [cur], |r| r.get(0))
        .optional()?
        .ok_or_else(|| ed("UNKNOWN_CURRENCY", cur))
}

/// Rate in force on a date: the latest one on or before it, otherwise the earliest known.
pub fn rate_on(c: &Connection, cur: &str, date: &str) -> R<i64> {
    if cur == book(c) {
        return Ok(ONE);
    }
    let q = |sql: &str| -> R<Option<i64>> {
        Ok(c.prepare_cached(sql)?.query_row([cur, date], |r| r.get(0)).optional()?)
    };
    if let Some(r) = q("SELECT rate_e12 FROM exchange_rates WHERE currency=?1 AND date<=?2 ORDER BY date DESC LIMIT 1")? {
        return Ok(r);
    }
    q("SELECT rate_e12 FROM exchange_rates WHERE currency=?1 AND date>?2 ORDER BY date LIMIT 1")?.ok_or_else(|| ed("NO_RATE", cur))
}
pub fn save_rate(c: &Connection, cur: &str, date: &str, rate: i64, source: &str) -> R<()> {
    if cur == book(c) {
        return Err(ed("INVALID_RATE", cur));
    }
    decimals(c, cur)?;
    c.execute(
        "INSERT INTO exchange_rates(currency,date,rate_e12,source,created_at) VALUES(?1,?2,?3,?4,?5)
         ON CONFLICT(currency,date) DO UPDATE SET rate_e12=excluded.rate_e12, source=excluded.source",
        params![cur, date, rate, source, now()],
    )?;
    Ok(())
}
/// Rate for a posting: the one typed by the user wins and is remembered for that date if none exists.
fn posting_rate(c: &Connection, a: &Value, cur: &str, date: &str) -> R<i64> {
    if cur == book(c) {
        return Ok(ONE);
    }
    match a.os("rate") {
        Some(s) => {
            let r = parse_rate(&s)?;
            c.execute(
                "INSERT OR IGNORE INTO exchange_rates(currency,date,rate_e12,source,created_at) VALUES(?1,?2,?3,'transaction',?4)",
                params![cur, date, r, now()],
            )?;
            Ok(r)
        }
        None => rate_on(c, cur, date),
    }
}
pub fn to_book(c: &Connection, amt: i64, cur: &str, rate: i64) -> R<i64> {
    convert(amt, decimals(c, cur)?, decimals(c, &book(c))?, rate, ONE)
}
/// Convert at the rates in force on `date`.
pub fn exchange(c: &Connection, amt: i64, from: &str, to: &str, date: &str) -> R<i64> {
    if from == to || amt == 0 {
        return Ok(amt);
    }
    convert(amt, decimals(c, from)?, decimals(c, to)?, rate_on(c, from, date)?, rate_on(c, to, date)?)
}

pub struct Line {
    pub ledger: i64,
    pub cur: String,
    pub amt: i64,
    pub base: i64,
    pub rate: i64,
}
#[derive(Default)]
pub struct Head<'a> {
    pub kind: &'a str,
    pub date: String,
    pub description: String,
    pub payee: Option<String>,
    pub notes: Option<String>,
    pub amount: i64,
    pub cur: String,
    pub rf: Option<(&'a str, i64)>,
}

pub fn ledger(c: &Connection, owner: &str, id: i64) -> R<i64> {
    let class = match owner {
        "account" | "savings" | "asset" => "asset".to_string(),
        "category" => c.query_row("SELECT kind FROM categories WHERE id=?1", [id], |r| r.get(0))?,
        "debt" => match c.query_row("SELECT direction FROM debts WHERE id=?1", [id], |r| r.get::<_, String>(0))?.as_str() {
            "owe" => "liability".into(),
            _ => "asset".into(),
        },
        // owner 'equity': 1 = opening balances, 2 = asset valuation changes
        "equity" => "equity".into(),
        _ => return Err(e("INVALID_DATA")),
    };
    c.execute("INSERT OR IGNORE INTO ledger_accounts(class,owner_type,owner_id) VALUES(?1,?2,?3)", params![class, owner, id])?;
    Ok(c.query_row("SELECT id FROM ledger_accounts WHERE owner_type=?1 AND owner_id=?2", params![owner, id], |r| r.get(0))?)
}
const OPENING: i64 = 1;
const VALUATION: i64 = 2;

/// The only way anything is ever written to the ledger.
pub fn post(c: &Connection, h: Head, lines: &[Line]) -> R<i64> {
    parse_date(&h.date)?;
    c.execute(
        "INSERT INTO transactions(kind,date,description,payee,notes,amount_minor,currency,ref_type,ref_id,created_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
        params![h.kind, h.date, h.description, h.payee, h.notes, h.amount.abs(), h.cur, h.rf.map(|r| r.0), h.rf.map(|r| r.1), now()],
    )?;
    let id = c.last_insert_rowid();
    for l in lines {
        c.execute(
            "INSERT INTO transaction_entries(transaction_id,ledger_id,currency,amount_minor,base_minor,rate_e12) VALUES(?1,?2,?3,?4,?5,?6)",
            params![id, l.ledger, l.cur, l.amt, l.base, l.rate],
        )?;
    }
    c.execute("UPDATE transactions SET posted=1 WHERE id=?1", [id])?;
    audit(c, "post", h.kind, id, &h.description)?;
    Ok(id)
}

pub fn balance(c: &Connection, owner: &str, id: i64) -> R<i64> {
    scalar(c, "SELECT SUM(amount_minor) FROM v_entries WHERE owner_type=?1 AND owner_id=?2", &[&owner, &id])
}
pub fn account_currency(c: &Connection, id: i64) -> R<String> {
    c.query_row("SELECT currency FROM accounts WHERE id=?1 AND deleted_at IS NULL", [id], |r| r.get(0))
        .optional()?
        .ok_or_else(|| ed("REQUIRED", "account_id"))
}
fn system_category(c: &Connection, key: &str) -> R<i64> {
    c.query_row("SELECT id FROM categories WHERE system_key=?1", [key], |r| r.get(0)).map_err(Into::into)
}

/// Resolve how much moves in the account when the transaction is in another currency.
/// Returns (account currency, account amount, book value, account rate).
fn account_side(c: &Connection, a: &Value, acc: i64, cur: &str, amt: i64, date: &str, key: &str) -> R<(String, i64, i64, i64)> {
    let ac = account_currency(c, acc)?;
    if ac == cur {
        let r = posting_rate(c, a, cur, date)?;
        return Ok((ac, amt, to_book(c, amt, cur, r)?, r));
    }
    // Value the posting from whichever side is the book currency, else from the money that actually moved.
    // A typed rate always refers to the account's currency.
    let r = posting_rate(c, a, &ac, date)?;
    let aamt = match a.os(key) {
        Some(s) => parse_positive(&s, decimals(c, &ac)?)?,
        None => exchange(c, amt, cur, &ac, date)?,
    };
    let base = if cur == book(c) { amt } else { to_book(c, aamt, &ac, r)? };
    Ok((ac, aamt, base, r))
}
fn implied_rate(c: &Connection, amt: i64, cur: &str, base: i64) -> R<i64> {
    let b = book(c);
    if cur == b || amt == 0 {
        return Ok(ONE);
    }
    let n = base.unsigned_abs() as i128 * SCALE * 10i128.pow(decimals(c, cur)?);
    Ok((div_round(n, amt.unsigned_abs() as i128 * 10i128.pow(decimals(c, &b)?)).max(1)) as i64)
}

/// Create or replace an income, expense or transfer.
pub fn save_tx(c: &Connection, a: &Value) -> R<Value> {
    let old = a.oi("id");
    if let Some(id) = old {
        let k: String = c.query_row("SELECT kind FROM transactions WHERE id=?1 AND voided_at IS NULL", [id], |r| r.get(0))?;
        if !["income", "expense", "transfer"].contains(&k.as_str()) {
            return Err(e("NOT_EDITABLE"));
        }
    }
    let kind = a.s("kind")?;
    let date = a.date("date")?;
    let acc = a.i("account_id")?;
    let acur = account_currency(c, acc)?;
    let cur = if kind == "transfer" { acur.clone() } else { a.os("currency").unwrap_or(acur.clone()) };
    let amt = parse_positive(&a.s("amount")?, decimals(c, &cur)?)?;
    let head = |k| Head {
        kind: k,
        date: date.clone(),
        description: a.os("description").unwrap_or_default(),
        payee: a.os("payee"),
        notes: a.os("notes"),
        amount: amt,
        cur: cur.clone(),
        rf: a.oi("recurring_id").map(|i| ("recurring", i)),
    };
    let id = match kind.as_str() {
        "income" | "expense" => {
            let cat = a.i("category_id")?;
            let ck: String = c.query_row("SELECT kind FROM categories WHERE id=?1", [cat], |r| r.get(0))?;
            if ck != kind {
                return Err(ed("INVALID_DATA", "category_id"));
            }
            let (ac, aamt, base, ar) = account_side(c, a, acc, &cur, amt, &date, "account_amount")?;
            let s = if kind == "expense" { 1 } else { -1 };
            let cr = if ac == cur { ar } else { implied_rate(c, amt, &cur, base)? };
            post(c, head(if s == 1 { "expense" } else { "income" }), &[
                Line { ledger: ledger(c, "category", cat)?, cur: cur.clone(), amt: s * amt, base: s * base, rate: cr },
                Line { ledger: ledger(c, "account", acc)?, cur: ac, amt: -s * aamt, base: -s * base, rate: ar },
            ])?
        }
        "transfer" => {
            let to = a.i("to_account_id")?;
            if to == acc {
                return Err(e("SAME_ACCOUNT"));
            }
            let (tc, tamt, base, tr) = account_side(c, a, to, &cur, amt, &date, "to_amount")?;
            let fr = if tc == cur { tr } else { implied_rate(c, amt, &cur, base)? };
            let fee = match a.os("fee") {
                Some(s) => parse_minor(&s, decimals(c, &cur)?)?,
                None => 0,
            };
            if fee < 0 {
                return Err(e("AMOUNT_POSITIVE"));
            }
            let mut l = vec![
                Line { ledger: ledger(c, "account", acc)?, cur: cur.clone(), amt: -amt, base: -base, rate: fr },
                Line { ledger: ledger(c, "account", to)?, cur: tc, amt: tamt, base, rate: tr },
            ];
            if fee > 0 {
                let fb = to_book(c, fee, &cur, fr)?;
                l.push(Line { ledger: ledger(c, "category", system_category(c, "Bank fees")?)?, cur: cur.clone(), amt: fee, base: fb, rate: fr });
                l.push(Line { ledger: ledger(c, "account", acc)?, cur: cur.clone(), amt: -fee, base: -fb, rate: fr });
            }
            let id = post(c, head("transfer"), &l)?;
            c.execute(
                "INSERT INTO transfers(transaction_id,from_account_id,to_account_id,from_minor,to_minor,fee_minor) VALUES(?1,?2,?3,?4,?5,?6)",
                params![id, acc, to, amt, tamt, fee],
            )?;
            id
        }
        _ => return Err(e("INVALID_DATA")),
    };
    if let Some(o) = old {
        c.execute("UPDATE transactions SET voided_at=?1, replaced_by=?2 WHERE id=?3", params![now(), id, o])?;
        c.execute("UPDATE transactions SET ref_type=(SELECT ref_type FROM transactions WHERE id=?2), ref_id=(SELECT ref_id FROM transactions WHERE id=?2) WHERE id=?1", params![id, o])?;
        c.execute("UPDATE attachments SET owner_id=?1 WHERE owner_type='transaction' AND owner_id=?2", params![id, o])?;
        audit(c, "replace", "transaction", o, &format!("-> {id}"))?;
    }
    Ok(json!({ "id": id }))
}

pub fn void_tx(c: &Connection, id: i64) -> R<Value> {
    let (kind, rt): (String, Option<String>) =
        c.query_row("SELECT kind,ref_type FROM transactions WHERE id=?1 AND voided_at IS NULL", [id], |r| Ok((r.get(0)?, r.get(1)?)))?;
    // Records that only make sense with their opening entry are removed as a whole from their own screen.
    if kind == "debt" || ((kind == "opening" || kind == "asset_purchase" || kind == "asset_sale") && rt.as_deref() != Some("account")) {
        return Err(e("DELETE_FROM_RECORD"));
    }
    c.execute("UPDATE transactions SET voided_at=?1 WHERE id=?2", params![now(), id])?;
    audit(c, "void", "transaction", id, &kind)?;
    Ok(json!({ "id": id }))
}
pub fn restore_tx(c: &Connection, id: i64) -> R<Value> {
    let n = c.execute(
        "UPDATE transactions SET voided_at=NULL WHERE id=?1 AND voided_at IS NOT NULL AND replaced_by IS NULL
           AND NOT EXISTS(SELECT 1 FROM debts d WHERE ref_type='debt' AND d.id=ref_id AND d.deleted_at IS NOT NULL)
           AND NOT EXISTS(SELECT 1 FROM savings_goals d WHERE ref_type='savings' AND d.id=ref_id AND d.deleted_at IS NOT NULL)
           AND NOT EXISTS(SELECT 1 FROM assets d WHERE ref_type='asset' AND d.id=ref_id AND d.deleted_at IS NOT NULL)",
        [id],
    )?;
    if n == 0 {
        return Err(e("CANNOT_RESTORE"));
    }
    audit(c, "restore", "transaction", id, "")?;
    Ok(json!({ "id": id }))
}

/// Conditions on `transactions t` for the filters the list understands.
fn tx_filter(a: &Value) -> (String, Vec<Box<dyn rusqlite::ToSql>>) {
    let mut w = vec![if a.b("voided") { "t.voided_at IS NOT NULL AND t.replaced_by IS NULL" } else { "t.voided_at IS NULL" }.to_string()];
    let mut p: Vec<Box<dyn rusqlite::ToSql>> = vec![];
    let mut add = |w: &mut Vec<String>, cond: &str, v: Box<dyn rusqlite::ToSql>| {
        p.push(v);
        w.push(cond.replace('#', &format!("?{}", p.len())));
    };
    if let Some(v) = a.os("from") { add(&mut w, "t.date>=#", Box::new(v)); }
    if let Some(v) = a.os("to") { add(&mut w, "t.date<=#", Box::new(v)); }
    if let Some(v) = a.oi("account_id") { add(&mut w, "EXISTS(SELECT 1 FROM transaction_entries e JOIN ledger_accounts l ON l.id=e.ledger_id WHERE e.transaction_id=t.id AND l.owner_type='account' AND l.owner_id=#)", Box::new(v)); }
    if let Some(v) = a.oi("category_id") { add(&mut w, "EXISTS(SELECT 1 FROM transaction_entries e JOIN ledger_accounts l ON l.id=e.ledger_id WHERE e.transaction_id=t.id AND l.owner_type='category' AND l.owner_id=#)", Box::new(v)); }
    if let Some(v) = a.os("ref_type") { add(&mut w, "t.ref_type=#", Box::new(v)); }
    if let Some(v) = a.oi("ref_id") { add(&mut w, "t.ref_id=#", Box::new(v)); }
    if let Some(v) = a.oi("id") { add(&mut w, "t.id=#", Box::new(v)); }
    if let Some(v) = a.os("q") { add(&mut w, "norm(t.description||' '||COALESCE(t.payee,'')||' '||COALESCE(t.notes,'')) LIKE '%'||norm(#)||'%'", Box::new(v)); }
    if let Some(ks) = a["kinds"].as_array() {
        let l: Vec<String> = ks.iter().filter_map(|k| k.as_str()).filter(|k| k.chars().all(|c| c.is_ascii_lowercase() || c == '_')).map(|k| format!("'{k}'")).collect();
        if !l.is_empty() { w.push(format!("t.kind IN({})", l.join(","))); }
    }
    (w.join(" AND "), p)
}
/// Income and expenses of the listed transactions, each on its own and never subtracted from the other.
/// Takes the same filters as `tx.list`; every record counts, however long the list is.
pub fn tx_totals(c: &Connection, a: &Value) -> R<Value> {
    let mut v = tx_totals_in(c, a, &crate::reports::reporting(c))?;
    v["also"] = json!(crate::reports::also(c, |cur| tx_totals_in(c, a, cur))?);
    Ok(v)
}
fn tx_totals_in(c: &Connection, a: &Value, rep: &str) -> R<Value> {
    let (w, mut p) = tx_filter(a);
    let mut only = String::new();
    if let Some(v) = a.oi("category_id") {
        p.push(Box::new(v));
        only = format!(" AND l.owner_id=?{}", p.len());
    }
    let refs: Vec<&dyn rusqlite::ToSql> = p.iter().map(|x| x.as_ref()).collect();
    let bk = book(c);
    let (mut income, mut expense) = (0, 0);
    for r in rows(c, &format!("SELECT l.class, e.currency, t.date, SUM(e.amount_minor) AS a, SUM(e.base_minor) AS b FROM transactions t
          JOIN transaction_entries e ON e.transaction_id=t.id JOIN ledger_accounts l ON l.id=e.ledger_id AND l.owner_type='category'
          WHERE {w}{only} GROUP BY l.class, e.currency, t.date"), &refs)? {
        let v = if r.s("currency")? == rep { r.i("a")? } else { exchange(c, r.i("b")?, &bk, rep, &r.s("date")?)? };
        if r["class"] == "income" { income -= v } else { expense += v }
    }
    Ok(json!({"currency": rep, "income": income, "expense": expense}))
}
pub fn list_tx(c: &Connection, a: &Value) -> R<Value> {
    let (w, p) = tx_filter(a);
    let sql = format!(
        "SELECT q.*, (SELECT name FROM categories WHERE id=q.category_id) AS category_name, (SELECT name FROM accounts WHERE id=COALESCE(q.from_account_id,q.account_id)) AS account_name,
          (SELECT name FROM accounts WHERE id=q.to_account_id) AS to_name FROM (SELECT t.*, (SELECT COUNT(*) FROM attachments x WHERE x.owner_type='transaction' AND x.owner_id=t.id) AS files,
          tr.from_minor, tr.to_minor, tr.fee_minor, tr.from_account_id, tr.to_account_id,
          (SELECT l.owner_id FROM transaction_entries e JOIN ledger_accounts l ON l.id=e.ledger_id WHERE e.transaction_id=t.id AND l.owner_type='category' LIMIT 1) AS category_id,
          (SELECT l.owner_id FROM transaction_entries e JOIN ledger_accounts l ON l.id=e.ledger_id WHERE e.transaction_id=t.id AND l.owner_type='account' LIMIT 1) AS account_id,
          (SELECT e.amount_minor FROM transaction_entries e JOIN ledger_accounts l ON l.id=e.ledger_id WHERE e.transaction_id=t.id AND l.owner_type='account' LIMIT 1) AS account_minor,
          (SELECT e.rate_e12 FROM transaction_entries e WHERE e.transaction_id=t.id AND e.currency=t.currency LIMIT 1) AS rate_e12
         FROM transactions t LEFT JOIN transfers tr ON tr.transaction_id=t.id WHERE {} ORDER BY t.date DESC, t.id DESC LIMIT {}) q",
        w, a.oi("limit").unwrap_or(1000).clamp(1, 100_000));
    let refs: Vec<&dyn rusqlite::ToSql> = p.iter().map(|x| x.as_ref()).collect();
    Ok(json!(rows(c, &sql, &refs)?))
}
pub fn entries(c: &Connection, id: i64) -> R<Value> {
    Ok(json!(rows(c,
        "SELECT e.*, l.class, l.owner_type, l.owner_id, CASE l.owner_type
            WHEN 'account' THEN (SELECT name FROM accounts WHERE id=l.owner_id) WHEN 'category' THEN (SELECT name FROM categories WHERE id=l.owner_id)
            WHEN 'debt' THEN (SELECT counterparty FROM debts WHERE id=l.owner_id) WHEN 'savings' THEN (SELECT name FROM savings_goals WHERE id=l.owner_id)
            WHEN 'asset' THEN (SELECT name FROM assets WHERE id=l.owner_id) WHEN 'equity' THEN CASE l.owner_id WHEN 1 THEN 'Opening balances' ELSE 'Asset valuation changes' END END AS name
         FROM transaction_entries e JOIN ledger_accounts l ON l.id=e.ledger_id WHERE e.transaction_id=?1 ORDER BY e.id", &[&id])?))
}

// ---------------------------------------------------------------- accounts

pub fn accounts(c: &Connection) -> R<Value> {
    let rep = crate::reports::reporting(c);
    let t = today();
    let mut v = rows(c,
        "SELECT a.*, COALESCE((SELECT SUM(amount_minor) FROM v_entries WHERE owner_type='account' AND owner_id=a.id AND date<=?1),0) AS balance_minor,
          (SELECT COUNT(*) FROM v_entries WHERE owner_type='account' AND owner_id=a.id) AS uses,
          EXISTS(SELECT 1 FROM transactions t WHERE t.kind='opening' AND t.ref_type='account' AND t.ref_id=a.id AND t.notes='balance' AND t.voided_at IS NULL)
            OR EXISTS(SELECT 1 FROM app_settings WHERE key='balance_ok:'||a.id) AS confirmed,
          NOT EXISTS(SELECT 1 FROM transactions t WHERE t.kind='opening' AND t.ref_type='account' AND t.ref_id=a.id AND t.voided_at IS NULL)
            AND EXISTS(SELECT 1 FROM (SELECT SUM(SUM(amount_minor)) OVER (ORDER BY date) AS run FROM v_entries WHERE owner_type='account' AND owner_id=a.id AND date<=?1 GROUP BY date) WHERE run<0) AS ran_short
         FROM accounts a WHERE deleted_at IS NULL ORDER BY archived, id", &[&t])?;
    for r in &mut v {
        // Without a rate the balance is still shown in its own currency; the converted value stays empty.
        r["report_minor"] = json!(exchange(c, r.i("balance_minor")?, &r.s("currency")?, &rep, &t).ok());
        // Money in hand cannot be below zero: spending was recorded before the balance was entered.
        // Cards may be negative, and so may any account whose balance the user has confirmed.
        // Income that arrives later hides the gap without closing it, so an account that never had a starting
        // balance and once ran below zero is still waiting for its real balance.
        r["unset"] = json!((r.i("balance_minor")? < 0 || r.b("ran_short")) && r["type"] != "card" && !r.b("confirmed"));
    }
    Ok(json!(v))
}
/// Make an account match its real balance. The difference is an opening amount, never income or expense.
pub fn set_balance(c: &Connection, a: &Value) -> R<Value> {
    let id = a.i("account_id")?;
    let cur = account_currency(c, id)?;
    let want = parse_minor(&a.s("balance")?, decimals(c, &cur)?)?;
    let t = today();
    let diff = want - scalar(c, "SELECT SUM(amount_minor) FROM v_entries WHERE owner_type='account' AND owner_id=?1 AND date<=?2", &[&id, &t])?;
    // The first time, the starting balance was missing, so it belongs before the first record. Later it is a correction made today.
    let done = scalar(c, "SELECT COUNT(*) FROM transactions WHERE kind='opening' AND ref_type='account' AND ref_id=?1 AND notes='balance' AND voided_at IS NULL", &[&id])?;
    let first: Option<String> = c.query_row("SELECT MIN(date) FROM v_entries WHERE owner_type='account' AND owner_id=?1", [id], |r| r.get(0))?;
    let date = match first { Some(d) if done == 0 && d < t => d, _ => t };
    if diff != 0 {
        let rate = posting_rate(c, a, &cur, &date)?;
        let base = to_book(c, diff, &cur, rate)?;
        let name: String = c.query_row("SELECT name FROM accounts WHERE id=?1", [id], |r| r.get(0))?;
        post(c, Head { kind: "opening", date, description: name, notes: Some("balance".into()), amount: diff, cur: cur.clone(), rf: Some(("account", id)), ..Default::default() }, &[
            Line { ledger: ledger(c, "account", id)?, cur: cur.clone(), amt: diff, base, rate },
            Line { ledger: ledger(c, "equity", OPENING)?, cur, amt: -diff, base: -base, rate },
        ])?;
    } else {
        // Nothing to correct: remember that the user has seen this balance and agreed with it.
        c.execute("INSERT INTO app_settings(key,value) VALUES('balance_ok:'||?1,'1') ON CONFLICT(key) DO NOTHING", [id])?;
    }
    Ok(json!({ "id": id }))
}
pub fn save_account(c: &Connection, a: &Value) -> R<Value> {
    if a.oi("id").is_some() {
        let mut b = a.clone();
        b.as_object_mut().unwrap().remove("currency"); // fixed once created
        return crate::entities::save(c, "accounts", &b);
    }
    let r = crate::entities::save(c, "accounts", a)?;
    let id = r.i("id")?;
    if let Some(s) = a.os("opening") {
        let cur = a.s("currency")?;
        let amt = parse_minor(&s, decimals(c, &cur)?)?;
        if amt != 0 {
            let date = a.os("date").unwrap_or_else(today);
            let rate = posting_rate(c, a, &cur, &date)?;
            let base = to_book(c, amt, &cur, rate)?;
            post(c, Head { kind: "opening", date, description: a.s("name")?, amount: amt, cur: cur.clone(), rf: Some(("account", id)), ..Default::default() }, &[
                Line { ledger: ledger(c, "account", id)?, cur: cur.clone(), amt, base, rate },
                Line { ledger: ledger(c, "equity", OPENING)?, cur, amt: -amt, base: -base, rate },
            ])?;
        }
    }
    Ok(r)
}
pub fn delete_account(c: &Connection, id: i64) -> R<Value> {
    let used = scalar(c, "SELECT (SELECT COUNT(*) FROM v_entries WHERE owner_type='account' AND owner_id=?1)+(SELECT COUNT(*) FROM recurring_items WHERE account_id=?1 AND deleted_at IS NULL)", &[&id])?;
    if used > 0 {
        return Err(e("ACCOUNT_IN_USE"));
    }
    crate::entities::delete(c, "accounts", id)
}

// ---------------------------------------------------------------- debts

pub fn debts(c: &Connection) -> R<Value> {
    let mut v = rows(c, "SELECT * FROM debts WHERE deleted_at IS NULL ORDER BY id DESC", &[])?;
    let t = today();
    for d in &mut v {
        let id = d.i("id")?;
        let out = balance(c, "debt", id)?.abs();
        let paid = d.i("principal_minor")? - out;
        let mut inst = rows(c, "SELECT * FROM debt_installments WHERE debt_id=?1 ORDER BY seq", &[&id])?;
        // Principal repaid is allocated to the oldest installment first.
        let mut left = paid;
        let mut next = Value::Null;
        for i in &mut inst {
            let amt = i.i("amount_minor")?;
            let p = left.clamp(0, amt);
            left -= p;
            i["paid_minor"] = json!(p);
            let st = if p == amt { "paid" } else if i.s("due_date")? < t { "overdue" } else if p > 0 { "partial" } else { "pending" };
            i["status"] = json!(st);
            if st != "paid" && next.is_null() {
                next = i.clone();
            }
        }
        d["outstanding_minor"] = json!(out);
        d["paid_minor"] = json!(paid);
        d["interest_minor"] = json!(scalar(c, "SELECT SUM(p.interest_minor) FROM debt_payments p JOIN transactions t ON t.id=p.transaction_id WHERE p.debt_id=?1 AND t.voided_at IS NULL", &[&id])?);
        d["next_due"] = if out == 0 { Value::Null } else if next.is_null() { d["due_date"].clone() } else { next["due_date"].clone() };
        d["next_minor"] = if out == 0 { Value::Null } else if next.is_null() { json!(out) } else { json!(next.i("amount_minor")? - next.i("paid_minor")?) };
        d["installments"] = json!(inst);
    }
    Ok(json!(v))
}
/// Totals of all debts in one direction, in the reporting currency at today's rates.
pub fn debts_total(c: &Connection, direction: &str) -> R<Value> {
    let mut v = debts_total_in(c, direction, &crate::reports::reporting(c))?;
    v["also"] = json!(crate::reports::also(c, |cur| {
        let mut x = debts_total_in(c, direction, cur)?;
        x.as_object_mut().unwrap().remove("each"); // only the order of the list needs it, once
        Ok(x)
    })?);
    Ok(v)
}
fn debts_total_in(c: &Connection, direction: &str, rep: &str) -> R<Value> {
    let t = today();
    let soon_end = add_days(&t, 30)?;
    let (mut all, mut paid, mut left, mut late, mut open) = (0, 0, 0, 0, 0);
    let (mut soon, mut soon_n, mut each) = (0, 0, vec![]);
    for d in debts(c)?.as_array().unwrap().iter().filter(|d| d["direction"] == direction) {
        let cur = d.s("currency")?;
        let conv = |v: i64| exchange(c, v, &cur, rep, &t);
        let out = d.i("outstanding_minor")?;
        let (a, l) = (conv(d.i("principal_minor")?)?, conv(out)?);
        all += a;
        left += l;
        paid += a - l; // by subtraction, so the three figures always add up
        open += (out > 0) as i64;
        let inst = d["installments"].as_array().unwrap();
        let overdue: i64 = if inst.is_empty() { if d.os("due_date").is_some_and(|x| x < t) { out } else { 0 } }
            else { inst.iter().filter(|i| i["status"] == "overdue").map(|i| i["amount_minor"].as_i64().unwrap() - i["paid_minor"].as_i64().unwrap()).sum() };
        late += conv(overdue)?;
        // Due from today through the next 30 days. What is already late is counted only under `overdue`.
        let within = |x: &str| x >= t.as_str() && x <= soon_end.as_str();
        let due: i64 = if inst.is_empty() { if d.os("due_date").is_some_and(|x| within(&x)) { out } else { 0 } }
            else { inst.iter().filter(|i| within(i["due_date"].as_str().unwrap())).map(|i| i["amount_minor"].as_i64().unwrap() - i["paid_minor"].as_i64().unwrap()).sum() };
        soon += conv(due)?;
        soon_n += (due > 0) as i64;
        each.push(json!({"id": d["id"], "left": l}));
    }
    Ok(json!({"currency": rep, "total": all, "paid": paid, "left": left, "overdue": late, "open": open, "soon": soon, "soon_n": soon_n, "each": each}))
}
pub fn save_debt(c: &Connection, a: &Value) -> R<Value> {
    if a.oi("id").is_some() {
        // The amount, currency and date are ledger facts; only descriptive fields change later.
        let mut b = json!({});
        for k in ["id", "counterparty", "due_date", "notes"] {
            if !a[k].is_null() || a.as_object().unwrap().contains_key(k) { b[k] = a[k].clone(); }
        }
        return crate::entities::save(c, "debts", &b);
    }
    let cur = a.s("currency")?;
    let amt = parse_positive(&a.s("principal")?, decimals(c, &cur)?)?;
    let date = a.date("date")?;
    let r = crate::entities::save(c, "debts", a)?;
    let id = r.i("id")?;
    let owe = a.s("direction")? == "owe";
    let s = if owe { -1 } else { 1 };
    // With an account the money moved now; without one the debt already existed.
    let (other, oc, oamt, base, or) = match a.oi("account_id") {
        Some(acc) => {
            let (ac, x, b, r) = account_side(c, a, acc, &cur, amt, &date, "account_amount")?;
            (ledger(c, "account", acc)?, ac, x, b, r)
        }
        None => {
            let r = posting_rate(c, a, &cur, &date)?;
            (ledger(c, "equity", OPENING)?, cur.clone(), amt, to_book(c, amt, &cur, r)?, r)
        }
    };
    let dr = implied_rate(c, amt, &cur, base)?;
    post(c, Head { kind: "debt", date: date.clone(), description: a.s("counterparty")?, amount: amt, cur: cur.clone(), rf: Some(("debt", id)), ..Default::default() }, &[
        Line { ledger: ledger(c, "debt", id)?, cur, amt: s * amt, base: s * base, rate: dr },
        Line { ledger: other, cur: oc, amt: -s * oamt, base: -s * base, rate: or },
    ])?;
    if let Some(n) = a.oi("installments").filter(|n| *n > 0) {
        if n > 600 { return Err(e("INVALID_DATA")); }
        let first = a.os("first_due").map_or_else(|| occurrence(&date, "monthly", 1, 1), |d| parse_date(&d).map(|_| d))?;
        let freq = a.os("installment_freq").unwrap_or_else(|| "monthly".into());
        let each = amt / n;
        if each == 0 { return Err(e("AMOUNT_POSITIVE")); }
        for i in 0..n {
            // Any remainder goes on the last installment so the schedule always equals the principal.
            let x = if i == n - 1 { amt - each * (n - 1) } else { each };
            c.execute("INSERT INTO debt_installments(debt_id,seq,due_date,amount_minor) VALUES(?1,?2,?3,?4)", params![id, i + 1, occurrence(&first, &freq, 1, i)?, x])?;
        }
    }
    Ok(r)
}
pub fn pay_debt(c: &Connection, a: &Value) -> R<Value> {
    let id = a.i("debt_id")?;
    let d = one(c, "SELECT * FROM debts WHERE id=?1 AND deleted_at IS NULL", &[&id])?;
    let cur = d.s("currency")?;
    let dec = decimals(c, &cur)?;
    let prin = parse_minor(&a.os("principal").unwrap_or("0".into()), dec)?;
    let int = parse_minor(&a.os("interest").unwrap_or("0".into()), dec)?;
    if prin < 0 || int < 0 || prin + int == 0 {
        return Err(e("AMOUNT_POSITIVE"));
    }
    if prin > balance(c, "debt", id)?.abs() {
        return Err(e("OVERPAYMENT"));
    }
    let (acc, date) = (a.i("account_id")?, a.date("date")?);
    let total = prin + int;
    let (ac, aamt, base, ar) = account_side(c, a, acc, &cur, total, &date, "account_amount")?;
    let owe = d.s("direction")? == "owe";
    let s = if owe { 1 } else { -1 };
    let r = implied_rate(c, total, &cur, base)?;
    let ib = div_round(base as i128 * int as i128, total as i128) as i64;
    let mut l = vec![Line { ledger: ledger(c, "account", acc)?, cur: ac, amt: -s * aamt, base: -s * base, rate: ar }];
    if prin > 0 {
        l.push(Line { ledger: ledger(c, "debt", id)?, cur: cur.clone(), amt: s * prin, base: s * (base - ib), rate: r });
    }
    if int > 0 {
        let cat = system_category(c, if owe { "Loan interest" } else { "Interest income" })?;
        l.push(Line { ledger: ledger(c, "category", cat)?, cur: cur.clone(), amt: s * int, base: s * ib, rate: r });
    }
    let t = post(c, Head { kind: "debt_payment", date, description: d.s("counterparty")?, notes: a.os("notes"), amount: total, cur, rf: Some(("debt", id)), ..Default::default() }, &l)?;
    c.execute("INSERT INTO debt_payments(debt_id,transaction_id,account_id,principal_minor,interest_minor) VALUES(?1,?2,?3,?4,?5)", params![id, t, acc, prin, int])?;
    Ok(json!({ "id": t }))
}

/// Remove a debt, savings goal or asset together with its ledger postings, as one reversible step.
pub fn delete_ledgered(c: &Connection, table: &str, rf: &str, id: i64) -> R<Value> {
    // Precise stamp: restoring brings back exactly what this step removed, not items voided separately.
    let n = chrono::Local::now().format("%Y-%m-%dT%H:%M:%S%.9f").to_string();
    c.execute(&format!("UPDATE {table} SET deleted_at=?1 WHERE id=?2 AND deleted_at IS NULL"), params![n, id])?;
    c.execute("UPDATE transactions SET voided_at=?1 WHERE ref_type=?2 AND ref_id=?3 AND voided_at IS NULL", params![n, rf, id])?;
    audit(c, "delete", table, id, "")?;
    Ok(json!({ "id": id }))
}
pub fn restore_ledgered(c: &Connection, table: &str, rf: &str, id: i64) -> R<Value> {
    let at: Option<String> = c.query_row(&format!("SELECT deleted_at FROM {table} WHERE id=?1"), [id], |r| r.get(0))?;
    c.execute(&format!("UPDATE {table} SET deleted_at=NULL WHERE id=?1"), [id])?;
    c.execute("UPDATE transactions SET voided_at=NULL WHERE ref_type=?1 AND ref_id=?2 AND voided_at=?3 AND replaced_by IS NULL", params![rf, id, at])?;
    audit(c, "restore", table, id, "")?;
    Ok(json!({ "id": id }))
}

// ---------------------------------------------------------------- savings

pub fn savings(c: &Connection) -> R<Value> {
    let mut v = rows(c, "SELECT * FROM savings_goals WHERE deleted_at IS NULL ORDER BY id DESC", &[])?;
    for g in &mut v {
        g["saved_minor"] = json!(balance(c, "savings", g.i("id")?)?);
    }
    Ok(json!(v))
}
pub fn move_savings(c: &Connection, a: &Value) -> R<Value> {
    let id = a.i("goal_id")?;
    let g = one(c, "SELECT * FROM savings_goals WHERE id=?1 AND deleted_at IS NULL", &[&id])?;
    let cur = g.s("currency")?;
    let amt = parse_positive(&a.s("amount")?, decimals(c, &cur)?)?;
    let s = if a.s("direction")? == "withdraw" { -1 } else { 1 };
    if s < 0 && amt > balance(c, "savings", id)? {
        return Err(e("INSUFFICIENT_SAVINGS"));
    }
    let (acc, date) = (a.i("account_id")?, a.date("date")?);
    let (ac, aamt, base, ar) = account_side(c, a, acc, &cur, amt, &date, "account_amount")?;
    let t = post(c, Head { kind: "savings", date, description: g.s("name")?, notes: a.os("notes"), amount: amt, cur: cur.clone(), rf: Some(("savings", id)), ..Default::default() }, &[
        Line { ledger: ledger(c, "savings", id)?, rate: implied_rate(c, amt, &cur, base)?, cur, amt: s * amt, base: s * base },
        Line { ledger: ledger(c, "account", acc)?, cur: ac, amt: -s * aamt, base: -s * base, rate: ar },
    ])?;
    c.execute("INSERT INTO savings_movements(goal_id,transaction_id,account_id,amount_minor) VALUES(?1,?2,?3,?4)", params![id, t, acc, s * amt])?;
    Ok(json!({ "id": t }))
}

// ---------------------------------------------------------------- assets

pub fn assets(c: &Connection) -> R<Value> {
    let mut v = rows(c, "SELECT a.*, (SELECT COUNT(*) FROM attachments x WHERE x.owner_type='asset' AND x.owner_id=a.id) AS files FROM assets a WHERE deleted_at IS NULL ORDER BY sold_at IS NOT NULL, id DESC", &[])?;
    for x in &mut v {
        let id = x.i("id")?;
        x["value_minor"] = json!(balance(c, "asset", id)?);
        x["cost_minor"] = json!(scalar(c, "SELECT SUM(amount_minor) FROM v_entries WHERE owner_type='asset' AND owner_id=?1 AND kind IN('opening','asset_purchase')", &[&id])?);
    }
    Ok(json!(v))
}
pub fn save_asset(c: &Connection, a: &Value) -> R<Value> {
    if a.oi("id").is_some() {
        let mut b = a.clone();
        for k in ["currency", "date"] { b.as_object_mut().unwrap().remove(k); }
        return crate::entities::save(c, "assets", &b);
    }
    let cur = a.s("currency")?;
    let amt = parse_positive(&a.s("value")?, decimals(c, &cur)?)?;
    let date = a.date("date")?;
    let r = crate::entities::save(c, "assets", a)?;
    let id = r.i("id")?;
    let (kind, other, oc, oamt, base, or) = match a.oi("account_id") {
        Some(acc) => {
            let (ac, x, b, r) = account_side(c, a, acc, &cur, amt, &date, "account_amount")?;
            ("asset_purchase", ledger(c, "account", acc)?, ac, x, b, r)
        }
        None => {
            let r = posting_rate(c, a, &cur, &date)?;
            ("opening", ledger(c, "equity", OPENING)?, cur.clone(), amt, to_book(c, amt, &cur, r)?, r)
        }
    };
    post(c, Head { kind, date, description: a.s("name")?, amount: amt, cur: cur.clone(), rf: Some(("asset", id)), ..Default::default() }, &[
        Line { ledger: ledger(c, "asset", id)?, rate: implied_rate(c, amt, &cur, base)?, cur, amt, base },
        Line { ledger: other, cur: oc, amt: -oamt, base: -base, rate: or },
    ])?;
    Ok(r)
}
fn revalue_to(c: &Connection, id: i64, x: &Value, new: i64, date: &str) -> R<()> {
    let cur = x.s("currency")?;
    let diff = new - balance(c, "asset", id)?;
    if diff == 0 { return Ok(()); }
    let rate = rate_on(c, &cur, date)?;
    let mut base = to_book(c, diff, &cur, rate)?;
    if base == 0 { base = diff.signum(); }
    post(c, Head { kind: "valuation", date: date.into(), description: x.s("name")?, amount: diff, cur: cur.clone(), rf: Some(("asset", id)), ..Default::default() }, &[
        Line { ledger: ledger(c, "asset", id)?, cur: cur.clone(), amt: diff, base, rate },
        Line { ledger: ledger(c, "equity", VALUATION)?, cur, amt: -diff, base: -base, rate },
    ])?;
    Ok(())
}
pub fn revalue_asset(c: &Connection, a: &Value) -> R<Value> {
    let id = a.i("asset_id")?;
    let x = one(c, "SELECT * FROM assets WHERE id=?1 AND deleted_at IS NULL AND sold_at IS NULL", &[&id])?;
    let v = parse_minor(&a.s("value")?, decimals(c, &x.s("currency")?)?)?;
    if v < 0 { return Err(e("AMOUNT_POSITIVE")); }
    revalue_to(c, id, &x, v, &a.date("date")?)?;
    Ok(json!({ "id": id }))
}
/// Selling first brings the asset to its sale price, so the gain or loss is a valuation change and never income.
pub fn sell_asset(c: &Connection, a: &Value) -> R<Value> {
    let id = a.i("asset_id")?;
    let x = one(c, "SELECT * FROM assets WHERE id=?1 AND deleted_at IS NULL AND sold_at IS NULL", &[&id])?;
    let cur = x.s("currency")?;
    let amt = parse_positive(&a.s("value")?, decimals(c, &cur)?)?;
    let (acc, date) = (a.i("account_id")?, a.date("date")?);
    revalue_to(c, id, &x, amt, &date)?;
    let (ac, aamt, base, ar) = account_side(c, a, acc, &cur, amt, &date, "account_amount")?;
    post(c, Head { kind: "asset_sale", date: date.clone(), description: x.s("name")?, amount: amt, cur: cur.clone(), rf: Some(("asset", id)), ..Default::default() }, &[
        Line { ledger: ledger(c, "account", acc)?, cur: ac, amt: aamt, base, rate: ar },
        Line { ledger: ledger(c, "asset", id)?, rate: implied_rate(c, amt, &cur, base)?, cur, amt: -amt, base: -base },
    ])?;
    c.execute("UPDATE assets SET sold_at=?1 WHERE id=?2", params![date, id])?;
    Ok(json!({ "id": id }))
}

// ---------------------------------------------------------------- recurring

fn advance(c: &Connection, it: &Value) -> R<()> {
    let n = next_after(&it.s("start_date")?, &it.s("freq")?, it.i("interval")?, &it.s("next_due")?)?;
    c.execute("UPDATE recurring_items SET next_due=?1 WHERE id=?2", params![n, it.i("id")?])?;
    Ok(())
}
fn recurring_item(c: &Connection, id: i64) -> R<Value> {
    one(c, "SELECT * FROM recurring_items WHERE id=?1 AND deleted_at IS NULL AND (end_date IS NULL OR next_due<=end_date)", &[&id])
}
pub fn post_recurring(c: &Connection, id: i64, date: Option<String>) -> R<Value> {
    let it = recurring_item(c, id)?;
    let r = save_tx(c, &json!({
        "kind": it["kind"], "date": date.unwrap_or(it.s("next_due")?), "account_id": it["account_id"], "category_id": it["category_id"], "currency": it["currency"],
        "amount": plain(it.i("amount_minor")?, decimals(c, &it.s("currency")?)?), "description": it["name"], "recurring_id": id }))?;
    advance(c, &it)?;
    Ok(r)
}
pub fn skip_recurring(c: &Connection, id: i64) -> R<Value> {
    let it = recurring_item(c, id)?;
    advance(c, &it)?;
    audit(c, "skip", "recurring_items", id, &it.s("next_due")?)?;
    Ok(json!({ "id": id }))
}
/// Post everything marked automatic that has fallen due, including while the app was closed.
pub fn run_due(c: &Connection) -> R<i64> {
    let t = today();
    let mut n = 0;
    while n < 1000 {
        let ids = rows(c, "SELECT id FROM recurring_items WHERE auto_post=1 AND deleted_at IS NULL AND next_due<=?1 AND (end_date IS NULL OR next_due<=end_date) ORDER BY next_due LIMIT 50", &[&t])?;
        if ids.is_empty() { break; }
        for i in ids {
            post_recurring(c, i.i("id")?, None)?;
            n += 1;
        }
    }
    Ok(n)
}
/// Minor units as a plain decimal string.
pub fn plain(v: i64, dec: u32) -> String {
    if dec == 0 { return v.to_string(); }
    let p = 10i64.pow(dec);
    format!("{}{}.{:0w$}", if v < 0 { "-" } else { "" }, v.abs() / p, v.abs() % p, w = dec as usize)
}

/// Prove the books: every posting balances and total debits equal total credits.
pub fn verify_ledger(c: &Connection) -> R<Value> {
    let bad = scalar(c, "SELECT COUNT(*) FROM (SELECT t.id FROM transactions t LEFT JOIN transaction_entries e ON e.transaction_id=t.id GROUP BY t.id HAVING COALESCE(SUM(e.base_minor),1)<>0 OR COUNT(e.id)<2 OR MIN(t.posted)=0)", &[])?;
    let sum = scalar(c, "SELECT SUM(base_minor) FROM v_entries", &[])?;
    let ic: String = c.query_row("PRAGMA integrity_check", [], |r| r.get(0))?;
    let fk = rows(c, "PRAGMA foreign_key_check", &[])?.len();
    Ok(json!({"ok": bad == 0 && sum == 0 && ic == "ok" && fk == 0, "transactions": scalar(c, "SELECT COUNT(*) FROM transactions", &[])?, "unbalanced": bad, "difference": sum}))
}
