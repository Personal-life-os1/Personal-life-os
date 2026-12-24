//! Encrypted backup archives: create, verify, restore, and optional WebDAV upload.
//!
//! File layout: magic, header length, JSON header, then an authenticated stream holding a tar with
//! `db` (the SQLCipher database) and `files/<blob>` (already encrypted attachments). The header is
//! bound to the stream, so changing any byte of the file makes it fail verification.
use crate::{crypto::*, db, finance, util::*};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs::{self, File},
    io::{BufReader, BufWriter, Read, Write},
    path::{Component, Path, PathBuf},
    time::Duration,
};

const MAGIC: &[u8; 8] = b"PLOSBK1\n";
pub const EXT: &str = "plosbackup";

#[derive(Serialize, Deserialize, Clone)]
pub struct Header {
    pub created: String,
    pub kind: String,
    pub app_version: String,
    pub schema: i64,
    pub vault: Vault,
}

pub fn read_header(r: &mut impl Read) -> R<(Header, Vec<u8>)> {
    let bad = |_| e("NOT_A_BACKUP");
    let mut m = [0u8; 8];
    r.read_exact(&mut m).map_err(bad)?;
    let mut n = [0u8; 4];
    r.read_exact(&mut n).map_err(bad)?;
    let n = u32::from_be_bytes(n) as usize;
    if &m != MAGIC || n > 65536 {
        return Err(e("NOT_A_BACKUP"));
    }
    let mut h = vec![0u8; n];
    r.read_exact(&mut h).map_err(bad)?;
    Ok((serde_json::from_slice(&h).map_err(|_| e("NOT_A_BACKUP"))?, h))
}

/// Write a backup of the open database. The file only gets its final name once it is complete.
pub fn create(c: &Connection, dir: &Path, folder: &Path, master: &Key, vault: &Vault, kind: &str, version: &str) -> R<PathBuf> {
    fs::create_dir_all(folder)?;
    c.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()))?;
    let mut vault = vault.clone();
    // The password copy is useless on another computer, so it does not travel with backups.
    vault.pw_wrap.clear();
    vault.pw_salt.clear();
    vault.fails = 0;
    vault.wait_until = 0;
    let h = serde_json::to_vec(&Header { created: now(), kind: kind.into(), app_version: version.into(), schema: db::version(c)?, vault })?;
    let name = format!("PLOS-{}-{kind}-{}.{EXT}", now().replace(':', "").replace('T', "-"), hex(&random::<2>()));
    let (path, tmp) = (folder.join(&name), folder.join(format!("{name}.part")));
    let res = (|| -> R<()> {
        let mut f = BufWriter::new(File::create(&tmp)?);
        f.write_all(MAGIC)?;
        f.write_all(&(h.len() as u32).to_be_bytes())?;
        f.write_all(&h)?;
        let mut t = tar::Builder::new(EncWriter::new(f, &subkey(master, "backup"), &h)?);
        t.append_path_with_name(dir.join("life.db"), "db")?;
        for r in rows(c, "SELECT blob FROM attachments", &[])? {
            let b = r.s("blob")?;
            t.append_path_with_name(dir.join("files").join(&b), format!("files/{b}"))?;
        }
        let f = t.into_inner()?.finish()?;
        f.into_inner().map_err(|x| ed("FILE", x))?.sync_all()?;
        Ok(())
    })();
    if let Err(x) = res {
        let _ = fs::remove_file(&tmp);
        return Err(x);
    }
    fs::rename(&tmp, &path)?;
    Ok(path)
}

/// Decrypt into `out` and prove the content is complete: authentication of every byte, database
/// integrity, balanced books, and a checksum of every attached file.
pub fn unpack(path: &Path, master: &Key, out: &Path) -> R<Value> {
    let mut f = BufReader::new(File::open(path)?);
    let (h, raw) = read_header(&mut f)?;
    if h.schema > db::latest() {
        return Err(e("NEWER_DATABASE"));
    }
    if h.vault.key_id != key_id(master) {
        return Err(e("OTHER_VAULT"));
    }
    let bad = |x: std::io::Error| ed("BACKUP_DAMAGED", x);
    fs::create_dir_all(out.join("files"))?;
    let mut d = DecReader::new(f, &subkey(master, "backup"), &raw)?;
    {
        let mut t = tar::Archive::new(&mut d);
        for en in t.entries().map_err(bad)? {
            let mut en = en.map_err(bad)?;
            let p = en.path().map_err(bad)?.into_owned();
            if !p.components().all(|c| matches!(c, Component::Normal(_))) {
                return Err(e("BACKUP_DAMAGED"));
            }
            let dest = if p == Path::new("db") { out.join("life.db") } else if p.starts_with("files") { out.join(&p) } else { return Err(e("BACKUP_DAMAGED")) };
            std::io::copy(&mut en, &mut File::create(dest)?).map_err(bad)?;
        }
    }
    std::io::copy(&mut d, &mut std::io::sink()).map_err(bad)?; // reach the end marker
    let c = db::open(&out.join("life.db"), &subkey(master, "database"))?;
    let v = finance::verify_ledger(&c)?;
    if v["ok"] != true {
        return Err(ed("BACKUP_DAMAGED", v));
    }
    let files = rows(&c, "SELECT blob, sha256 FROM attachments", &[])?;
    for r in &files {
        let mut b = vec![];
        DecReader::new(File::open(out.join("files").join(r.s("blob")?))?, &subkey(master, "files"), r.s("blob")?.as_bytes())?.read_to_end(&mut b).map_err(bad)?;
        if sha256_hex(&b) != r.s("sha256")? {
            return Err(e("BACKUP_DAMAGED"));
        }
    }
    let _ = c.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()));
    Ok(json!({"ok": true, "created": h.created, "transactions": v["transactions"], "files": files.len()}))
}

/// Backups in a folder, newest first.
pub fn scan(folder: &Path) -> Vec<Value> {
    let mut v: Vec<Value> = fs::read_dir(folder).into_iter().flatten().flatten().filter_map(|x| {
        let p = x.path();
        if p.extension()? != EXT { return None; }
        let (h, _) = read_header(&mut File::open(&p).ok()?).ok()?;
        Some(json!({"path": p.to_string_lossy(), "name": x.file_name().to_string_lossy(), "size": x.metadata().ok()?.len(), "created": h.created, "kind": h.kind, "app_version": h.app_version}))
    }).collect();
    v.sort_by(|a, b| b["created"].as_str().cmp(&a["created"].as_str()).then(b["name"].as_str().cmp(&a["name"].as_str())));
    v
}

// ---------------------------------------------------------------- WebDAV

#[derive(Clone)]
pub struct Cloud { pub url: String, pub user: String, pub pass: String }

impl Cloud {
    pub fn check(url: &str) -> R<()> {
        let local = ["http://127.0.0.1", "http://localhost"].iter().any(|p| url.strip_prefix(p).is_some_and(|r| r.is_empty() || r.starts_with([':', '/'])));
        if url.starts_with("https://") || local { Ok(()) } else { Err(e("CLOUD_HTTPS")) }
    }
    fn send(&self, method: &str, name: &str, body: Vec<u8>, depth: bool) -> R<(u16, Vec<u8>)> {
        Self::check(&self.url)?;
        let ag: ureq::Agent = ureq::Agent::config_builder().http_status_as_error(false).allow_non_standard_methods(true)
            .timeout_connect(Some(Duration::from_secs(15))).timeout_global(Some(Duration::from_secs(1800))).build().into();
        let mut b = ureq::http::Request::builder().method(method).uri(format!("{}/{}", self.url.trim_end_matches('/'), name))
            .header("Authorization", format!("Basic {}", b64(format!("{}:{}", self.user, self.pass).as_bytes())));
        if depth { b = b.header("Depth", "1"); }
        let mut r = ag.run(b.body(body).map_err(|x| ed("CLOUD", x))?).map_err(|x| ed("CLOUD_OFFLINE", x))?;
        let st = r.status().as_u16();
        let out = r.body_mut().with_config().limit(20 << 30).read_to_vec().map_err(|x| ed("CLOUD_OFFLINE", x))?;
        match st {
            401 | 403 => Err(e("CLOUD_LOGIN")),
            _ => Ok((st, out)),
        }
    }
    pub fn upload(&self, path: &Path) -> R<()> {
        let name = path.file_name().unwrap().to_string_lossy().to_string();
        let body = fs::read(path)?;
        let len = body.len();
        let _ = self.send("MKCOL", "", vec![], false);
        let (st, _) = self.send("PUT", &name, body, false)?;
        if !(200..300).contains(&st) { return Err(ed("CLOUD", st)); }
        // Confirm the server really holds it before calling it done.
        if !self.list()?.contains(&name) { return Err(ed("CLOUD", format!("{name} ({len}) not listed"))); }
        Ok(())
    }
    pub fn list(&self) -> R<Vec<String>> {
        let (st, b) = self.send("PROPFIND", "", vec![], true)?;
        if st == 404 { return Ok(vec![]); }
        if !(200..300).contains(&st) { return Err(ed("CLOUD", st)); }
        let s = String::from_utf8_lossy(&b).to_string();
        let mut v: Vec<String> = s.split(['<', '>']).filter(|x| x.ends_with(&format!(".{EXT}"))).filter_map(|x| x.rsplit('/').next()).filter(|x| safe_name(x)).map(String::from).collect();
        v.sort();
        v.dedup();
        v.reverse();
        Ok(v)
    }
    pub fn download(&self, name: &str, folder: &Path) -> R<PathBuf> {
        if !safe_name(name) { return Err(e("INVALID_DATA")); }
        let (st, b) = self.send("GET", name, vec![], false)?;
        if st != 200 { return Err(ed("CLOUD", st)); }
        fs::create_dir_all(folder)?;
        let p = folder.join(name);
        fs::write(&p, b)?;
        Ok(p)
    }
}
pub fn safe_name(s: &str) -> bool {
    s.ends_with(&format!(".{EXT}")) && s.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c)) && !s.starts_with('.')
}
