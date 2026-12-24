#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
use plos_core::{selfupdate, util::ed, App, Kdf, SecretStore, R};
use serde_json::{json, Value};
use std::{path::PathBuf, sync::Arc};
use tauri::{AppHandle, Manager, State, WebviewWindow};
use tauri_plugin_updater::{Update, UpdaterExt};

/// Windows Credential Manager, macOS Keychain, or the Linux Secret Service.
struct Os;
impl Os {
    fn entry(n: &str) -> R<keyring::Entry> {
        keyring::Entry::new("com.personallifeos.desktop", n).map_err(|x| ed("KEYCHAIN", x))
    }
}
impl SecretStore for Os {
    fn get(&self, n: &str) -> R<Option<String>> {
        match Self::entry(n)?.get_password() {
            Ok(s) => Ok(Some(s)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(x) => Err(ed("KEYCHAIN", x)),
        }
    }
    fn set(&self, n: &str, v: &str) -> R<()> {
        Self::entry(n)?.set_password(v).map_err(|x| ed("KEYCHAIN", x))
    }
    fn delete(&self, n: &str) -> R<()> {
        match Self::entry(n)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(x) => Err(ed("KEYCHAIN", x)),
        }
    }
}

/// The only door between the interface and the data. Runs off the main thread so the window never freezes.
#[tauri::command]
async fn engine(app: State<'_, Arc<App>>, cmd: String, args: Value) -> Result<Value, Value> {
    let app = app.inner().clone();
    tauri::async_runtime::spawn_blocking(move || app.call(&cmd, &args))
        .await
        .map_err(|x| ed("UNEXPECTED", x).json())?
        .map_err(|x| x.json())
}
#[tauri::command]
fn print_page(window: WebviewWindow) -> Result<(), String> {
    window.print().map_err(|x| x.to_string())
}

/// Address of signed releases, set by the build. Copies made without it never look for updates.
fn endpoint(app: &AppHandle) -> Option<String> {
    app.config().plugins.0.get("updater").and_then(|u| u["endpoints"][0].as_str().map(String::from))
}
/// The published source of the same repository, for a Mac without a signed release to install.
fn source(app: &AppHandle) -> Option<(String, String)> {
    let test = cfg!(debug_assertions).then(|| std::env::var("PLOS_TEST_SOURCE").ok()).flatten();
    if !cfg!(target_os = "macos") && test.is_none() {
        return None;
    }
    let base = match test {
        Some(b) => b,
        None => {
            let e = endpoint(app)?;
            let repo = e.strip_prefix("https://github.com/")?.split("/releases/").next()?.to_string();
            format!("https://raw.githubusercontent.com/{repo}/main")
        }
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
async fn update_check(app: AppHandle) -> Result<Value, Value> {
    Ok(match find_update(&app).await? {
        None => Value::Null,
        Some(Found::Signed(u)) => json!({ "version": u.version }),
        Some(Found::Source(v)) => json!({ "version": v, "build": true }),
    })
}
/// A signed release is verified, installed and started. Otherwise the source is built in the background
/// and `ready` is returned; the running application is not touched until `update_restart`.
#[tauri::command]
async fn update_install(app: AppHandle, engine: State<'_, Arc<App>>) -> Result<Value, Value> {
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
        None => return Err(ed("UPDATE_OFFLINE", "").json()),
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
fn update_restart(app: AppHandle, engine: State<'_, Arc<App>>) -> Result<(), Value> {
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

fn main() {
    tauri::Builder::default()
        // A second copy would compete for the same database; focus the first one instead.
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            app.manage(Arc::new(App::new(dir, Box::new(Os), Kdf::default())));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![engine, print_page, update_check, update_install, update_restart])
        .build(tauri::generate_context!())
        .expect("failed to start Personal Life OS")
        .run(|_, event| {
            if let tauri::RunEvent::Exit = event {
                selfupdate::cancel();
            }
        });
}
