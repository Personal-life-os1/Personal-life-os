//! Tasks, habits, goals, calendar, reminders and search.
use crate::{db::setting, finance, util::*};
use chrono::{Local, NaiveDateTime};
use rusqlite::{params, Connection};
use serde_json::{json, Value};

/// Complete or reopen a task. Completing a repeating task creates the next one.
pub fn toggle_task(c: &Connection, id: i64) -> R<Value> {
    let t = one(c, "SELECT * FROM tasks WHERE id=?1 AND deleted_at IS NULL", &[&id])?;
    if t["completed_at"].is_null() {
        c.execute("UPDATE tasks SET completed_at=?1 WHERE id=?2", params![now(), id])?;
        if let (Some(f), Some(due)) = (t.os("freq"), t.os("due_date")) {
            let anchor = t.os("anchor").unwrap_or(due.clone());
            let next = next_after(&anchor, &f, 1, &due.max(add_days(&today(), -1)?))?;
            c.execute("INSERT INTO tasks(title,notes,priority,category,due_date,freq,anchor,created_at,updated_at) SELECT title,notes,priority,category,?1,freq,?2,?3,?3 FROM tasks WHERE id=?4", params![next, anchor, now(), id])?;
            // The finished copy stops repeating, so reopening it cannot create duplicates.
            c.execute("UPDATE tasks SET freq=NULL WHERE id=?1", [id])?;
        }
        audit(c, "complete", "tasks", id, "")?;
    } else {
        c.execute("UPDATE tasks SET completed_at=NULL WHERE id=?1", [id])?;
        audit(c, "reopen", "tasks", id, "")?;
    }
    Ok(json!({ "id": id }))
}

pub fn goals(c: &Connection) -> R<Value> {
    let mut v = crate::entities::list(c, "goals", &json!({}))?;
    for g in v.as_array_mut().unwrap() {
        let m = rows(c, "SELECT * FROM goal_milestones WHERE goal_id=?1 ORDER BY id", &[&g.i("id")?])?;
        if !m.is_empty() {
            g["progress"] = json!(m.iter().filter(|x| !x["done_at"].is_null()).count() * 100 / m.len());
        }
        if !g["achieved_at"].is_null() { g["progress"] = json!(100); }
        g["milestones"] = json!(m);
    }
    Ok(v)
}
pub fn milestone(c: &Connection, a: &Value) -> R<Value> {
    match a.s("op")?.as_str() {
        "add" => { c.execute("INSERT INTO goal_milestones(goal_id,title,due_date) VALUES(?1,?2,?3)", params![a.i("goal_id")?, a.s("title")?, a.os("due_date")])?; }
        "toggle" => { c.execute("UPDATE goal_milestones SET done_at=CASE WHEN done_at IS NULL THEN ?1 END WHERE id=?2", params![now(), a.i("id")?])?; }
        "delete" => { c.execute("DELETE FROM goal_milestones WHERE id=?1", [a.i("id")?])?; }
        "achieve" => { c.execute("UPDATE goals SET achieved_at=CASE WHEN achieved_at IS NULL THEN ?1 END WHERE id=?2", params![now(), a.i("goal_id")?])?; }
        _ => return Err(e("INVALID_DATA")),
    }
    audit(c, &a.s("op")?, "goals", a.oi("goal_id").or(a.oi("id")).unwrap_or(0), "")?;
    Ok(json!({}))
}

pub fn habits(c: &Connection) -> R<Value> {
    let mut v = crate::entities::list(c, "habits", &json!({}))?;
    let t = today();
    for h in v.as_array_mut().unwrap() {
        let id = h.i("id")?;
        let since = add_days(&t, -370)?;
        let days: Vec<String> = rows(c, "SELECT date FROM habit_logs WHERE habit_id=?1 AND date>=?2 ORDER BY date DESC", &[&id, &since])?.iter().filter_map(|r| r.os("date")).collect();
        // A streak is still alive if today simply has not been ticked yet.
        let mut d = if days.first() == Some(&t) { t.clone() } else { add_days(&t, -1)? };
        let mut streak = 0;
        for x in &days {
            if *x == d { streak += 1; d = add_days(&d, -1)?; } else if *x < d { break; }
        }
        let count = |n: i64| -> R<usize> { let f = add_days(&t, 1 - n)?; Ok(days.iter().filter(|x| **x >= f && **x <= t).count()) };
        h["week"] = json!(count(7)?);
        h["month"] = json!(count(30)?);
        h["streak"] = json!(streak);
        h["total"] = json!(scalar(c, "SELECT COUNT(*) FROM habit_logs WHERE habit_id=?1", &[&id])?);
        h["days"] = json!(days);
    }
    Ok(v)
}
pub fn toggle_habit(c: &Connection, a: &Value) -> R<Value> {
    let (id, d) = (a.i("id")?, a.date("date")?);
    if d > today() { return Err(e("FUTURE_DATE")); }
    if c.execute("DELETE FROM habit_logs WHERE habit_id=?1 AND date=?2", params![id, d])? == 0 {
        c.execute("INSERT INTO habit_logs(habit_id,date) VALUES(?1,?2)", params![id, d])?;
    }
    Ok(json!({}))
}

/// Dated items from every module between two dates, repeating events expanded.
pub fn calendar(c: &Connection, from: &str, to: &str) -> R<Vec<Value>> {
    parse_date(from)?;
    parse_date(to)?;
    let mut out = vec![];
    for ev in rows(c, "SELECT * FROM calendar_events WHERE deleted_at IS NULL AND date<=?1", &[&to])? {
        let start = ev.s("date")?;
        let mut push = |d: &str| { let mut x = ev.clone(); x["source"] = json!("calendar_events"); x["date"] = json!(d); x["start_date"] = json!(start); out.push(x); };
        match ev.os("freq") {
            None => {
                let end = ev.os("end_date").unwrap_or(start.clone());
                let mut d = start.clone().max(from.into());
                while d <= end && d.as_str() <= to { push(&d); d = add_days(&d, 1)?; }
            }
            Some(f) => {
                let mut d = if start.as_str() >= from { start.clone() } else { next_after(&start, &f, 1, &add_days(from, -1)?)? };
                while d.as_str() <= to { push(&d); d = next_after(&start, &f, 1, &d)?; }
            }
        }
    }
    out.extend(rows(c, "SELECT 'tasks' AS source, id, title, due_date AS date, completed_at, priority FROM tasks WHERE deleted_at IS NULL AND due_date BETWEEN ?1 AND ?2", &[&from, &to])?);
    out.extend(rows(c, "SELECT 'documents' AS source, id, title, expiry_date AS date FROM documents WHERE deleted_at IS NULL AND expiry_date BETWEEN ?1 AND ?2", &[&from, &to])?);
    out.extend(rows(c, "SELECT 'goals' AS source, id, title, target_date AS date FROM goals WHERE deleted_at IS NULL AND achieved_at IS NULL AND target_date BETWEEN ?1 AND ?2", &[&from, &to])?);
    out.extend(payments(c, from, to)?);
    out.sort_by_key(|x| (x.os("date"), x.os("start_time")));
    Ok(out)
}
/// Commitments and debt instalments due in a period.
pub fn payments(c: &Connection, from: &str, to: &str) -> R<Vec<Value>> {
    let mut out = vec![];
    for r in rows(c, "SELECT * FROM recurring_items WHERE deleted_at IS NULL AND next_due<=?1", &[&to])? {
        let mut d = r.s("next_due")?;
        while d.as_str() <= to && r.os("end_date").is_none_or(|x| d <= x) {
            if d.as_str() >= from {
                out.push(json!({"source":"recurring_items","id":r["id"],"title":r["name"],"kind":r["kind"],"date":d,"amount_minor":r["amount_minor"],"currency":r["currency"]}));
            }
            d = next_after(&r.s("start_date")?, &r.s("freq")?, r.i("interval")?, &d)?;
        }
    }
    for d in finance::debts(c)?.as_array().unwrap() {
        if d.i("outstanding_minor")? == 0 { continue; }
        let kind = if d["direction"] == "owe" { "expense" } else { "income" };
        let mut push = |date: Value, amt: i64| out.push(json!({"source":"debts","id":d["id"],"title":d["counterparty"],"kind":kind,"date":date,"amount_minor":amt,"currency":d["currency"]}));
        let inst = d["installments"].as_array().unwrap();
        if inst.is_empty() {
            if let Some(x) = d.os("due_date") { if x.as_str() >= from && x.as_str() <= to { push(json!(x), d.i("outstanding_minor")?); } }
        }
        for i in inst {
            let x = i.s("due_date")?;
            if i["status"] != "paid" && x.as_str() >= from && x.as_str() <= to { push(json!(x), i.i("amount_minor")? - i.i("paid_minor")?); }
        }
    }
    out.sort_by_key(|x| x.os("date"));
    Ok(out)
}

/// Create any reminders that have become due. Each is created once. Returns the new ones.
pub fn remind(c: &Connection, budgets: &[Value]) -> R<Vec<Value>> {
    if setting(c, "reminders").as_deref() == Some("0") { return Ok(vec![]); }
    let t = today();
    let mut new = vec![];
    let mut add = |key: String, kind: &str, title: String, date: Option<String>, link: &str| -> R<()> {
        if c.execute("INSERT OR IGNORE INTO notifications(dedup_key,kind,title,date,link,created_at) VALUES(?1,?2,?3,?4,?5,?6)", params![key, kind, title, date, link, now()])? > 0 {
            new.push(json!({"id": c.last_insert_rowid(), "kind": kind, "title": title, "date": date, "link": link}));
        }
        Ok(())
    };
    for r in rows(c, "SELECT id,title,due_date FROM tasks WHERE deleted_at IS NULL AND completed_at IS NULL AND due_date<=?1", &[&t])? {
        let d = r.s("due_date")?;
        let (k, day) = if d < t { ("task_overdue", d.clone()) } else { ("task_due", d.clone()) };
        add(format!("{k}:{}:{day}", r["id"]), k, r.s("title")?, Some(d), "tasks")?;
    }
    let at = Local::now().naive_local();
    for r in calendar(c, &t, &add_days(&t, 8)?)?.iter().filter(|r| r["source"] == "calendar_events") {
        let Some(m) = r.oi("remind_minutes") else { continue };
        let time = r.os("start_time").unwrap_or("09:00".into());
        let d = r.s("date")?;
        if let Ok(s) = NaiveDateTime::parse_from_str(&format!("{d} {time}"), "%Y-%m-%d %H:%M") {
            if at >= s - chrono::Duration::minutes(m) && d >= t {
                add(format!("event:{}:{d}:{time}", r["id"]), "event", r.s("title")?, Some(format!("{d} {time}")), "calendar")?;
            }
        }
    }
    for r in payments(c, &add_days(&t, -30)?, &add_days(&t, 3)?)? {
        let d = r.s("date")?;
        let k = if d < t { "payment_overdue" } else { "payment_due" };
        add(format!("{k}:{}:{}:{d}", r.s("source")?, r["id"]), k, r.s("title")?, Some(d), if r["source"] == "debts" { "debts" } else { "commitments" })?;
    }
    for r in rows(c, "SELECT id,title,expiry_date FROM documents WHERE deleted_at IS NULL AND expiry_date<=?1", &[&add_days(&t, 60)?])? {
        let d = r.s("expiry_date")?;
        let left = (parse_date(&d)? - parse_date(&t)?).num_days();
        let (stage, k) = match left { i64::MIN..=-1 => ("expired", "document_expired"), 0..=7 => ("7", "document_expiring"), 8..=30 => ("30", "document_expiring"), _ => ("60", "document_expiring") };
        add(format!("doc:{}:{d}:{stage}", r["id"]), k, r.s("title")?, Some(d), "documents")?;
    }
    for r in rows(c, "SELECT id,title,target_date FROM goals WHERE deleted_at IS NULL AND achieved_at IS NULL AND target_date<=?1", &[&add_days(&t, 7)?])? {
        let d = r.s("target_date")?;
        add(format!("goal:{}:{d}", r["id"]), "goal_due", r.s("title")?, Some(d), "goals")?;
    }
    for b in budgets {
        if b.i("spent_minor")? > b.i("amount_minor")? {
            add(format!("budget:{}:{}", b["id"], b.s("from")?), "budget_exceeded", b.s("category")?, None, "savings")?;
        }
    }
    Ok(new)
}

pub fn search(c: &Connection, q: &str) -> R<Value> {
    let q = q.trim();
    if q.is_empty() { return Ok(json!([])); }
    let part = |t: &str, name: &str, text: &str, extra: &str, date: &str| format!("SELECT * FROM (SELECT '{t}' AS entity, id, {name} AS title, {date} AS date FROM {t} WHERE {extra} AND norm({text}) LIKE '%'||norm(?1)||'%' ORDER BY id DESC LIMIT 8)");
    let d = "deleted_at IS NULL";
    let sql = [
        part("transactions", "CASE WHEN description<>'' THEN description ELSE COALESCE(payee,kind) END", "description||' '||COALESCE(payee,'')||' '||COALESCE(notes,'')", "voided_at IS NULL", "date"),
        part("accounts", "name", "name||' '||COALESCE(institution,'')||' '||COALESCE(number,'')", d, "NULL"),
        part("debts", "counterparty", "counterparty||' '||COALESCE(notes,'')", d, "due_date"),
        part("savings_goals", "name", "name", d, "target_date"),
        part("assets", "name", "name||' '||COALESCE(serial,'')||' '||COALESCE(location,'')", d, "date"),
        part("recurring_items", "name", "name", d, "next_due"),
        part("tasks", "title", "title||' '||COALESCE(notes,'')", d, "due_date"),
        part("calendar_events", "title", "title||' '||COALESCE(location,'')||' '||COALESCE(notes,'')", d, "date"),
        part("goals", "title", "title||' '||COALESCE(notes,'')", d, "target_date"),
        part("habits", "name", "name", d, "NULL"),
        part("notes", "title", "title||' '||body_text||' '||COALESCE(tags,'')", d, "substr(updated_at,1,10)"),
        part("documents", "title", "title||' '||COALESCE(number,'')||' '||COALESCE(issuer,'')", d, "expiry_date"),
    ].join(" UNION ALL ");
    Ok(json!(rows(c, &sql, &[&q])?))
}
