use std::path::PathBuf;
use tauri::{AppHandle, Emitter, State};

use crate::dictation::DictationHandle;
use crate::whisper;
use crate::AppState;

const MODEL_FILENAME: &str = "ggml-small.en.bin";
const MODEL_URL: &str =
    "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.en.bin";

fn home_dir() -> PathBuf {
    std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(|_| std::env::temp_dir())
}

fn models_dir() -> PathBuf {
    home_dir().join(".reportflow").join("models")
}

pub fn model_path() -> PathBuf {
    models_dir().join(MODEL_FILENAME)
}

#[derive(serde::Serialize, Clone)]
pub struct DownloadProgress {
    pub downloaded: u64,
    pub total: u64,
    pub percent: f32,
}

#[tauri::command]
pub async fn download_whisper_model(app: AppHandle) -> Result<String, String> {
    let dir = models_dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(MODEL_FILENAME);

    if path.exists() {
        let _ = app.emit(
            "whisper-download-progress",
            DownloadProgress {
                downloaded: 0,
                total: 0,
                percent: 100.0,
            },
        );
    } else {
        let client = reqwest::Client::new();
        let response = client
            .get(MODEL_URL)
            .header("User-Agent", "ReportFlow/1.0")
            .send()
            .await
            .map_err(|e| format!("Download failed: {}", e))?;

        if !response.status().is_success() {
            return Err(format!("HTTP {}: could not download model", response.status()));
        }

        let total = response
            .headers()
            .get(reqwest::header::CONTENT_LENGTH)
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(0);

        use tokio::io::AsyncWriteExt;
        let mut file = tokio::fs::File::create(&path)
            .await
            .map_err(|e| e.to_string())?;

        let mut downloaded: u64 = 0;
        let mut last_emit = std::time::Instant::now();

        let mut stream = response;
        while let Some(chunk) = stream.chunk().await.map_err(|e| e.to_string())? {
            downloaded += chunk.len() as u64;
            file.write_all(&chunk).await.map_err(|e| e.to_string())?;

            if last_emit.elapsed().as_millis() >= 250 {
                let percent = if total > 0 {
                    (downloaded as f32 / total as f32 * 100.0).min(99.9)
                } else {
                    0.0
                };
                let _ = app.emit(
                    "whisper-download-progress",
                    DownloadProgress {
                        downloaded,
                        total,
                        percent,
                    },
                );
                last_emit = std::time::Instant::now();
            }
        }

        file.flush().await.map_err(|e| e.to_string())?;

        let _ = app.emit(
            "whisper-download-progress",
            DownloadProgress {
                downloaded,
                total: downloaded,
                percent: 100.0,
            },
        );
    }

    let model_str = path.to_string_lossy().to_string();
    whisper::ensure_worker(&model_str)?;
    Ok(model_str)
}

#[tauri::command]
pub fn whisper_model_ready() -> bool {
    if !model_path().exists() {
        return false;
    }
    #[cfg(windows)]
    {
        return crate::whisper::cli_backend::whisper_cli_ready();
    }
    #[cfg(not(windows))]
    {
        true
    }
}

#[tauri::command]
pub async fn start_dictation(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    let model = model_path();
    if !model.exists() {
        return Err("Whisper model not downloaded. Call download_whisper_model first.".to_string());
    }

    let model_str = model.to_string_lossy().to_string();
    whisper::ensure_worker(&model_str)?;

    let mut slot = state
        .dictation
        .lock()
        .map_err(|e| format!("Dictation lock poisoned: {}", e))?;

    if slot.is_some() {
        return Err("Dictation is already active".to_string());
    }

    let session = DictationHandle::start(app, model_str)?;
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
        session.stop()?;
    }
    Ok(())
}

/// Legacy one-shot transcribe — kept for compatibility; prefer start_dictation.
#[tauri::command]
pub async fn transcribe_audio(
    pcm: Vec<f32>,
    _language: Option<String>,
    prompt: Option<String>,
    _state: State<'_, AppState>,
) -> Result<String, String> {
    let model = model_path();
    if !model.exists() {
        return Err("Whisper model not downloaded. Call download_whisper_model first.".to_string());
    }

    whisper::ensure_worker(&model.to_string_lossy())?;
    tokio::task::spawn_blocking(move || whisper::transcribe(pcm, prompt))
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

    let picked = app
        .dialog()
        .file()
        .set_file_name(&filename)
        .add_filter("PDF", &["pdf"])
        .blocking_save_file();

    let Some(file_path) = picked else {
        return Ok(false);
    };

    let path = file_path
        .into_path()
        .map_err(|e| format!("Invalid save path: {}", e))?;
    std::fs::write(path, bytes).map_err(|e| e.to_string())?;
    Ok(true)
}
