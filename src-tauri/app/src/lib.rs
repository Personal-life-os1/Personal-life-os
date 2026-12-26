//! The shell around the engine, shared by the desktop application and the iPhone application.
use plos_core::{util::ed, App, Kdf, SecretStore, R};
use serde_json::Value;
use std::sync::Arc;
use tauri::{AppHandle, Manager, State};

#[cfg(desktop)]
mod update;

/// Windows Credential Manager, the macOS or iPhone Keychain, or the Linux Secret Service.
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
#[cfg(desktop)]
#[tauri::command]
fn print_page(window: tauri::WebviewWindow) -> Result<(), String> {
    window.print().map_err(|x| x.to_string())
}

/// A file name without any folder in it.
fn plain(name: &str) -> R<&str> {
    match name.rsplit(['/', '\\']).next().unwrap_or("") {
        "" | "." | ".." => Err(ed("INVALID_DATA", "name")),
        n => Ok(n),
    }
}
/// A private copy of a file the user picked on the phone, for the engine to read. Replaced by the next one.
fn keep_picked(dir: &std::path::Path, name: &str, data: &str) -> R<String> {
    let dir = dir.join("picked");
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir)?;
    let p = dir.join(plain(name)?);
    std::fs::write(&p, plos_core::crypto::unb64(data)?)?;
    Ok(p.to_string_lossy().into_owned())
}
#[tauri::command]
async fn phone_file(app: AppHandle, name: String, data: String) -> Result<String, Value> {
    let dir = app.path().app_cache_dir().map_err(|x| ed("UNEXPECTED", x).json())?;
    keep_picked(&dir, &name, &data).map_err(|x| x.json())
}
/// Where an exported file goes on the phone: the folder of this application in Files.
#[tauri::command]
fn phone_save(app: AppHandle, name: String) -> Result<String, Value> {
    let dir = app.path().document_dir().map_err(|x| ed("UNEXPECTED", x).json())?;
    Ok(dir.join(plain(&name).map_err(|x| x.json())?).to_string_lossy().into_owned())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let b = tauri::Builder::default();
    // A second copy would compete for the same database; focus the first one instead.
    #[cfg(desktop)]
    let b = b.plugin(tauri_plugin_single_instance::init(|app, _, _| {
        if let Some(w) = app.get_webview_window("main") {
            let _ = w.unminimize();
            let _ = w.set_focus();
        }
    }));
    #[cfg(desktop)]
    let b = b.plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![engine, print_page, phone_file, phone_save, update::update_check, update::update_install, update::update_restart, update::iphone_install]);
    #[cfg(mobile)]
    let b = b.invoke_handler(tauri::generate_handler![engine, phone_file, phone_save]);
    b.plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            let engine = App::new(dir, Box::new(Os), Kdf::default());
            // The iPhone gives the application a new folder with every version, so nothing may remember a full path.
            let engine = if cfg!(mobile) { engine.with_backups(app.path().document_dir()?.join("Backups")) } else { engine };
            let engine = Arc::new(engine);
            // The computer answers a paired iPhone. Nothing listens until one is being connected.
            #[cfg(desktop)]
            engine.serve();
            app.manage(engine);
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("failed to start Personal Life OS")
        .run(|_, event| {
            if let tauri::RunEvent::Exit = event {
                #[cfg(desktop)]
                plos_core::selfupdate::cancel();
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn picked_files_stay_in_their_folder() {
        let d = std::env::temp_dir().join(format!("plos-picked-{}", std::process::id()));
        let p = keep_picked(&d, "../../a/بېک.plosbackup", "aGk=").unwrap();
        assert_eq!(std::fs::read(&p).unwrap(), b"hi");
        assert!(p.ends_with("picked/بېک.plosbackup"));
        assert!(keep_picked(&d, "..", "aGk=").is_err());
        keep_picked(&d, "b.ttf", "aGk=").unwrap();
        assert!(!std::path::Path::new(&p).exists());
        std::fs::remove_dir_all(d).unwrap();
    }
}
