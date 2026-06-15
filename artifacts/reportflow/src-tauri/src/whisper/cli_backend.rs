use std::path::PathBuf;
use std::sync::mpsc::{self, SyncSender};
use std::sync::OnceLock;

const WHISPER_BIN_URL: &str =
    "https://github.com/ggml-org/whisper.cpp/releases/download/v1.8.6/whisper-bin-x64.zip";

struct WhisperJob {
    pcm: Vec<f32>,
    reply: SyncSender<Result<String, String>>,
}

struct WorkerState {
    cli: PathBuf,
    model: PathBuf,
}

static WHISPER_TX: OnceLock<mpsc::Sender<WhisperJob>> = OnceLock::new();

fn home_dir() -> PathBuf {
    std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(|_| std::env::temp_dir())
}

fn bin_dir() -> PathBuf {
    home_dir().join(".reportflow").join("bin")
}

fn whisper_cli_path() -> PathBuf {
    bin_dir().join("whisper-cli.exe")
}

pub fn whisper_cli_ready() -> bool {
    whisper_cli_path().exists()
}

fn ensure_whisper_binary() -> Result<PathBuf, String> {
    let cli = whisper_cli_path();
    if cli.exists() {
        return Ok(cli);
    }

    let dir = bin_dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;

    let client = reqwest::blocking::Client::new();
    let resp = client
        .get(WHISPER_BIN_URL)
        .header("User-Agent", "ReportFlow/1.0")
        .send()
        .map_err(|e| format!("Failed to download whisper binary: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!("HTTP {}: could not download whisper binary", resp.status()));
    }

    let bytes = resp.bytes().map_err(|e| e.to_string())?;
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

pub fn ensure_worker(model_path: &str) -> Result<(), String> {
    if WHISPER_TX.get().is_some() {
        return Ok(());
    }

    let cli = ensure_whisper_binary()?;
    let model = PathBuf::from(model_path);
    if !model.exists() {
        return Err("Whisper model not downloaded.".to_string());
    }

    let state = WorkerState { cli, model };
    let (tx, rx) = mpsc::channel::<WhisperJob>();
    std::thread::Builder::new()
        .name("whisper-worker".into())
        .spawn(move || worker_loop(state, rx))
        .map_err(|e| format!("Failed to start whisper worker: {}", e))?;

    WHISPER_TX
        .set(tx)
        .map_err(|_| "Whisper worker already running".to_string())
}

pub fn transcribe(pcm: Vec<f32>, _prompt: Option<String>) -> Result<String, String> {
    let tx = WHISPER_TX.get().ok_or("Whisper worker not initialized")?;
    let (reply_tx, reply_rx) = mpsc::sync_channel(1);
    tx.send(WhisperJob {
        pcm,
        reply: reply_tx,
    })
    .map_err(|e| format!("Whisper worker channel closed: {}", e))?;
    reply_rx.recv().map_err(|e| e.to_string())?
}

fn worker_loop(state: WorkerState, rx: mpsc::Receiver<WhisperJob>) {
    for job in rx {
        let result = run_cli_inference(&state, &job.pcm);
        let _ = job.reply.send(result);
    }
}

fn run_cli_inference(state: &WorkerState, pcm: &[f32]) -> Result<String, String> {
    use std::os::windows::process::CommandExt;

    const CREATE_NO_WINDOW: u32 = 0x08000000;

    let wav_path = std::env::temp_dir().join(format!("rf_audio_{}.wav", uuid::Uuid::new_v4()));
    write_wav(&wav_path, pcm).map_err(|e| e.to_string())?;

    let output = std::process::Command::new(&state.cli)
        .args([
            "-m",
            state.model.to_str().unwrap_or(""),
            "-f",
            wav_path.to_str().unwrap_or(""),
            "-l",
            "en",
            "-np",
            "-nt",
        ])
        .current_dir(state.cli.parent().unwrap_or(&bin_dir()))
        .creation_flags(CREATE_NO_WINDOW)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .output()
        .map_err(|e| format!("Failed to run whisper: {}", e))?;

    let _ = std::fs::remove_file(&wav_path);

    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr);
        return Err(format!("whisper-cli failed: {}", err));
    }

    Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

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
