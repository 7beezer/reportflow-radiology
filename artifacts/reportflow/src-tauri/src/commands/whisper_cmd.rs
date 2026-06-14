use crate::AppState;
use std::path::PathBuf;
use tauri::State;
use whisper_rs::{FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters};

/// Model filename to use (small.en = much better accuracy, ~466 MB)
const MODEL_FILENAME: &str = "ggml-small.en.bin";
const MODEL_URL: &str =
    "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.en.bin";

fn models_dir() -> PathBuf {
    // USERPROFILE = Windows, HOME = macOS/Linux, temp_dir = universal fallback
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(|_| std::env::temp_dir());
    home.join(".reportflow").join("models")
}

pub fn model_path() -> PathBuf {
    models_dir().join(MODEL_FILENAME)
}

/// Download the whisper model to ~/.reportflow/models/ if it doesn't exist.
/// Returns Ok(path) on success, Err on failure.
#[tauri::command]
pub async fn download_whisper_model() -> Result<String, String> {
    let dir = models_dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(MODEL_FILENAME);

    if path.exists() {
        return Ok(path.to_string_lossy().to_string());
    }

    // Download with reqwest (streaming to file)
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

/// Check whether the whisper model is already downloaded.
#[tauri::command]
pub fn whisper_model_ready() -> bool {
    model_path().exists()
}

/// Transcribe raw PCM audio (f32, 16 kHz, mono) using whisper.cpp.
///
/// The frontend must resample the recorded audio to 16 kHz mono
/// before calling this command.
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

    // Run whisper inference on a blocking thread (CPU-bound)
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
