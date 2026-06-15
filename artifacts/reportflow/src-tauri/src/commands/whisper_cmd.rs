use std::path::PathBuf;
use tauri::Emitter;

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

// ── Shared: download model ────────────────────────────────────────────────────

#[tauri::command]
pub async fn download_whisper_model(app: tauri::AppHandle) -> Result<String, String> {
    let dir = models_dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(MODEL_FILENAME);

    if path.exists() {
        let _ = app.emit(
            "whisper-download-progress",
            DownloadProgress { downloaded: 0, total: 0, percent: 100.0 },
        );
        return Ok(path.to_string_lossy().to_string());
    }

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

    // Get content length for progress calculation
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

        // Emit progress at most ~4× per second to avoid flooding the frontend
        if last_emit.elapsed().as_millis() >= 250 {
            let percent = if total > 0 {
                (downloaded as f32 / total as f32 * 100.0).min(99.9)
            } else {
                0.0
            };
            let _ = app.emit(
                "whisper-download-progress",
                DownloadProgress { downloaded, total, percent },
            );
            last_emit = std::time::Instant::now();
        }
    }

    file.flush().await.map_err(|e| e.to_string())?;

    // Emit 100% when complete
    let _ = app.emit(
        "whisper-download-progress",
        DownloadProgress { downloaded, total: downloaded, percent: 100.0 },
    );

    // Windows also needs the whisper-cli.exe runtime (separate from the GGML model)
    #[cfg(windows)]
    {
        ensure_whisper_binary().await?;
    }

    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
pub fn whisper_model_ready() -> bool {
    if !model_path().exists() {
        return false;
    }
    #[cfg(windows)]
    {
        return whisper_cli_path().exists();
    }
    #[cfg(not(windows))]
    {
        true
    }
}

// ── Non-Windows: whisper-rs direct inference ──────────────────────────────────

#[cfg(not(windows))]
#[tauri::command]
pub async fn transcribe_audio(
    pcm: Vec<f32>,
    language: Option<String>,
    _state: tauri::State<'_, crate::AppState>,
) -> Result<String, String> {
    use whisper_rs::{FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters};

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

// ── Windows: subprocess via pre-built whisper-cli.exe ────────────────────────
//
// whisper-rs bindgen fails on Windows MSVC (opaque struct generation).
// Instead we download the official whisper.cpp Windows release binary and
// call it via subprocess. Audio PCM is written to a temp WAV file first.

#[cfg(windows)]
const WHISPER_BIN_URL: &str =
    "https://github.com/ggml-org/whisper.cpp/releases/download/v1.8.6/whisper-bin-x64.zip";

#[cfg(windows)]
fn bin_dir() -> PathBuf {
    home_dir().join(".reportflow").join("bin")
}

#[cfg(windows)]
fn whisper_cli_path() -> PathBuf {
    bin_dir().join("whisper-cli.exe")
}

/// Download and extract whisper-cli.exe + required DLLs from the GitHub release zip.
#[cfg(windows)]
async fn ensure_whisper_binary() -> Result<PathBuf, String> {
    let cli = whisper_cli_path();
    if cli.exists() {
        return Ok(cli);
    }

    let dir = bin_dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;

    let client = reqwest::Client::new();
    let resp = client
        .get(WHISPER_BIN_URL)
        .header("User-Agent", "ReportFlow/1.0")
        .send()
        .await
        .map_err(|e| format!("Failed to download whisper binary: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!("HTTP {}: could not download whisper binary", resp.status()));
    }

    let bytes = resp.bytes().await.map_err(|e| e.to_string())?;

    // Extract exe and DLL files from the zip
    let cursor = std::io::Cursor::new(bytes);
    let mut archive = zip::ZipArchive::new(cursor).map_err(|e| e.to_string())?;

    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
        let name = entry.name().to_string();
        let filename = std::path::Path::new(&name)
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default();

        if filename.ends_with(".exe") || filename.ends_with(".dll") {
            let outpath = dir.join(&filename);
            let mut outfile = std::fs::File::create(&outpath).map_err(|e| e.to_string())?;
            std::io::copy(&mut entry, &mut outfile).map_err(|e| e.to_string())?;
        }
    }

    if cli.exists() {
        Ok(cli)
    } else {
        Err("whisper-cli.exe not found in downloaded zip. The release format may have changed.".to_string())
    }
}

/// Write a Vec<f32> PCM buffer (16 kHz mono) to a 16-bit PCM WAV file.
#[cfg(windows)]
fn write_wav(path: &std::path::Path, pcm: &[f32]) -> std::io::Result<()> {
    use std::io::Write;

    let samples: Vec<i16> = pcm
        .iter()
        .map(|&s| (s.clamp(-1.0, 1.0) * 32767.0) as i16)
        .collect();

    let data_size = (samples.len() * 2) as u32;
    let file_size = 36 + data_size;
    let sample_rate: u32 = 16000;

    let mut f = std::fs::File::create(path)?;
    f.write_all(b"RIFF")?;
    f.write_all(&file_size.to_le_bytes())?;
    f.write_all(b"WAVE")?;
    f.write_all(b"fmt ")?;
    f.write_all(&16u32.to_le_bytes())?;
    f.write_all(&1u16.to_le_bytes())?;              // PCM
    f.write_all(&1u16.to_le_bytes())?;              // mono
    f.write_all(&sample_rate.to_le_bytes())?;
    f.write_all(&(sample_rate * 2).to_le_bytes())?; // byte rate
    f.write_all(&2u16.to_le_bytes())?;              // block align
    f.write_all(&16u16.to_le_bytes())?;             // bits per sample
    f.write_all(b"data")?;
    f.write_all(&data_size.to_le_bytes())?;
    for s in &samples {
        f.write_all(&s.to_le_bytes())?;
    }
    Ok(())
}

#[cfg(windows)]
#[tauri::command]
pub async fn transcribe_audio(
    pcm: Vec<f32>,
    language: Option<String>,
    _state: tauri::State<'_, crate::AppState>,
) -> Result<String, String> {
    let model = model_path();
    if !model.exists() {
        return Err("Whisper model not downloaded. Call download_whisper_model first.".to_string());
    }

    let cli = ensure_whisper_binary().await?;
    let lang = language.unwrap_or_else(|| "en".to_string());

    // Write PCM to a temp WAV file
    let wav_path = std::env::temp_dir()
        .join(format!("rf_audio_{}.wav", uuid::Uuid::new_v4()));
    write_wav(&wav_path, &pcm).map_err(|e| e.to_string())?;

    // Run whisper-cli.exe from its own directory so DLLs are found
    let output = tokio::process::Command::new(&cli)
        .args([
            "-m", model.to_str().unwrap_or(""),
            "-f", wav_path.to_str().unwrap_or(""),
            "-l", &lang,
            "-np",  // no progress
            "-nt",  // no timestamps
        ])
        .current_dir(cli.parent().unwrap_or(&bin_dir()))
        .output()
        .await
        .map_err(|e| format!("Failed to run whisper: {}", e))?;

    let _ = std::fs::remove_file(&wav_path);

    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr);
        return Err(format!("whisper-cli failed: {}", err));
    }

    let text = String::from_utf8_lossy(&output.stdout).trim().to_string();
    Ok(text)
}
