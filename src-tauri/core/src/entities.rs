//! Validated create/read/update/delete for records described by a fixed column list.
//! Table and column names always come from this file, never from the caller.
use crate::{finance, money, util::*};
use rusqlite::{types::Value as Sql, Connection};
use serde_json::{json, Value};

enum T { Text, Date, Time, Int, Bool, Money }
use T::*;
struct Ent {
    table: &'static str,
    cols: &'static [(&'static str, T)],
    search: &'static str,
    order: &'static str,
}
const ENTS: &[Ent] = &[
    Ent { table: "accounts", cols: &[("name", Text), ("type", Text), ("currency", Text), ("institution", Text), ("number", Text), ("notes", Text), ("archived", Bool)], search: "name", order: "id" },
    Ent { table: "categories", cols: &[("kind", Text), ("name", Text)], search: "name", order: "kind, id" },
    Ent { table: "budgets", cols: &[("category_id", Int), ("period", Text), ("currency", Text), ("amount_minor", Money), ("notes", Text)], search: "notes", order: "id" },
    Ent { table: "debts", cols: &[("direction", Text), ("counterparty", Text), ("currency", Text), ("principal_minor", Money), ("date", Date), ("due_date", Date), ("notes", Text)], search: "counterparty", order: "id" },
    Ent { table: "savings_goals", cols: &[("name", Text), ("currency", Text), ("target_minor", Money), ("target_date", Date), ("notes", Text)], search: "name", order: "id" },
    Ent { table: "assets", cols: &[("name", Text), ("type", Text), ("currency", Text), ("date", Date), ("location", Text), ("serial", Text), ("notes", Text)], search: "name", order: "id" },
    Ent { table: "recurring_items", cols: &[("kind", Text), ("name", Text), ("currency", Text), ("amount_minor", Money), ("account_id", Int), ("category_id", Int), ("freq", Text), ("interval", Int), ("start_date", Date), ("next_due", Date), ("end_date", Date), ("auto_post", Bool), ("notes", Text)], search: "name", order: "next_due" },
    Ent { table: "tasks", cols: &[("title", Text), ("notes", Text), ("priority", Int), ("category", Text), ("due_date", Date), ("freq", Text), ("anchor", Date)], search: "title||' '||COALESCE(notes,'')||' '||COALESCE(category,'')", order: "completed_at IS NOT NULL, due_date IS NULL, due_date, priority DESC, id" },
    Ent { table: "calendar_events", cols: &[("title", Text), ("type", Text), ("date", Date), ("end_date", Date), ("start_time", Time), ("end_time", Time), ("location", Text), ("notes", Text), ("remind_minutes", Int), ("freq", Text)], search: "title||' '||COALESCE(location,'')", order: "date, start_time" },
    Ent { table: "goals", cols: &[("title", Text), ("area", Text), ("horizon", Text), ("notes", Text), ("target_date", Date), ("progress", Int)], search: "title", order: "achieved_at IS NOT NULL, target_date IS NULL, target_date" },
    Ent { table: "habits", cols: &[("name", Text), ("target_per_week", Int), ("notes", Text)], search: "name", order: "id" },
    Ent { table: "notes", cols: &[("title", Text), ("body", Text), ("body_text", Text), ("category", Text), ("tags", Text), ("pinned", Bool), ("archived", Bool)], search: "title||' '||body_text||' '||COALESCE(tags,'')||' '||COALESCE(category,'')", order: "pinned DESC, updated_at DESC" },
    Ent { table: "documents", cols: &[("title", Text), ("type", Text), ("number", Text), ("issuer", Text), ("issue_date", Date), ("expiry_date", Date), ("notes", Text)], search: "title||' '||COALESCE(number,'')||' '||COALESCE(issuer,'')||' '||COALESCE(notes,'')", order: "expiry_date IS NULL, expiry_date, id" },
];
fn ent(t: &str) -> R<&'static Ent> {
    ENTS.iter().find(|x| x.table == t).ok_or_else(|| ed("INVALID_DATA", t))
}

pub fn list(c: &Connection, table: &str, a: &Value) -> R<Value> {
    let en = ent(table)?;
    let q = a.os("q").unwrap_or_default();
    let files = if table == "documents" { ", (SELECT COUNT(*) FROM attachments x WHERE x.owner_type='document' AND x.owner_id=documents.id) AS files" } else { "" };
    let del = if a.b("deleted") { "NOT NULL" } else { "NULL" };
    Ok(json!(rows(c, &format!("SELECT *{files} FROM {table} WHERE deleted_at IS {del} AND (?1='' OR norm({}) LIKE '%'||norm(?1)||'%') ORDER BY {}", en.search, en.order), &[&q])?))
}

pub fn save(c: &Connection, table: &str, a: &Value) -> R<Value> {
    let en = ent(table)?;
    let id = a.oi("id");
    let obj = a.as_object().ok_or_else(|| e("INVALID_DATA"))?;
    let (mut names, mut vals): (Vec<&str>, Vec<Sql>) = (vec![], vec![]);
    for (col, t) in en.cols {
        let key = if matches!(t, Money) { col.trim_end_matches("_minor") } else { col };
        if !obj.contains_key(key) { continue; }
        let v = match (t, a.os(key)) {
            (Bool, _) => Sql::Integer(a.b(key) as i64),
            (Int, _) => match a.oi(key) {
                Some(i) => Sql::Integer(i),
                None if a.os(key).is_some() => return Err(ed("INVALID_DATA", key)),
                None => Sql::Null,
            },
            (_, None) => Sql::Null,
            (Text, Some(s)) => Sql::Text(s),
            (Date, Some(s)) => { parse_date(&s)?; Sql::Text(s) }
            (Time, Some(s)) => {
                chrono::NaiveTime::parse_from_str(&s, "%H:%M").map_err(|_| ed("INVALID_DATA", key))?;
                Sql::Text(s)
            }
            (Money, Some(s)) => {
                let cur = match a.os("currency") {
                    Some(x) => x,
                    None => c.query_row(&format!("SELECT currency FROM {table} WHERE id=?1"), [id], |r| r.get(0))?,
                };
                Sql::Integer(money::parse_positive(&s, finance::decimals(c, &cur)?)?)
            }
        };
        // Leave blank optional columns to their database default when creating.
        if id.is_none() && v == Sql::Null { continue; }
        names.push(col);
        vals.push(v);
    }
    if table == "notes" && names.contains(&"body_text") {
        if let Some(i) = names.iter().position(|n| *n == "body_text") { if vals[i] == Sql::Null { vals[i] = Sql::Text(String::new()); } }
        if let Some(i) = names.iter().position(|n| *n == "body") { if vals[i] == Sql::Null { vals[i] = Sql::Text(String::new()); } }
    }
    let n = now();
    let id = if let Some(id) = id {
        names.push("updated_at");
        vals.push(Sql::Text(n));
        let set = names.iter().enumerate().map(|(i, x)| format!("{x}=?{}", i + 1)).collect::<Vec<_>>().join(",");
        vals.push(Sql::Integer(id));
        let k = c.execute(&format!("UPDATE {table} SET {set} WHERE id=?{} AND deleted_at IS NULL", vals.len()), rusqlite::params_from_iter(vals))?;
        if k == 0 { return Err(e("NOT_FOUND")); }
        audit(c, "update", table, id, "")?;
        id
    } else {
        for x in ["created_at", "updated_at"] { names.push(x); vals.push(Sql::Text(n.clone())); }
        let ph = (1..=vals.len()).map(|i| format!("?{i}")).collect::<Vec<_>>().join(",");
        c.execute(&format!("INSERT INTO {table}({}) VALUES({ph})", names.join(",")), rusqlite::params_from_iter(vals))?;
        let id = c.last_insert_rowid();
        audit(c, "create", table, id, "")?;
        id
    };
    Ok(json!({ "id": id }))
}

pub fn delete(c: &Connection, table: &str, id: i64) -> R<Value> {
    ent(table)?;
    if table == "categories" && scalar(c, "SELECT (SELECT COUNT(*) FROM budgets WHERE category_id=?1 AND deleted_at IS NULL)+(SELECT COUNT(*) FROM recurring_items WHERE category_id=?1 AND deleted_at IS NULL)+(SELECT COUNT(*) FROM categories WHERE id=?1 AND system_key IN('Bank fees','Loan interest','Interest income'))", &[&id])? > 0 {
        return Err(e("CATEGORY_IN_USE"));
    }
    let k = c.execute(&format!("UPDATE {table} SET deleted_at=?1 WHERE id=?2 AND deleted_at IS NULL"), (now(), id))?;
    if k == 0 { return Err(e("NOT_FOUND")); }
    audit(c, "delete", table, id, "")?;
    Ok(json!({ "id": id }))
}
pub fn restore(c: &Connection, table: &str, id: i64) -> R<Value> {
    ent(table)?;
    c.execute(&format!("UPDATE {table} SET deleted_at=NULL WHERE id=?1"), [id])?;
    audit(c, "restore", table, id, "")?;
    Ok(json!({ "id": id }))
}

pub const PURGEABLE: &[(&str, &str)] = &[("tasks", "title"), ("calendar_events", "title"), ("goals", "title"), ("habits", "name"), ("notes", "title"), ("documents", "title")];
/// Everything that can be restored, newest first.
pub fn trash(c: &Connection) -> R<Value> {
    let mut parts: Vec<String> = PURGEABLE.iter().chain(&[("accounts", "name"), ("categories", "name"), ("debts", "counterparty"), ("savings_goals", "name"), ("assets", "name"), ("recurring_items", "name")])
        .map(|(t, n)| format!("SELECT '{t}' AS entity, id, {n} AS name, deleted_at FROM {t} WHERE deleted_at IS NOT NULL")).collect();
    parts.push("SELECT 'transactions', id, description, voided_at FROM transactions t WHERE voided_at IS NOT NULL AND replaced_by IS NULL
        AND NOT EXISTS(SELECT 1 FROM debts d WHERE ref_type='debt' AND d.id=ref_id AND d.deleted_at IS NOT NULL)
        AND NOT EXISTS(SELECT 1 FROM savings_goals d WHERE ref_type='savings' AND d.id=ref_id AND d.deleted_at IS NOT NULL)
        AND NOT EXISTS(SELECT 1 FROM assets d WHERE ref_type='asset' AND d.id=ref_id AND d.deleted_at IS NOT NULL)".into());
    Ok(json!(rows(c, &format!("SELECT * FROM ({}) ORDER BY deleted_at DESC LIMIT 500", parts.join(" UNION ALL ")), &[])?))
}
/// Permanently remove deleted personal records. Financial history is kept. Returns file blobs to erase.
pub fn purge(c: &Connection) -> R<Vec<String>> {
    let blobs = rows(c, "SELECT blob FROM attachments WHERE owner_type='document' AND owner_id IN(SELECT id FROM documents WHERE deleted_at IS NOT NULL)", &[])?;
    c.execute("DELETE FROM attachments WHERE owner_type='document' AND owner_id IN(SELECT id FROM documents WHERE deleted_at IS NOT NULL)", [])?;
    let mut n = 0;
    for (t, _) in PURGEABLE {
        n += c.execute(&format!("DELETE FROM {t} WHERE deleted_at IS NOT NULL"), [])?;
    }
    audit(c, "purge", "trash", n as i64, "")?;
    blobs.iter().map(|b| b.s("blob")).collect()
}
