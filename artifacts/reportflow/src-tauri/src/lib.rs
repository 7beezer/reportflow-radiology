mod commands;
mod db;
mod dictation;
mod medasr;
mod models;

use std::sync::{Mutex, OnceLock};
use rusqlite::Connection;

use dictation::DictationHandle;
use tauri::Manager;

pub struct AppState {
    pub db: Mutex<Connection>,
    pub dictation: Mutex<Option<DictationHandle>>,
    pub http_client: OnceLock<reqwest::Client>,
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let data_dir = dirs_data_dir();

    let conn = db::open(&data_dir).expect("Failed to open ReportFlow database");

    tauri::Builder::default()
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            // Install bundled voice model on first launch (no download required).
            if !medasr::is_model_downloaded() {
                if let Ok(resource_dir) = app.path().resource_dir() {
                    let bundled = medasr::bundled_model_dir(&resource_dir);
                    if medasr::is_dir_complete(&bundled) {
                        let _ = medasr::install_model_from(&bundled);
                    }
                }
            }
            Ok(())
        })
        .manage(AppState {
            db: Mutex::new(conn),
            dictation: Mutex::new(None),
            http_client: OnceLock::new(),
        })
        .invoke_handler(tauri::generate_handler![
            // Reports
            commands::reports::get_reports,
            commands::reports::get_report,
            commands::reports::create_report,
            commands::reports::update_report,
            commands::reports::delete_report,
            commands::reports::finalize_report,
            commands::reports::get_report_stats,
            // Templates
            commands::templates::get_templates,
            commands::templates::get_template,
            commands::templates::create_template,
            commands::templates::update_template,
            commands::templates::delete_template,
            // Settings
            commands::settings::get_settings,
            commands::settings::update_settings,
            // Images (header/signature storage)
            commands::images::save_settings_image,
            commands::images::load_settings_image,
            commands::images::delete_settings_image,
            commands::images::get_images_dir,
            // AI
            commands::ai::structure_report,
            // Voice / dictation
            commands::medasr_cmd::start_dictation,
            commands::medasr_cmd::stop_dictation,
            commands::medasr_cmd::transcribe_audio,
            commands::medasr_cmd::ensure_medasr_model,
            commands::medasr_cmd::download_medasr_model,
            commands::medasr_cmd::medasr_model_ready,
            commands::medasr_cmd::list_input_devices,
            commands::medasr_cmd::save_pdf_bytes,
        ])
        .run(tauri::generate_context!())
        .expect("error while running ReportFlow");
}

fn dirs_data_dir() -> String {
    #[cfg(target_os = "macos")]
    {
        let home = std::env::var("HOME").unwrap_or_else(|_| "/tmp".to_string());
        format!("{}/Library/Application Support/com.reportflow.radiology", home)
    }
    #[cfg(target_os = "windows")]
    {
        let appdata = std::env::var("APPDATA")
            .or_else(|_| std::env::var("USERPROFILE").map(|p| format!("{}\\AppData\\Roaming", p)))
            .unwrap_or_else(|_| std::env::temp_dir().to_string_lossy().to_string());
        format!("{}\\ReportFlow", appdata)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let home = std::env::var("HOME").unwrap_or_else(|_| "/tmp".to_string());
        let xdg = std::env::var("XDG_DATA_HOME")
            .unwrap_or_else(|_| format!("{}/.local/share", home));
        format!("{}/reportflow", xdg)
    }
}
