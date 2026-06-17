use std::path::PathBuf;
use cpal::traits::{DeviceTrait, HostTrait};
use tauri::{AppHandle, Emitter, State};

use crate::dictation::DictationHandle;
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

pub fn onnx_model_path() -> PathBuf {
    model_dir().join("model.onnx")
}

pub fn tokens_path() -> PathBuf {
    model_dir().join("tokens.txt")
}

#[derive(serde::Serialize, Clone)]
pub struct DownloadProgress {
    pub downloaded: u64,
    pub total: u64,
    pub percent: f32,
}

#[tauri::command]
pub async fn download_medasr_model(app: AppHandle) -> Result<String, String> {
    use hf_hub::api::tokio::Api;

    let dir = model_dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;

    let model_file = onnx_model_path();
    let tok_file = tokens_path();
    if model_file.exists() && tok_file.exists() {
        let _ = app.emit(
            "medasr-download-progress",
            DownloadProgress {
                downloaded: 0,
                total: 0,
                percent: 100.0,
            },
        );
    } else {
        let api = Api::new().map_err(|e| format!("Failed to create HuggingFace API: {}", e))?;

        let _ = app.emit(
            "medasr-download-progress",
            DownloadProgress {
                downloaded: 0,
                total: 0,
                percent: 0.0,
            },
        );

        // Download tokens.txt
        let api_clone = api.clone();
        let tok_file_dl = tok_file.clone();
        let app_clone = app.clone();
        tokio::spawn(async move {
            let _ =
                download_with_progress(&api_clone, "tokens.txt", &tok_file_dl, &app_clone).await;
        });

        // Download model.onnx
        let api_clone2 = api.clone();
        let model_file_clone = model_file.clone();
        let app_clone2 = app.clone();
        tokio::spawn(async move {
            let _ =
                download_with_progress(&api_clone2, "model.onnx", &model_file_clone, &app_clone2)
                    .await;
        });
    }

    Ok(model_dir().to_string_lossy().to_string())
}

async fn download_with_progress(
    api: &hf_hub::api::tokio::Api,
    filename: &str,
    output_path: &std::path::Path,
    app: &AppHandle,
) -> Result<(), String> {
    if output_path.exists() {
        return Ok(());
    }

    // Use non-gated community ONNX export (Apache-2.0 license)
    let api_repo = api.model("ysdede/medasr-onnx".to_string());

    let _ = app.emit(
        "medasr-download-progress",
        DownloadProgress {
            downloaded: 0,
            total: 0,
            percent: 0.0,
        },
    );

    let cached_path = api_repo
        .get(filename)
        .await
        .map_err(|e| format!("Failed to download {}: {}", filename, e))?;

    // Copy from cache to our target location
    std::fs::copy(&cached_path, output_path)
        .map_err(|e| format!("Failed to copy downloaded file: {}", e))?;

    let _ = app.emit(
        "medasr-download-progress",
        DownloadProgress {
            downloaded: 0,
            total: 0,
            percent: 100.0,
        },
    );

    Ok(())
}

#[tauri::command]
pub fn medasr_model_ready() -> bool {
    medasr::is_model_downloaded()
}

#[tauri::command]
pub fn list_input_devices() -> Result<Vec<String>, String> {
    let host = cpal::default_host();
    let devices = host
        .input_devices()
        .map_err(|e| format!("Failed to enumerate input devices: {}", e))?;
    let names: Vec<String> = devices
        .filter_map(|d| d.name().ok())
        .collect();
    Ok(names)
}

#[tauri::command]
pub async fn start_dictation(
    app: AppHandle,
    state: State<'_, AppState>,
    device_name: Option<String>,
) -> Result<(), String> {
    if !medasr::is_model_downloaded() {
        return Err(
            "MedASR model not downloaded. Call download_medasr_model first.".to_string(),
        );
    }

    let model_path = model_dir().to_string_lossy().to_string();
    medasr::ensure_worker(&model_path)?;

    let mut slot = state
        .dictation
        .lock()
        .map_err(|e| format!("Dictation lock poisoned: {}", e))?;

    if slot.is_some() {
        return Err("Dictation is already active".to_string());
    }

    let session = DictationHandle::start(app, model_path, device_name)?;
    *slot = Some(session);
    Ok(())
}

#[tauri::command]
pub async fn stop_dictation(state: State<'_, AppState>) -> Result<(), String> {
    let session = {
        let mut slot = state
            .dictation
            .lock()
            .map_err(|e| format!("Dictation lock poisoned: {}", e))?;
        slot.take()
    };

    if let Some(session) = session {
        // Non-blocking stop — signal thread and return immediately.
        // The thread will clean up on its own.
        session.stop();
    }
    Ok(())
}

#[tauri::command]
pub async fn transcribe_audio(
    pcm: Vec<f32>,
    _language: Option<String>,
    prompt: Option<String>,
    _state: State<'_, AppState>,
) -> Result<String, String> {
    if !medasr::is_model_downloaded() {
        return Err(
            "MedASR model not downloaded. Call download_medasr_model first.".to_string(),
        );
    }

    let model_path = model_dir().to_string_lossy().to_string();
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

    let path = rx.await.map_err(|e| format!("Dialog channel error: {}", e))?
        .ok_or_else(|| "No file path selected".to_string())?;

    std::fs::write(path, bytes).map_err(|e| e.to_string())?;
    Ok(true)
}
