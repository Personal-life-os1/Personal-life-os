use crate::{crypto::{hex, Key}, util::*};
use rusqlite::{functions::FunctionFlags, Connection};
use std::path::Path;

/// Ordered migrations. Never edit one that has shipped; append a new one.
const MIGRATIONS: &[&str] = &[include_str!("schema_v1.sql"), include_str!("schema_v2.sql")];
pub fn latest() -> i64 {
    MIGRATIONS.len() as i64
}

pub fn open(path: &Path, key: &Key) -> R<Connection> {
    let c = Connection::open(path)?;
    let k = zeroize::Zeroizing::new(format!("PRAGMA key = \"x'{}'\";", hex(key.as_slice())));
    c.execute_batch(&k)?;
    c.query_row("SELECT count(*) FROM sqlite_master", [], |r| r.get::<_, i64>(0))
        .map_err(|x| ed("DATABASE_KEY", x))?;
    c.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON; PRAGMA busy_timeout=5000;")?;
    c.create_scalar_function("norm", 1, FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC, |x| {
        Ok(x.get::<Option<String>>(0)?.map(|s| norm(&s)))
    })?;
    c.set_prepared_statement_cache_capacity(128);
    Ok(c)
}
pub fn version(c: &Connection) -> R<i64> {
    Ok(c.query_row("PRAGMA user_version", [], |r| r.get(0))?)
}
pub fn migrate(c: &mut Connection) -> R<()> {
    let v = version(c)?;
    if v > latest() {
        return Err(e("NEWER_DATABASE"));
    }
    for (i, m) in MIGRATIONS.iter().enumerate().skip(v as usize) {
        let t = c.transaction()?;
        t.execute_batch(m)?;
        if i == 0 {
            seed(&t)?;
        }
        t.pragma_update(None, "user_version", i as i64 + 1)?;
        t.commit()?;
    }
    Ok(())
}

/// Reference data only (currencies and category names). No sample records are ever created.
fn seed(c: &Connection) -> R<()> {
    for (code, name, sym, dec) in [
        ("AFN", "Afghan afghani", "؋", 2), ("SAR", "Saudi riyal", "", 2), ("USD", "US dollar", "$", 2), ("EUR", "Euro", "€", 2),
        ("GBP", "British pound", "£", 2), ("AED", "UAE dirham", "", 2), ("PKR", "Pakistani rupee", "₨", 2), ("IRR", "Iranian rial", "﷼", 0),
        ("INR", "Indian rupee", "₹", 2), ("TRY", "Turkish lira", "₺", 2), ("CNY", "Chinese yuan", "¥", 2), ("QAR", "Qatari riyal", "", 2),
        ("KWD", "Kuwaiti dinar", "", 3), ("BHD", "Bahraini dinar", "", 3), ("OMR", "Omani rial", "", 3),
    ] {
        c.execute("INSERT INTO currencies(code,name,symbol,decimals) VALUES(?1,?2,?3,?4)", (code, name, sym, dec))?;
    }
    let n = now();
    for (kind, list) in [
        ("income", &["Salary", "Business", "Investments", "Gifts received", "Interest income", "Other income"][..]),
        ("expense", &["Food & groceries", "Housing", "Utilities", "Transport", "Health", "Education", "Family", "Clothing",
            "Communication", "Travel", "Entertainment", "Charity", "Bank fees", "Loan interest", "Other expenses"][..]),
    ] {
        for name in list {
            c.execute("INSERT INTO categories(kind,name,system_key,created_at,updated_at) VALUES(?1,?2,?2,?3,?3)", (kind, name, &n))?;
        }
    }
    Ok(())
}

pub fn setting(c: &Connection, k: &str) -> Option<String> {
    c.query_row("SELECT value FROM app_settings WHERE key=?1", [k], |r| r.get(0)).ok()
}
pub fn set_setting(c: &Connection, k: &str, v: &str) -> R<()> {
    c.execute("INSERT INTO app_settings(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value", (k, v))?;
    Ok(())
}
