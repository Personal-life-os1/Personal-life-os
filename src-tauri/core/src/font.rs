//! The Arabic-script typeface. Bahij Mitra is copyrighted, so it is never shipped: the application
//! uses the copy installed on this computer, or a file the user picked.
use crate::{crypto::b64, util::*};
use serde_json::{json, Value};
use std::{fs, path::{Path, PathBuf}};

const MAX: u64 = 10 << 20;

fn is_font(b: &[u8]) -> bool {
    b.len() > 12 && matches!(&b[..4], [0, 1, 0, 0] | b"OTTO" | b"true")
}
fn is_bold(name: &str) -> bool {
    name.to_lowercase().contains("bold")
}
/// Folders where the operating system keeps installed fonts.
fn system_dirs() -> Vec<PathBuf> {
    let env = |k: &str| std::env::var_os(k).map(PathBuf::from);
    let mut v = vec![];
    if cfg!(target_os = "windows") {
        v.extend(env("WINDIR").map(|p| p.join("Fonts")));
        v.extend(env("LOCALAPPDATA").map(|p| p.join("Microsoft/Windows/Fonts")));
    } else {
        v.extend(env("HOME").into_iter().flat_map(|h| [h.join("Library/Fonts"), h.join(".local/share/fonts")]));
        v.extend(["/Library/Fonts", "/usr/share/fonts", "/usr/local/share/fonts"].map(PathBuf::from));
    }
    v
}
fn search(d: &Path, depth: u8, out: &mut Vec<PathBuf>) {
    for x in fs::read_dir(d).into_iter().flatten().flatten() {
        let (p, n) = (x.path(), x.file_name().to_string_lossy().to_lowercase());
        if p.is_dir() {
            if depth > 0 { search(&p, depth - 1, out) }
        } else if n.contains("bahij") && n.contains("mitra") && (n.ends_with(".ttf") || n.ends_with(".otf")) {
            out.push(p);
        }
    }
}
fn load(files: impl IntoIterator<Item = PathBuf>) -> Vec<Value> {
    let mut out: Vec<Value> = vec![];
    for p in files {
        let name = p.file_name().unwrap_or_default().to_string_lossy().to_string();
        let bold = is_bold(&name);
        if out.iter().any(|x| x["bold"] == bold) || fs::metadata(&p).map_or(true, |m| m.len() > MAX) { continue; }
        if let Ok(b) = fs::read(&p) {
            if is_font(&b) { out.push(json!({"name": name, "bold": bold, "data": b64(&b)})); }
        }
    }
    out
}
fn files_in(d: &Path) -> Vec<PathBuf> {
    let mut v: Vec<_> = fs::read_dir(d).into_iter().flatten().flatten().map(|x| x.path()).collect();
    v.sort();
    v
}

pub fn get(dir: &Path) -> Value { get_from(dir, &system_dirs()) }
pub fn get_from(dir: &Path, system: &[PathBuf]) -> Value {
    let own = load(files_in(&dir.join("font")));
    if !own.is_empty() { return json!({"source": "chosen", "items": own}); }
    // Then the one brought over from the paired computer.
    let mac = load(files_in(&dir.join("font-link")));
    if !mac.is_empty() { return json!({"source": "linked", "items": mac}); }
    let mut found = vec![];
    for d in system { search(d, 3, &mut found); }
    found.sort();
    let sys = load(found);
    json!({"source": if sys.is_empty() { Value::Null } else { json!("system") }, "items": sys})
}
/// Keep a copy of a font file. One regular and one bold file can be stored.
pub fn set(dir: &Path, path: &Path) -> R<Value> {
    if fs::metadata(path)?.len() > MAX { return Err(e("NOT_A_FONT")); }
    let b = fs::read(path)?;
    if !is_font(&b) { return Err(e("NOT_A_FONT")); }
    let name = path.file_name().ok_or_else(|| e("NOT_A_FONT"))?.to_string_lossy().to_string();
    let d = dir.join("font");
    fs::create_dir_all(&d)?;
    for old in files_in(&d) {
        if is_bold(&old.file_name().unwrap_or_default().to_string_lossy()) == is_bold(&name) { fs::remove_file(old)?; }
    }
    fs::write(d.join(name), b)?;
    Ok(json!({}))
}
pub fn reset(dir: &Path) -> R<Value> {
    for f in files_in(&dir.join("font")) { fs::remove_file(f)?; }
    Ok(json!({}))
}

/// The typeface of the paired computer, for this person's own phone. True if it changed.
pub fn from_link(dir: &Path, items: &Value) -> R<bool> {
    let d = dir.join("font-link");
    if items.as_array().is_none_or(Vec::is_empty) || link_mark(dir) == json!(crate::crypto::sha256_hex(items.to_string().as_bytes())) { return Ok(false); }
    let _ = fs::remove_dir_all(&d);
    fs::create_dir_all(&d)?;
    for x in items.as_array().unwrap() {
        let b = crate::crypto::unb64(&x.s("data")?)?;
        if b.len() as u64 > MAX || !is_font(&b) { continue; }
        let name = x.s("name")?.rsplit(['/', '\\']).next().unwrap_or("").to_string();
        if name.is_empty() || name.starts_with('.') { continue; }
        fs::write(d.join(name), b)?;
    }
    fs::write(dir.join("font-link.mark"), crate::crypto::sha256_hex(items.to_string().as_bytes()))?;
    Ok(true)
}
pub fn link_mark(dir: &Path) -> Value {
    json!(fs::read_to_string(dir.join("font-link.mark")).unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn finds_installed_font_and_prefers_the_chosen_one() {
        let (d, s) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let sys = [s.path().to_path_buf()];
        let ttf = [&[0u8, 1, 0, 0][..], &[7; 40]].concat();
        assert!(get_from(d.path(), &sys)["source"].is_null());
        fs::create_dir(s.path().join("Bahij")).unwrap();
        fs::write(s.path().join("Bahij/Bahij Mitra-Regular.ttf"), &ttf).unwrap();
        fs::write(s.path().join("Bahij/Bahij_Mitra-Bold.ttf"), &ttf).unwrap();
        fs::write(s.path().join("BMitra.ttf"), &ttf).unwrap(); // a different font without Pashto letters
        let g = get_from(d.path(), &sys);
        assert_eq!((g["source"].clone(), g["items"].as_array().unwrap().len()), (json!("system"), 2));
        fs::write(s.path().join("x.ttf"), b"not a font at all").unwrap();
        assert_eq!(set(d.path(), &s.path().join("x.ttf")).unwrap_err().code, "NOT_A_FONT");
        for n in ["One.ttf", "Two.ttf", "Two Bold.ttf"] { fs::write(s.path().join(n), &ttf).unwrap(); set(d.path(), &s.path().join(n)).unwrap(); }
        let g = get_from(d.path(), &sys);
        assert_eq!((g["source"].clone(), g["items"].as_array().unwrap().len()), (json!("chosen"), 2));
        reset(d.path()).unwrap();
        assert_eq!(get_from(d.path(), &sys)["source"], "system");
    }
}
