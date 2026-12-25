//! Updating by building the published source on this computer. Used on a Mac while no signed release is available.
//! The build runs in the background into a separate folder; the installed application is only replaced on request.
use crate::util::*;
use std::{fs, path::{Path, PathBuf}, sync::Mutex};

pub const APP: &str = "Personal Life OS.app";
static BUILD: Mutex<Option<u32>> = Mutex::new(None);

/// GitHub's API serves the same file when the raw host cannot be reached.
fn addresses(url: &str) -> Vec<String> {
    let mut all = vec![url.to_string()];
    if let Some(p) = url.strip_prefix("https://raw.githubusercontent.com/") {
        if let [owner, repo, branch, file] = p.splitn(4, '/').collect::<Vec<_>>()[..] {
            all.push(format!("https://api.github.com/repos/{owner}/{repo}/contents/{file}?ref={branch}"));
        }
    }
    all
}
const RAW: &str = "application/vnd.github.raw";
/// The system's own curl trusts the certificates this computer trusts, which matters behind a filter or security program.
fn system_curl(url: &str) -> Option<String> {
    if cfg!(windows) || !url.starts_with("https://") { return None; }
    let o = std::process::Command::new("/usr/bin/curl").args(["-fsSL", "--proto", "=https", "--proto-redir", "=https", "--max-time", "15", "-H"])
        .arg(format!("Accept: {RAW}")).arg(url).stdin(std::process::Stdio::null()).output().ok()?;
    o.status.success().then(|| String::from_utf8(o.stdout).ok()).flatten()
}
fn fetch(url: &str) -> R<String> {
    let ag: ureq::Agent = ureq::Agent::config_builder().timeout_global(Some(std::time::Duration::from_secs(12))).build().into();
    let get = |u: &str| -> Result<String, ureq::Error> { ag.get(u).header("Accept", RAW).header("User-Agent", "personal-life-os").call()?.body_mut().read_to_string() };
    let all = addresses(url);
    let mut why = String::new();
    for round in 0..2 {
        if round > 0 { std::thread::sleep(std::time::Duration::from_secs(1)); }
        for u in &all {
            match get(u) { Ok(b) => return Ok(b), Err(x) => why = x.to_string() }
        }
        if let Some(b) = all.iter().find_map(|u| system_curl(u)) { return Ok(b); }
    }
    Err(ed("UPDATE_OFFLINE", why))
}
fn numbers(v: &str) -> Option<[u64; 3]> {
    let p: Vec<u64> = v.split('.').map(|x| x.parse().ok()).collect::<Option<_>>()?;
    p.try_into().ok()
}
pub fn newer(candidate: &str, current: &str) -> bool {
    matches!((numbers(candidate), numbers(current)), (Some(a), Some(b)) if a > b)
}
/// Version in the published package.json, if it is newer than this one.
pub fn check(package_url: &str, current: &str) -> R<Option<String>> {
    let v: serde_json::Value = serde_json::from_str(&fetch(package_url)?).map_err(|x| ed("UPDATE_OFFLINE", x))?;
    Ok(v["version"].as_str().filter(|v| newer(v, current)).map(String::from))
}

/// Download a published script and make it ready to run.
#[cfg(unix)]
pub fn script(url: &str, to: &Path) -> R<PathBuf> {
    use std::os::unix::fs::PermissionsExt;
    let s = fetch(url)?;
    if !s.starts_with("#!/bin/bash") { return Err(ed("UPDATE_FAILED", "script")); }
    if let Some(d) = to.parent() { fs::create_dir_all(d)?; }
    fs::write(to, s)?;
    fs::set_permissions(to, fs::Permissions::from_mode(0o700))?;
    Ok(to.into())
}
#[cfg(not(unix))]
pub fn script(_: &str, _: &Path) -> R<PathBuf> { Err(e("UPDATE_OFF")) }

/// Build into `dir` and return the finished application. Takes minutes.
#[cfg(unix)]
pub fn build(script_url: &str, dir: &Path) -> R<PathBuf> {
    use std::os::unix::process::CommandExt;
    let script = fetch(script_url)?;
    if !script.starts_with("#!/bin/bash") { return Err(ed("UPDATE_FAILED", "script")); }
    let (stage, log, file) = (dir.join("ready"), log_path(dir), dir.join("build.sh"));
    let mut child = {
        let mut b = BUILD.lock().unwrap_or_else(|p| p.into_inner());
        if b.is_some() { return Err(e("UPDATE_RUNNING")); }
        let _ = fs::remove_dir_all(dir);
        fs::create_dir_all(&stage)?;
        fs::write(&file, script)?;
        let out = fs::File::create(dir.join("output.txt"))?;
        let c = std::process::Command::new("/bin/bash").arg(&file).current_dir(dir).env("PLOS_STAGE", &stage).env("PLOS_LOG", &log)
            .stdin(std::process::Stdio::null()).stdout(out.try_clone()?).stderr(out).process_group(0).spawn()?;
        *b = Some(c.id());
        c
    };
    let st = child.wait();
    *BUILD.lock().unwrap_or_else(|p| p.into_inner()) = None;
    let app = stage.join(APP);
    if !st?.success() || !app.join("Contents").is_dir() { return Err(e("UPDATE_BUILD")); }
    Ok(app)
}
pub fn log_path(dir: &Path) -> PathBuf { dir.join("PLOS-build-log.txt") }

/// Stop an unfinished build, for when the application is closed.
#[cfg(unix)]
pub fn cancel() {
    if let Some(p) = *BUILD.lock().unwrap_or_else(|p| p.into_inner()) {
        let _ = std::process::Command::new("/bin/kill").args(["-TERM", "--", &format!("-{p}")]).status();
    }
}

/// Once this process has ended, put the new application in place of the old one and open it.
/// If anything fails, the old one is put back and opened instead.
#[cfg(unix)]
pub fn swap_after_exit(new: &Path, installed: &Path, opener: &str) -> R<()> {
    use std::os::unix::process::CommandExt;
    const SH: &str = r#"
PID=$1; NEW=$2; APP=$3; OPEN=$4; OLD="$APP.old"
for _ in $(seq 100); do kill -0 "$PID" 2>/dev/null || break; sleep 0.2; done
rm -rf "$APP.new" "$OLD"
if cp -Rp "$NEW" "$APP.new" && mv "$APP" "$OLD"; then
  if mv "$APP.new" "$APP"; then rm -rf "$OLD" "$NEW"; else mv "$OLD" "$APP"; fi
fi
rm -rf "$APP.new"
"$OPEN" "$APP""#;
    if !new.join("Contents").is_dir() || installed.extension().is_none_or(|x| x != "app") { return Err(ed("UPDATE_FAILED", "location")); }
    std::process::Command::new("/bin/bash").args(["-c", SH, "swap", &std::process::id().to_string()]).arg(new).arg(installed).arg(opener)
        .stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).process_group(0).spawn()?;
    Ok(())
}

#[cfg(not(unix))]
pub fn build(_: &str, _: &Path) -> R<PathBuf> { Err(e("UPDATE_OFF")) }
#[cfg(not(unix))]
pub fn cancel() {}
#[cfg(not(unix))]
pub fn swap_after_exit(_: &Path, _: &Path, _: &str) -> R<()> { Err(e("UPDATE_OFF")) }

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    #[test]
    fn versions() {
        assert!(newer("0.10.0", "0.9.9") && newer("1.0.0", "0.9.9"));
        for v in ["0.4.0", "0.3.9", "x", "1.0", ""] { assert!(!newer(v, "0.4.0"), "{v}"); }
    }
    #[test]
    fn second_address() {
        assert_eq!(addresses("https://raw.githubusercontent.com/o/r/main/package.json")[1], "https://api.github.com/repos/o/r/contents/package.json?ref=main");
        assert_eq!(addresses("http://127.0.0.1:9/").len(), 1);
    }
    /// Needs the internet: cargo test -- --ignored
    #[test]
    #[ignore]
    fn every_route_reaches_github() {
        let u = "https://raw.githubusercontent.com/Personal-life-os1/Personal-life-os/main/package.json";
        for a in addresses(u) { assert!(system_curl(&a).unwrap().contains("\"version\""), "{a}"); }
        assert!(fetch(&addresses(u)[1]).unwrap().contains("\"version\""));
        assert!(check(u, "0.0.1").unwrap().is_some());
    }
    fn serve(body: &'static str) -> String {
        let s = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let u = format!("http://{}/", s.server_addr());
        std::thread::spawn(move || for q in s.incoming_requests() { let _ = q.respond(tiny_http::Response::from_string(body)); });
        u
    }
    #[test]
    fn check_and_build() {
        assert_eq!(check(&serve(r#"{"version":"9.1.0"}"#), "0.4.0").unwrap().as_deref(), Some("9.1.0"));
        assert_eq!(check(&serve(r#"{"version":"0.4.0"}"#), "0.4.0").unwrap(), None);
        assert_eq!(check("http://127.0.0.1:9/", "0.4.0").unwrap_err().code, "UPDATE_OFFLINE");
        let d = tempfile::tempdir().unwrap();
        let w = d.path().join("u");
        let app = build(&serve("#!/bin/bash\necho hi > \"$PLOS_LOG\"; mkdir -p \"$PLOS_STAGE/Personal Life OS.app/Contents\""), &w).unwrap();
        assert!(app.is_dir() && log_path(&w).exists());
        assert_eq!(build(&serve("#!/bin/bash\nexit 3"), &w).unwrap_err().code, "UPDATE_BUILD");
        assert_eq!(build(&serve("<html>"), &w).unwrap_err().code, "UPDATE_FAILED");
        let f = w.join("x/iphone.command");
        assert_eq!(script(&serve("<html>"), &f).unwrap_err().code, "UPDATE_FAILED");
        assert!(std::process::Command::new(script(&serve("#!/bin/bash\nexit 0"), &f).unwrap()).status().unwrap().success());
        // closing the application stops the build and everything it started
        let (w2, u) = (w.clone(), serve("#!/bin/bash\nsleep 60 & sleep 60"));
        let t = std::thread::spawn(move || build(&u, &w2));
        std::thread::sleep(std::time::Duration::from_millis(800));
        cancel();
        assert_eq!(t.join().unwrap().unwrap_err().code, "UPDATE_BUILD");
    }
    /// The swap waits for this very process, so the waiting loop runs out (20 s) before it acts.
    #[test]
    fn swap_replaces_or_keeps() {
        let d = tempfile::tempdir().unwrap();
        let mk = |p: &str, v: &str| { let a = d.path().join(p); fs::create_dir_all(a.join("Contents")).unwrap(); fs::write(a.join("Contents/v"), v).unwrap(); a };
        let (new, old) = (mk("stage/N.app", "2"), mk("Apps/N.app", "1"));
        assert_eq!(swap_after_exit(&new, &d.path().join("Apps"), "/bin/true").unwrap_err().code, "UPDATE_FAILED");
        swap_after_exit(&new, &old, "/bin/true").unwrap();
        std::thread::sleep(std::time::Duration::from_secs(23));
        assert_eq!(fs::read_to_string(old.join("Contents/v")).unwrap(), "2");
        assert_eq!(fs::read_dir(d.path().join("Apps")).unwrap().count(), 1);
    }
}
