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
                    DownloadProgress { downloaded, total, percent },
                );
                last_emit = std::time::Instant::now();
            }
        }

        file.flush().await.map_err(|e| e.to_string())?;

        let _ = app.emit(
            "whisper-download-progress",
            DownloadProgress { downloaded, total: downloaded, percent: 100.0 },
        );
    }

    #[cfg(windows)]
    {
        ensure_whisper_binary().await?;
    }

    #[cfg(not(windows))]
    {
        ensure_whisper_worker()?;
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

// ── Non-Windows: persistent whisper worker (model loaded once) ───────────────

#[cfg(not(windows))]
struct WhisperJob {
    pcm: Vec<f32>,
    prompt: Option<String>,
    reply: std::sync::mpsc::SyncSender<Result<String, String>>,
}

#[cfg(not(windows))]
static WHISPER_TX: std::sync::OnceLock<std::sync::mpsc::Sender<WhisperJob>> =
    std::sync::OnceLock::new();

#[cfg(not(windows))]
fn ensure_whisper_worker() -> Result<(), String> {
    if WHISPER_TX.get().is_some() {
        return Ok(());
    }

    let model = model_path();
    if !model.exists() {
        return Err("Whisper model not downloaded.".to_string());
    }
    let model_str = model.to_string_lossy().to_string();

    let (tx, rx) = std::sync::mpsc::channel::<WhisperJob>();
    std::thread::Builder::new()
        .name("whisper-worker".into())
        .spawn(move || whisper_worker_loop(&model_str, rx))
        .map_err(|e| format!("Failed to start whisper worker: {}", e))?;

    WHISPER_TX
        .set(tx)
        .map_err(|_| "Whisper worker already running".to_string())?;
    Ok(())
}

#[cfg(not(windows))]
fn whisper_worker_loop(model_str: &str, rx: std::sync::mpsc::Receiver<WhisperJob>) {
    use whisper_rs::{FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters};

    let ctx = match WhisperContext::new_with_params(model_str, WhisperContextParameters::default()) {
        Ok(c) => c,
        Err(e) => {
            while let Ok(job) = rx.recv() {
                let _ = job
                    .reply
                    .send(Err(format!("Failed to load whisper model: {:?}", e)));
            }
            return;
        }
    };

    for job in rx {
        let result = (|| {
            let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
            params.set_language(Some("en"));
            params.set_print_progress(false);
            params.set_print_realtime(false);
            params.set_print_timestamps(false);
            params.set_suppress_blank(true);
            params.set_no_speech_thold(0.55);
            params.set_single_segment(true);
            if let Some(ref prompt) = job.prompt {
                if !prompt.is_empty() {
                    params.set_initial_prompt(prompt);
                }
            }

            let mut state = ctx.create_state().map_err(|e| format!("{:?}", e))?;
            state
                .full(params, &job.pcm)
                .map_err(|e| format!("Inference failed: {:?}", e))?;

            let num_segments = state.full_n_segments().map_err(|e| format!("{:?}", e))?;
            let mut transcript = String::new();
            for i in 0..num_segments {
                if let Ok(seg) = state.full_get_segment_text(i) {
                    transcript.push_str(seg.trim());
                    transcript.push(' ');
                }
            }
            Ok(transcript.trim().to_string())
        })();
        let _ = job.reply.send(result);
    }
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn transcribe_audio(
    pcm: Vec<f32>,
    language: Option<String>,
    prompt: Option<String>,
    _state: tauri::State<'_, crate::AppState>,
) -> Result<String, String> {
    let _ = language;
    if !model_path().exists() {
        return Err("Whisper model not downloaded. Call download_whisper_model first.".to_string());
    }

    ensure_whisper_worker()?;
    let tx = WHISPER_TX.get().ok_or("Whisper worker not available")?;
    let (reply_tx, reply_rx) = std::sync::mpsc::sync_channel(1);

    tx.send(WhisperJob {
        pcm,
        prompt,
        reply: reply_tx,
    })
    .map_err(|e| format!("Whisper worker channel closed: {}", e))?;

    tokio::task::spawn_blocking(move || reply_rx.recv().map_err(|e| e.to_string())?)
        .await
        .map_err(|e| e.to_string())?
}

// ── Windows: hidden subprocess via pre-built whisper-cli.exe ─────────────────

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

#[cfg(windows)]
static WINDOWS_TRANSCRIBE_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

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
        Err("whisper-cli.exe not found in downloaded zip.".to_string())
    }
}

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
    f.write_all(&1u16.to_le_bytes())?;
    f.write_all(&1u16.to_le_bytes())?;
    f.write_all(&sample_rate.to_le_bytes())?;
    f.write_all(&(sample_rate * 2).to_le_bytes())?;
    f.write_all(&2u16.to_le_bytes())?;
    f.write_all(&16u16.to_le_bytes())?;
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
    _prompt: Option<String>,
    _state: tauri::State<'_, crate::AppState>,
) -> Result<String, String> {
    const CREATE_NO_WINDOW: u32 = 0x08000000;

    let model = model_path();
    if !model.exists() {
        return Err("Whisper model not downloaded. Call download_whisper_model first.".to_string());
    }

    let cli = ensure_whisper_binary().await?;
    let lang = language.unwrap_or_else(|| "en".to_string());

    let wav_path = std::env::temp_dir()
        .join(format!("rf_audio_{}.wav", uuid::Uuid::new_v4()));
    write_wav(&wav_path, &pcm).map_err(|e| e.to_string())?;

    let _guard = WINDOWS_TRANSCRIBE_LOCK
        .lock()
        .await;

    let mut cmd = tokio::process::Command::new(&cli);
    cmd.args([
        "-m",
        model.to_str().unwrap_or(""),
        "-f",
        wav_path.to_str().unwrap_or(""),
        "-l",
        &lang,
        "-np",
        "-nt",
    ])
    .current_dir(cli.parent().unwrap_or(&bin_dir()))
    .stdout(std::process::Stdio::piped())
    .stderr(std::process::Stdio::piped());

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.as_std_mut().creation_flags(CREATE_NO_WINDOW);
    }

    let output = cmd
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
