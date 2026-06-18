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

#[derive(serde::Serialize, Clone, Debug)]
pub struct DownloadProgress {
    pub downloaded: u64,
    pub total: u64,
    pub percent: f32,
    pub phase: &'static str,
}

#[tauri::command]
pub async fn download_medasr_model(app: AppHandle) -> Result<String, String> {
    use hf_hub::api::tokio::Api;

    let dir = model_dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;

    let model_file = onnx_model_path();
    let data_file = model_dir().join("model.onnx.data");
    let tok_file = tokens_path();
    if model_file.exists() && data_file.exists() && tok_file.exists() {
        let _ = app.emit(
            "medasr-download-progress",
            DownloadProgress {
                downloaded: 0,
                total: 0,
                percent: 100.0,
                phase: "Model already downloaded",
            },
        );
    } else {
        let api = Api::new().map_err(|e| format!("Failed to create HuggingFace API: {}", e))?;

        // Estimated file sizes (bytes): tokens.txt=~6KB, model.onnx=~3MB, model.onnx.data=~400MB
        const TOTAL_ESTIMATED: u64 = 403_000_000; // ~403 MB total
        let mut downloaded_so_far: u64 = 0;

        // Phase 1: tokens.txt (~6 KB)
        let _ = app.emit(
            "medasr-download-progress",
            DownloadProgress {
                downloaded: downloaded_so_far,
                total: TOTAL_ESTIMATED,
                percent: 0.0,
                phase: "Downloading tokens.txt...",
            },
        );
        download_with_progress(&api, "tokens.txt", &tok_file, &app).await?;
        downloaded_so_far += 6_000;

        // Phase 2: model.onnx (~3 MB)
        let _ = app.emit(
            "medasr-download-progress",
            DownloadProgress {
                downloaded: downloaded_so_far,
                total: TOTAL_ESTIMATED,
                percent: ((downloaded_so_far as f32) / TOTAL_ESTIMATED as f32) * 100.0,
                phase: "Downloading model.onnx (~3 MB)...",
            },
        );
        download_with_progress(&api, "model.onnx", &model_file, &app).await?;
        downloaded_so_far += 3_000_000;

        // Phase 3: model.onnx.data (~400 MB)
        let _ = app.emit(
            "medasr-download-progress",
            DownloadProgress {
                downloaded: downloaded_so_far,
                total: TOTAL_ESTIMATED,
                percent: ((downloaded_so_far as f32) / TOTAL_ESTIMATED as f32) * 100.0,
                phase: "Downloading model.onnx.data (~400 MB)...",
            },
        );
        download_with_progress(&api, "model.onnx.data", &data_file, &app).await?;
        downloaded_so_far = TOTAL_ESTIMATED;

        // Complete
        let _ = app.emit(
            "medasr-download-progress",
            DownloadProgress {
                downloaded: TOTAL_ESTIMATED,
                total: TOTAL_ESTIMATED,
                percent: 100.0,
                phase: "Download complete",
            },
        );
    }

    Ok(model_dir().to_string_lossy().to_string())
}

async fn download_with_progress(
    api: &hf_hub::api::tokio::Api,
    filename: &str,
    output_path: &std::path::Path,
    _app: &AppHandle,
) -> Result<(), String> {
    if output_path.exists() {
        return Ok(());
    }

    let api_repo = api.model("ysdede/medasr-onnx".to_string());

    let cached_path = api_repo
        .get(filename)
        .await
        .map_err(|e| format!("Failed to download {}: {}", filename, e))?;

    std::fs::copy(&cached_path, output_path)
        .map_err(|e| format!("Failed to copy downloaded file: {}", e))?;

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
