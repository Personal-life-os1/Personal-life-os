//! New versions of the desktop application.
use plos_core::{selfupdate, util::ed, App, R};
use serde_json::{json, Value};
use std::{path::PathBuf, sync::Arc};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_updater::{Update, UpdaterExt};

/// Address of signed releases, set by the build. Copies made without it never look for updates.
fn endpoint(app: &AppHandle) -> Option<String> {
    app.config().plugins.0.get("updater").and_then(|u| u["endpoints"][0].as_str().map(String::from))
}
/// Where the published source of this application is.
fn raw(app: &AppHandle) -> Option<String> {
    let e = endpoint(app)?;
    let repo = e.strip_prefix("https://github.com/")?.split("/releases/").next()?.to_string();
    Some(format!("https://raw.githubusercontent.com/{repo}/main"))
}
/// The published source of the same repository, for a Mac without a signed release to install.
fn source(app: &AppHandle) -> Option<(String, String)> {
    let test = cfg!(debug_assertions).then(|| std::env::var("PLOS_TEST_SOURCE").ok()).flatten();
    if !cfg!(target_os = "macos") && test.is_none() {
        return None;
    }
    let base = match test {
        Some(b) => b,
        None => raw(app)?,
    };
    Some((format!("{base}/package.json"), format!("{base}/install-mac.sh")))
}
enum Found {
    Signed(Box<Update>),
    Source(String),
}
async fn find_update(app: &AppHandle) -> Result<Option<Found>, Value> {
    if endpoint(app).is_none() {
        return Err(ed("UPDATE_OFF", "").json());
    }
    let signed = match app.updater() {
        Ok(u) => u.check().await.map_err(|x| ed("UPDATE_OFFLINE", x)),
        Err(x) => Err(ed("UPDATE_OFFLINE", x)),
    };
    if let Ok(Some(u)) = signed {
        return Ok(Some(Found::Signed(Box::new(u))));
    }
    let Some((package, _)) = source(app) else {
        return signed.map(|_| None).map_err(|x| x.json());
    };
    let current = app.package_info().version.to_string();
    blocking(move || selfupdate::check(&package, &current)).await.map(|v| v.map(Found::Source))
}
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> R<T> + Send + 'static) -> Result<T, Value> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|x| ed("UPDATE_FAILED", x).json())?.map_err(|x| x.json())
}
fn build_dir(app: &AppHandle) -> Result<PathBuf, Value> {
    app.path().app_cache_dir().map(|d| d.join("update")).map_err(|x| ed("UPDATE_FAILED", x).json())
}
/// Sends nothing but plain requests for the latest version number.
#[tauri::command]
pub async fn update_check(app: AppHandle) -> Result<Value, Value> {
    Ok(match find_update(&app).await? {
        None => Value::Null,
        Some(Found::Signed(u)) => json!({ "version": u.version }),
        Some(Found::Source(v)) => json!({ "version": v, "build": true }),
    })
}
/// A signed release is verified, installed and started. Otherwise the source is built in the background
/// and `ready` is returned; the running application is not touched until `update_restart`.
#[tauri::command]
pub async fn update_install(app: AppHandle, engine: State<'_, Arc<App>>) -> Result<Value, Value> {
    let u = match find_update(&app).await? {
        Some(Found::Signed(u)) => u,
        Some(Found::Source(_)) => {
            let (_, script) = source(&app).ok_or_else(|| ed("UPDATE_OFF", "").json())?;
            let dir = build_dir(&app)?;
            let log = selfupdate::log_path(&dir);
            let r = blocking(move || selfupdate::build(&script, &dir)).await;
            if r.as_ref().is_err_and(|x| x["code"] == "UPDATE_BUILD") && cfg!(target_os = "macos") {
                let _ = std::process::Command::new("/usr/bin/open").arg("-R").arg(log).spawn();
            }
            return r.map(|_| json!({ "ready": true }));
        }
        None => return Err(ed("UPDATE_NONE", "").json()),
    };
    let fail = |x: tauri_plugin_updater::Error| {
        eprintln!("update: {x}");
        ed("UPDATE_FAILED", x).json()
    };
    let file = u.download(|_, _| {}, || {}).await.map_err(fail)?;
    // On Windows this call ends the program itself, so close the database first there.
    if cfg!(target_os = "windows") {
        let _ = engine.call("lock", &Value::Null);
    }
    u.install(file).map_err(fail)?;
    let _ = engine.call("lock", &Value::Null);
    app.restart()
}
/// Close, replace this application with the one that was built, and open it.
#[tauri::command]
pub fn update_restart(app: AppHandle, engine: State<'_, Arc<App>>) -> Result<(), Value> {
    let bad = |x: &str| ed("UPDATE_FAILED", x).json();
    let new = build_dir(&app)?.join("ready").join(selfupdate::APP);
    let test = cfg!(debug_assertions).then(|| std::env::var("PLOS_TEST_APP").ok()).flatten().map(PathBuf::from);
    let me = std::env::current_exe().map_err(|x| bad(&x.to_string()))?;
    let installed = test.or_else(|| me.ancestors().nth(3).map(PathBuf::from)).ok_or_else(|| bad("location"))?;
    let open = if cfg!(target_os = "macos") { "/usr/bin/open" } else { "/bin/true" };
    selfupdate::swap_after_exit(&new, &installed, open).map_err(|x| x.json())?;
    let _ = engine.call("lock", &Value::Null);
    app.exit(0);
    Ok(())
}


/// Fetch the iPhone installer and open it in its own window, where its steps can be followed.
#[tauri::command]
pub async fn iphone_install(app: AppHandle) -> Result<(), Value> {
    if !cfg!(target_os = "macos") {
        return Err(ed("UPDATE_OFF", "").json());
    }
    let url = format!("{}/ios/install-iphone.sh", raw(&app).ok_or_else(|| ed("UPDATE_OFF", "").json())?);
    let dir = app.path().app_cache_dir().map_err(|x| ed("UPDATE_FAILED", x).json())?;
    blocking(move || {
        let file = selfupdate::script(&url, &dir.join("iphone.command"))?;
        std::process::Command::new("/usr/bin/open").arg(file).status()?;
        Ok(())
    }).await
}
