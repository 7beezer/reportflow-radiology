// On Windows, whisper-rs/whisper.cpp does not compile reliably with MSVC bindgen.
// Windows builds use stub commands; the frontend falls back to Web Speech API automatically.

#[cfg(not(windows))]
use crate::AppState;
#[cfg(not(windows))]
use std::path::PathBuf;
#[cfg(not(windows))]
use tauri::State;
#[cfg(not(windows))]
use whisper_rs::{FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters};

// ── Non-Windows: full whisper.cpp implementation ──────────────────────────────

#[cfg(not(windows))]
const MODEL_FILENAME: &str = "ggml-small.en.bin";
#[cfg(not(windows))]
const MODEL_URL: &str =
    "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.en.bin";

#[cfg(not(windows))]
fn models_dir() -> PathBuf {
    let home = std::env::var("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|_| std::env::temp_dir());
    home.join(".reportflow").join("models")
}

#[cfg(not(windows))]
pub fn model_path() -> PathBuf {
    models_dir().join(MODEL_FILENAME)
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn download_whisper_model() -> Result<String, String> {
    let dir = models_dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(MODEL_FILENAME);

    if path.exists() {
        return Ok(path.to_string_lossy().to_string());
    }

    let client = reqwest::Client::new();
    let mut response = client
        .get(MODEL_URL)
        .header("User-Agent", "ReportFlow/1.0")
        .send()
        .await
        .map_err(|e| format!("Download failed: {}", e))?;

    if !response.status().is_success() {
        return Err(format!("HTTP {}: could not download model", response.status()));
    }

    use tokio::io::AsyncWriteExt;
    let mut file = tokio::fs::File::create(&path)
        .await
        .map_err(|e| e.to_string())?;

    while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
        file.write_all(&chunk).await.map_err(|e| e.to_string())?;
    }
    file.flush().await.map_err(|e| e.to_string())?;

    Ok(path.to_string_lossy().to_string())
}

#[cfg(not(windows))]
#[tauri::command]
pub fn whisper_model_ready() -> bool {
    model_path().exists()
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn transcribe_audio(
    pcm: Vec<f32>,
    language: Option<String>,
    _state: State<'_, AppState>,
) -> Result<String, String> {
    let model = model_path();
    if !model.exists() {
        return Err("Whisper model not downloaded. Call download_whisper_model first.".to_string());
    }

    let model_str = model.to_string_lossy().to_string();
    let lang = language.unwrap_or_else(|| "en".to_string());

    tokio::task::spawn_blocking(move || {
        let ctx =
            WhisperContext::new_with_params(&model_str, WhisperContextParameters::default())
                .map_err(|e| format!("Failed to load whisper model: {:?}", e))?;

        let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
        params.set_language(Some(&lang));
        params.set_print_progress(false);
        params.set_print_realtime(false);
        params.set_print_timestamps(false);
        params.set_suppress_blank(true);
        params.set_no_speech_thold(0.6);

        let mut state = ctx.create_state().map_err(|e| format!("{:?}", e))?;
        state.full(params, &pcm).map_err(|e| format!("Inference failed: {:?}", e))?;

        let num_segments = state.full_n_segments().map_err(|e| format!("{:?}", e))?;
        let mut transcript = String::new();
        for i in 0..num_segments {
            if let Ok(seg) = state.full_get_segment_text(i) {
                transcript.push_str(seg.trim());
                transcript.push(' ');
            }
        }
        Ok(transcript.trim().to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

// ── Windows stubs ─────────────────────────────────────────────────────────────
// whisper-rs does not compile on Windows MSVC. These stubs keep the Tauri
// command handler happy. The frontend whisper.ts suppresses errors per-chunk,
// so voice input silently falls through to no-op on Windows Tauri builds.
// Users should use the Web Speech API (browser mic button) on Windows.

#[cfg(windows)]
pub fn model_path() -> std::path::PathBuf {
    std::path::PathBuf::new()
}

#[cfg(windows)]
#[tauri::command]
pub async fn download_whisper_model() -> Result<String, String> {
    Err("Offline transcription is not available on Windows builds. Use the microphone button — your browser's built-in speech recognition will be used instead.".to_string())
}

#[cfg(windows)]
#[tauri::command]
pub fn whisper_model_ready() -> bool {
    false
}

#[cfg(windows)]
#[tauri::command]
pub async fn transcribe_audio(
    _pcm: Vec<f32>,
    _language: Option<String>,
    _state: tauri::State<'_, crate::AppState>,
) -> Result<String, String> {
    Err("Offline transcription is not available on Windows.".to_string())
}
