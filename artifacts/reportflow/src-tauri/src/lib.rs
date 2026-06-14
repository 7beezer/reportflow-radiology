mod commands;
mod db;
mod models;

use std::sync::Mutex;
use rusqlite::Connection;

pub struct AppState {
    pub db: Mutex<Connection>,
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let data_dir = dirs_data_dir();

    let conn = db::open(&data_dir).expect("Failed to open ReportFlow database");

    tauri::Builder::default()
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState {
            db: Mutex::new(conn),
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
            // AI
            commands::ai::structure_report,
            // Whisper
            commands::whisper_cmd::transcribe_audio,
            commands::whisper_cmd::download_whisper_model,
            commands::whisper_cmd::whisper_model_ready,
        ])
        .run(tauri::generate_context!())
        .expect("error while running ReportFlow");
}

fn dirs_data_dir() -> String {
    // Use XDG_DATA_HOME or ~/.local/share on Linux, ~/Library/Application Support on macOS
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
