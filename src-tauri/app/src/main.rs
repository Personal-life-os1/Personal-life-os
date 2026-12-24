#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
use plos_core::{util::ed, App, Kdf, SecretStore, R};
use serde_json::{json, Value};
use std::sync::Arc;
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

/// Update address, set by the release workflow. Builds made without it never look for updates.
fn has_updates(app: &AppHandle) -> bool {
    app.config().plugins.0.get("updater").and_then(|u| u["endpoints"].as_array()).is_some_and(|e| !e.is_empty())
}
async fn find_update(app: &AppHandle) -> Result<Option<Update>, Value> {
    if !has_updates(app) {
        return Err(ed("UPDATE_OFF", "").json());
    }
    let bad = |x: tauri_plugin_updater::Error| ed("UPDATE_OFFLINE", x).json();
    app.updater().map_err(bad)?.check().await.map_err(bad)
}
/// Sends nothing but a plain request for the latest version file.
#[tauri::command]
async fn update_check(app: AppHandle) -> Result<Value, Value> {
    Ok(find_update(&app).await?.map_or(Value::Null, |u| json!({ "version": u.version, "notes": u.body })))
}
/// Downloads, verifies the signature against the key built into this program, installs and restarts.
#[tauri::command]
async fn update_install(app: AppHandle, engine: State<'_, Arc<App>>) -> Result<(), Value> {
    let u = find_update(&app).await?.ok_or_else(|| ed("UPDATE_OFFLINE", "").json())?;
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
        .invoke_handler(tauri::generate_handler![engine, print_page, update_check, update_install])
        .run(tauri::generate_context!())
        .expect("failed to start Personal Life OS");
}
