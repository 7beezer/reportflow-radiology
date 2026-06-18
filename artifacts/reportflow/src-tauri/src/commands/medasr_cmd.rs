use std::path::PathBuf;

use tauri::{AppHandle, Emitter, Manager, State};

use crate::dictation;
use crate::medasr;
use crate::AppState;

fn home_dir() -> PathBuf {
    std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(|_| std::env::temp_dir())
}

fn models_dir() -> PathBuf {
    home_dir().join(".reportflow").join("models")
}

pub fn model_dir() -> PathBuf {
    models_dir().join("medasr")
}

#[derive(serde::Serialize, Clone)]
pub struct DownloadProgress {
    pub downloaded: u64,
    pub total: u64,
    pub percent: f32,
}

/// Install the bundled MedASR model into the user data directory.
#[tauri::command]
pub async fn ensure_medasr_model(app: AppHandle) -> Result<String, String> {
    if medasr::is_model_downloaded() {
        let _ = app.emit(
            "medasr-download-progress",
            DownloadProgress {
                downloaded: 0,
                total: 0,
                percent: 100.0,
            },
        );
        return Ok(model_dir().to_string_lossy().to_string());
    }

    let resource_dir = app
        .path()
        .resource_dir()
        .map_err(|e| format!("Failed to resolve resource directory: {}", e))?;
    let bundled = medasr::bundled_model_dir(&resource_dir);

    if !medasr::is_dir_complete(&bundled) {
        return Err(
            "Voice model is not bundled with this build. Reinstall the application.".to_string(),
        );
    }

    let _ = app.emit(
        "medasr-download-progress",
        DownloadProgress {
            downloaded: 0,
            total: 0,
            percent: 10.0,
        },
    );

    medasr::install_model_from(&bundled)?;

    let _ = app.emit(
        "medasr-download-progress",
        DownloadProgress {
            downloaded: 0,
            total: 0,
            percent: 100.0,
        },
    );

    Ok(model_dir().to_string_lossy().to_string())
}

/// Backwards-compatible alias.
#[tauri::command]
pub async fn download_medasr_model(app: AppHandle) -> Result<String, String> {
    ensure_medasr_model(app).await
}

#[tauri::command]
pub fn medasr_model_ready() -> bool {
    medasr::is_model_downloaded()
}

/// Final transcription: takes full audio PCM (f32, 16kHz mono),
/// runs MedASR ONNX once, returns corrected transcript.
/// This is the ONLY dictation endpoint — used after STOP.
#[tauri::command]
pub async fn final_transcribe(
    pcm: Vec<f32>,
    app: AppHandle,
    _state: State<'_, AppState>,
) -> Result<String, String> {
    let model_path = model_dir().to_string_lossy().to_string();

    if medasr::is_model_downloaded() {
        // already ready
    } else {
        ensure_medasr_model(app).await?;
    }

    tokio::task::spawn_blocking(move || dictation::final_transcribe(pcm, model_path))
        .await
        .map_err(|e| e.to_string())?
}

/// Backwards-compatible alias for transcribe_audio — kept for any existing callers.
#[tauri::command]
pub async fn transcribe_audio(
    pcm: Vec<f32>,
    _language: Option<String>,
    prompt: Option<String>,
    app: AppHandle,
    _state: State<'_, AppState>,
) -> Result<String, String> {
    let model_path = model_dir().to_string_lossy().to_string();

    if !medasr::is_model_downloaded() {
        ensure_medasr_model(app).await?;
    }

    medasr::ensure_worker(&model_path)?;

    tokio::task::spawn_blocking(move || medasr::transcribe(pcm, prompt))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn save_pdf_bytes(
    app: AppHandle,
    filename: String,
    bytes: Vec<u8>,
) -> Result<bool, String> {
    use tauri_plugin_dialog::DialogExt;

    let (tx, rx) = tokio::sync::oneshot::channel::<Option<std::path::PathBuf>>();

    app.dialog()
        .file()
        .set_file_name(&filename)
        .add_filter("PDF", &["pdf"])
        .save_file(move |file_path| {
            let _ = tx.send(file_path.map(|fp| fp.into_path().ok()).flatten());
        });

    let path = rx
        .await
        .map_err(|e| format!("Dialog channel error: {}", e))?
        .ok_or_else(|| "No file path selected".to_string())?;

    std::fs::write(path, bytes).map_err(|e| e.to_string())?;
    Ok(true)
}
