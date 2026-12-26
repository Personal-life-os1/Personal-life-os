use chrono::{Datelike, Duration, Local, Months, NaiveDate};
use rusqlite::{types::ValueRef, Connection, ToSql};
use serde_json::{json, Map, Value};

/// Error with a stable code. The interface translates the code; `detail` is for diagnostics.
#[derive(Debug, Clone)]
pub struct E {
    pub code: String,
    pub detail: String,
}
pub type R<T> = Result<T, E>;

pub fn e(code: &str) -> E {
    E { code: code.into(), detail: String::new() }
}
pub fn ed(code: &str, detail: impl ToString) -> E {
    E { code: code.into(), detail: detail.to_string() }
}
impl E {
    pub fn json(&self) -> Value {
        json!({"code": self.code, "detail": self.detail})
    }
}
impl From<rusqlite::Error> for E {
    fn from(x: rusqlite::Error) -> Self {
        let m = x.to_string();
        for code in ["LEDGER_UNBALANCED", "LEDGER_LOCKED", "AUDIT_LOCKED"] {
            if m.contains(code) {
                return e(code);
            }
        }
        if matches!(x, rusqlite::Error::QueryReturnedNoRows) {
            return e("NOT_FOUND");
        }
        if m.contains("constraint failed") {
            return ed("INVALID_DATA", m);
        }
        ed("DATABASE", m)
    }
}
impl From<std::io::Error> for E {
    fn from(x: std::io::Error) -> Self {
        ed("FILE", x)
    }
}
impl From<serde_json::Error> for E {
    fn from(x: serde_json::Error) -> Self {
        ed("INVALID_DATA", x)
    }
}

/// Convenience readers for command arguments.
pub trait Args {
    fn s(&self, k: &str) -> R<String>;
    fn os(&self, k: &str) -> Option<String>;
    fn i(&self, k: &str) -> R<i64>;
    fn oi(&self, k: &str) -> Option<i64>;
    fn b(&self, k: &str) -> bool;
    fn date(&self, k: &str) -> R<String>;
}
impl Args for Value {
    fn s(&self, k: &str) -> R<String> {
        self.os(k).ok_or_else(|| ed("REQUIRED", k))
    }
    /// Missing, null and blank all read as `None`.
    fn os(&self, k: &str) -> Option<String> {
        match &self[k] {
            Value::String(s) if !s.trim().is_empty() => Some(s.trim().to_string()),
            Value::Number(n) => Some(n.to_string()),
            _ => None,
        }
    }
    fn i(&self, k: &str) -> R<i64> {
        self.oi(k).ok_or_else(|| ed("REQUIRED", k))
    }
    fn oi(&self, k: &str) -> Option<i64> {
        match &self[k] {
            Value::Number(n) => n.as_i64(),
            Value::String(s) => s.trim().parse().ok(),
            Value::Bool(b) => Some(*b as i64),
            _ => None,
        }
    }
    fn b(&self, k: &str) -> bool {
        matches!(&self[k], Value::Bool(true)) || self.oi(k).unwrap_or(0) != 0
    }
    fn date(&self, k: &str) -> R<String> {
        let s = self.s(k)?;
        parse_date(&s)?;
        Ok(s)
    }
}

pub fn parse_date(s: &str) -> R<NaiveDate> {
    if s.len() != 10 {
        return Err(ed("INVALID_DATE", s));
    }
    NaiveDate::parse_from_str(s, "%Y-%m-%d").map_err(|_| ed("INVALID_DATE", s))
}
thread_local! { static CLOCK: std::cell::RefCell<Option<String>> = const { std::cell::RefCell::new(None) }; }
/// Do something as if it were `stamp`: a task ticked on the phone on Monday stays ticked on Monday.
pub fn at_time<T>(stamp: &str, f: impl FnOnce() -> T) -> T {
    struct Back;
    impl Drop for Back { fn drop(&mut self) { CLOCK.with(|c| *c.borrow_mut() = None); } }
    let _back = Back;
    if chrono::NaiveDateTime::parse_from_str(stamp, "%Y-%m-%dT%H:%M:%S").is_ok() { CLOCK.with(|c| *c.borrow_mut() = Some(stamp.into())); }
    f()
}
pub fn today() -> String {
    now()[..10].to_string()
}
pub fn now() -> String {
    CLOCK.with(|c| c.borrow().clone()).unwrap_or_else(|| Local::now().format("%Y-%m-%dT%H:%M:%S").to_string())
}
pub fn add_days(d: &str, n: i64) -> R<String> {
    Ok((parse_date(d)? + Duration::days(n)).to_string())
}

/// The n-th occurrence counted from `anchor`. Month arithmetic always starts from the anchor,
/// so a payment on the 31st goes 31 Jan, 28 Feb, 31 Mar rather than drifting to the 28th.
pub fn occurrence(anchor: &str, freq: &str, interval: i64, n: i64) -> R<String> {
    let a = parse_date(anchor)?;
    let k = interval.max(1) * n;
    let out = match freq {
        "daily" => a.checked_add_signed(Duration::days(k)),
        "weekly" => a.checked_add_signed(Duration::weeks(k)),
        "monthly" => a.checked_add_months(Months::new(k as u32)),
        "yearly" => a.checked_add_months(Months::new(12 * k as u32)),
        _ => return Err(ed("INVALID_DATA", freq)),
    };
    out.map(|d| d.to_string()).ok_or_else(|| e("INVALID_DATE"))
}

/// First occurrence strictly after `after`.
pub fn next_after(anchor: &str, freq: &str, interval: i64, after: &str) -> R<String> {
    let (a, b) = (parse_date(anchor)?, parse_date(after)?);
    let iv = interval.max(1);
    let days = (b - a).num_days().max(0);
    let months = ((b.year() - a.year()) as i64 * 12 + b.month() as i64 - a.month() as i64).max(0);
    let mut n = match freq {
        "daily" => days / iv,
        "weekly" => days / 7 / iv,
        "monthly" => months / iv,
        "yearly" => months / 12 / iv,
        _ => 0,
    };
    n = (n - 1).max(0);
    loop {
        let d = occurrence(anchor, freq, iv, n)?;
        if d.as_str() > after {
            return Ok(d);
        }
        n += 1;
    }
}

/// Run a query and return each row as a JSON object.
pub fn rows(c: &Connection, sql: &str, p: &[&dyn ToSql]) -> R<Vec<Value>> {
    let mut st = c.prepare_cached(sql)?;
    let names: Vec<String> = st.column_names().iter().map(|s| s.to_string()).collect();
    let mut rs = st.query(p)?;
    let mut out = vec![];
    while let Some(r) = rs.next()? {
        let mut m = Map::new();
        for (i, n) in names.iter().enumerate() {
            m.insert(
                n.clone(),
                match r.get_ref(i)? {
                    ValueRef::Null => Value::Null,
                    ValueRef::Integer(x) => json!(x),
                    ValueRef::Real(x) => json!(x),
                    ValueRef::Text(t) => json!(String::from_utf8_lossy(t)),
                    ValueRef::Blob(_) => Value::Null,
                },
            );
        }
        out.push(Value::Object(m));
    }
    Ok(out)
}
pub fn one(c: &Connection, sql: &str, p: &[&dyn ToSql]) -> R<Value> {
    rows(c, sql, p)?.into_iter().next().ok_or_else(|| e("NOT_FOUND"))
}
pub fn scalar(c: &Connection, sql: &str, p: &[&dyn ToSql]) -> R<i64> {
    Ok(c.query_row(sql, p, |r| r.get::<_, Option<i64>>(0))?.unwrap_or(0))
}

pub fn audit(c: &Connection, action: &str, entity: &str, id: i64, detail: &str) -> R<()> {
    c.execute(
        "INSERT INTO audit_logs(at,action,entity,entity_id,detail) VALUES(?1,?2,?3,?4,?5)",
        rusqlite::params![now(), action, entity, id, detail],
    )?;
    Ok(())
}

/// Fold case, Arabic/Persian/Pashto letter variants, diacritics and digits so search finds
/// the same word however it was typed.
pub fn norm(s: &str) -> String {
    s.chars()
        .filter(|c| !matches!(*c, '\u{064B}'..='\u{0652}' | '\u{0640}' | '\u{200c}' | '\u{200d}'))
        .map(|c| match c {
            'ي' | 'ى' | 'ې' | 'ۍ' | 'ئ' => 'ی',
            'ك' => 'ک',
            'ګ' => 'گ',
            'أ' | 'إ' | 'آ' => 'ا',
            'ة' => 'ه',
            'ؤ' => 'و',
            '٠'..='٩' => char::from(b'0' + (c as u32 - '٠' as u32) as u8),
            '۰'..='۹' => char::from(b'0' + (c as u32 - '۰' as u32) as u8),
            _ => c,
        })
        .flat_map(char::to_lowercase)
        .collect()
}
