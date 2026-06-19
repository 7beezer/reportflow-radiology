use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, SyncSender};
use std::sync::{Arc, Mutex, OnceLock};

use ndarray::{Array2, Array3};
use ort::session::Session;
use ort::value::TensorRef;
use rustfft::num_complex::Complex;
use rustfft::FftPlanner;

// ── Constants ─────────────────────────────────────────────────────────────────

const SAMPLE_RATE: usize = 16000;
const N_FFT: usize = 512;
const WIN_LENGTH: usize = 400;
const HOP_LENGTH: usize = 160;
const N_MELS: usize = 128;
const N_FFT_BINS: usize = N_FFT / 2 + 1; // 257
const MEL_FREQ_MIN: f64 = 125.0;
const MEL_FREQ_MAX: f64 = 7500.0;

// ── Cached DSP resources (computed once, reused every decode) ────────────────

/// Flat mel filterbank: N_MELS × N_FFT_BINS = 128 × 257 = 32,896 f32 values.
/// Stored as a single contiguous Vec for cache-friendly row-major access.
static MEL_FILTERS: OnceLock<Vec<f32>> = OnceLock::new();
/// Hann window of WIN_LENGTH samples.
static HANN_WINDOW: OnceLock<Vec<f32>> = OnceLock::new();
/// Forward FFT plan for N_FFT=512 points.
static FFT_PLAN: OnceLock<Arc<dyn rustfft::Fft<f32>>> = OnceLock::new();

fn mel_filters() -> &'static [f32] {
    MEL_FILTERS.get_or_init(|| build_mel_filterbank_flat(N_MELS, N_FFT_BINS, SAMPLE_RATE))
}

fn hann_window() -> &'static [f32] {
    HANN_WINDOW.get_or_init(|| {
        (0..WIN_LENGTH)
            .map(|i| {
                let val = std::f32::consts::PI * 2.0 * i as f32 / WIN_LENGTH as f32;
                0.5 * (1.0 - val.cos())
            })
            .collect()
    })
}

fn fft_plan() -> &'static Arc<dyn rustfft::Fft<f32>> {
    FFT_PLAN.get_or_init(|| {
        let mut planner: FftPlanner<f32> = FftPlanner::new();
        planner.plan_fft_forward(N_FFT)
    })
}

// ── Job channel ───────────────────────────────────────────────────────────────

struct MedasrJob {
    pcm: Vec<f32>,
    prompt: Option<String>,
    reply: SyncSender<Result<String, String>>,
}

static MEDASR_TX: OnceLock<mpsc::Sender<MedasrJob>> = OnceLock::new();

// ── Paths ─────────────────────────────────────────────────────────────────────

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

pub fn onnx_data_path() -> PathBuf {
    onnx_data_path_from(&model_dir())
}

const MODEL_FILES: &[&str] = &["model.onnx", "model.onnx.data", "tokens.txt"];

pub fn is_dir_complete(dir: &Path) -> bool {
    onnx_model_path_from(dir).exists()
        && onnx_data_path_from(dir).exists()
        && tokens_path_from(dir).exists()
}

fn onnx_model_path_from(dir: &Path) -> PathBuf {
    dir.join("model.onnx")
}

fn onnx_data_path_from(dir: &Path) -> PathBuf {
    dir.join("model.onnx.data")
}

fn tokens_path_from(dir: &Path) -> PathBuf {
    dir.join("tokens.txt")
}

pub fn is_model_downloaded() -> bool {
    is_dir_complete(&model_dir())
}

/// Locate the bundled model directory shipped inside the app resources.
pub fn bundled_model_dir(resource_dir: &Path) -> PathBuf {
    resource_dir.join("medasr")
}

/// Copy bundled model files into the user model directory (first-run setup).
pub fn install_model_from(source: &Path) -> Result<(), String> {
    if !is_dir_complete(source) {
        return Err(format!(
            "Bundled voice model is incomplete at {}",
            source.display()
        ));
    }

    let dest = model_dir();
    fs::create_dir_all(&dest).map_err(|e| format!("Failed to create model directory: {}", e))?;

    for name in MODEL_FILES {
        let from = source.join(name);
        let to = dest.join(name);
        if to.exists() {
            if let (Ok(src_meta), Ok(dst_meta)) = (from.metadata(), to.metadata()) {
                if src_meta.len() == dst_meta.len() {
                    continue;
                }
            }
        }
        copy_file_with_progress(&from, &to)?;
    }

    Ok(())
}

fn copy_file_with_progress(from: &Path, to: &Path) -> Result<(), String> {
    let mut src =
        fs::File::open(from).map_err(|e| format!("Failed to open {}: {}", from.display(), e))?;
    let mut dst = fs::File::create(to)
        .map_err(|e| format!("Failed to create {}: {}", to.display(), e))?;
    let mut buf = vec![0u8; 1024 * 1024];
    loop {
        let n = src
            .read(&mut buf)
            .map_err(|e| format!("Failed to read {}: {}", from.display(), e))?;
        if n == 0 {
            break;
        }
        dst.write_all(&buf[..n])
            .map_err(|e| format!("Failed to write {}: {}", to.display(), e))?;
    }
    Ok(())
}

// ── Worker lifecycle ──────────────────────────────────────────────────────────

pub fn ensure_worker(_model_path: &str) -> Result<(), String> {
    if MEDASR_TX.get().is_some() {
        return Ok(());
    }

    let (tx, rx) = mpsc::channel::<MedasrJob>();
    std::thread::Builder::new()
        .name("medasr-worker".into())
        .spawn(move || worker_loop(rx))
        .map_err(|e| format!("Failed to start medasr worker: {}", e))?;

    MEDASR_TX
        .set(tx)
        .map_err(|_| "MedASR worker already running".to_string())
}

pub fn transcribe(pcm: Vec<f32>, prompt: Option<String>) -> Result<String, String> {
    let tx = MEDASR_TX.get().ok_or("MedASR worker not initialized")?;
    let (reply_tx, reply_rx) = mpsc::sync_channel(1);
    tx.send(MedasrJob {
        pcm,
        prompt,
        reply: reply_tx,
    })
    .map_err(|e| format!("MedASR worker channel closed: {}", e))?;
    reply_rx.recv().map_err(|e| e.to_string())?
}

fn worker_loop(rx: mpsc::Receiver<MedasrJob>) {
    let model = match load_model() {
        Ok(m) => m,
        Err(e) => {
            let msg = format!("Failed to load MedASR model: {}", e);
            while let Ok(job) = rx.recv() {
                let _ = job.reply.send(Err(msg.clone()));
            }
            return;
        }
    };

    // Eagerly initialize DSP caches on the worker thread (first decode warms them)
    let _ = mel_filters();
    let _ = hann_window();
    let _ = fft_plan();

    for job in rx {
        let result = run_inference(&model, &job.pcm, job.prompt.as_deref());
        let _ = job.reply.send(result);
    }
}

// ── Model ─────────────────────────────────────────────────────────────────────

struct MedasrModel {
    session: Mutex<Session>,
    vocab: Vec<String>,
    blank_token_id: usize,
}

fn load_model() -> Result<MedasrModel, String> {
    let model_path = onnx_model_path();
    let tok_path = tokens_path();

    if !model_path.exists() {
        return Err(format!(
            "MedASR model not found at {}. Download it first.",
            model_path.display()
        ));
    }
    if !onnx_data_path().exists() {
        return Err(format!(
            "MedASR model weights not found at {}. Reinstall the application.",
            onnx_data_path().display()
        ));
    }
    if !tok_path.exists() {
        return Err(format!(
            "MedASR tokens not found at {}. Download it first.",
            tok_path.display()
        ));
    }

    let session = Session::builder()
        .map_err(|e| format!("Failed to create ORT session builder: {}", e))?
        .commit_from_file(&model_path)
        .map_err(|e| format!("Failed to load ONNX model: {}", e))?;

    let (vocab, blank_token_id) = load_tokens(&tok_path)?;

    Ok(MedasrModel {
        session: Mutex::new(session),
        vocab,
        blank_token_id,
    })
}

/// Parse tokens.txt — format: "<token> <id>" per line.
/// ID 0 is always the CTC blank token (<epsilon>).
fn load_tokens(path: &PathBuf) -> Result<(Vec<String>, usize), String> {
    let content = std::fs::read_to_string(path)
        .map_err(|e| format!("Failed to read tokens file: {}", e))?;

    let mut entries: Vec<(String, usize)> = content
        .lines()
        .filter_map(|line| {
            let line = line.trim();
            if line.is_empty() {
                return None;
            }
            let last_space = line.rfind(' ')?;
            let token = line[..last_space].to_string();
            let id: usize = line[last_space + 1..].trim().parse().ok()?;
            Some((token, id))
        })
        .collect();

    entries.sort_by_key(|(_, id)| *id);
    let max_id = entries.iter().map(|(_, id)| *id).max().unwrap_or(0);
    let mut indexed = vec![String::new(); max_id + 1];
    for (token, id) in entries {
        indexed[id] = token;
    }

    let blank_token_id = 0;
    Ok((indexed, blank_token_id))
}

// ── Log-Mel Feature Extraction (zero-alloc hot path) ─────────────────────────

/// Extract log-mel spectrogram features from mono 16kHz f32 PCM.
/// Returns (features, attention_mask) shaped for MedASR ONNX input.
///
/// Uses pre-computed cached mel filterbank, Hann window, and FFT plan.
/// Reuses a single scratch buffer across frames to minimize allocations.
#[allow(unused_assignments)]
fn extract_log_mel_features(
    pcm: &[f32],
) -> Result<(Array3<f32>, Array2<i32>), String> {
    if pcm.is_empty() {
        return Err("Empty audio".to_string());
    }

    // 1. Pad audio if shorter than window (zero-copy on normal path)
    let pad_buf: Option<Vec<f32>>;
    let audio: &[f32] = if pcm.len() < WIN_LENGTH {
        let mut buf = vec![0.0f32; WIN_LENGTH];
        buf[..pcm.len()].copy_from_slice(pcm);
        pad_buf = Some(buf);
        pad_buf.as_deref().unwrap()
    } else {
        pad_buf = None;
        pcm
    };

    // 2. Framing
    let n_frames = if audio.len() >= WIN_LENGTH {
        (audio.len() - WIN_LENGTH) / HOP_LENGTH + 1
    } else {
        0
    };
    if n_frames == 0 {
        return Err("Audio too short for feature extraction".to_string());
    }

    // 3. Get cached DSP resources
    let window = hann_window();
    let filters = mel_filters();
    let fft = fft_plan();

    // 4. Pre-allocate scratch buffers
    let mut fft_buffer = vec![Complex { re: 0.0f32, im: 0.0f32 }; N_FFT];
    let mut power = vec![0.0f32; N_FFT_BINS];

    // 5. Build features directly into ndarray (avoids intermediate Vec<Vec<f32>>)
    let mut features = Array3::<f32>::zeros((1, n_frames, N_MELS));

    for frame_idx in 0..n_frames {
        let start = frame_idx * HOP_LENGTH;

        // Fill FFT buffer: windowed signal + zero pad to N_FFT
        for i in 0..WIN_LENGTH {
            fft_buffer[i] = Complex {
                re: audio[start + i] * window[i],
                im: 0.0,
            };
        }
        for i in WIN_LENGTH..N_FFT {
            fft_buffer[i] = Complex { re: 0.0, im: 0.0 };
        }

        // Forward FFT
        fft.process(&mut fft_buffer);

        // Power spectrum |FFT|^2
        for k in 0..N_FFT_BINS {
            let c = &fft_buffer[k];
            power[k] = c.re * c.re + c.im * c.im;
        }

        // Apply mel filterbank: flat row-major access filters[m * N_FFT_BINS + k]
        for m in 0..N_MELS {
            let filter_offset = m * N_FFT_BINS;
            let mut val = 0.0f32;
            for k in 0..N_FFT_BINS {
                val += power[k] * filters[filter_offset + k];
            }
            features[[0, frame_idx, m]] = (val.max(1e-5)).ln();
        }
    }

    let attention_mask = Array2::from_elem((1, n_frames), 1i32);

    Ok((features, attention_mask))
}

/// Build a flat triangular mel filterbank matrix.
/// Returns Vec<f32> of size N_MELS × N_FFT_BINS, row-major.
fn build_mel_filterbank_flat(
    n_mels: usize,
    n_fft_bins: usize,
    sample_rate: usize,
) -> Vec<f32> {
    let hz_to_mel = |hz: f64| -> f64 { 1127.0 * (1.0 + hz / 700.0).ln() };
    let mel_to_hz = |mel: f64| -> f64 { 700.0 * ((mel / 1127.0).exp() - 1.0) };

    let mel_min = hz_to_mel(MEL_FREQ_MIN);
    let mel_max = hz_to_mel(MEL_FREQ_MAX);

    let mel_points: Vec<f64> = (0..=n_mels + 1)
        .map(|i| mel_min + (mel_max - mel_min) * i as f64 / (n_mels + 1) as f64)
        .map(|m| mel_to_hz(m))
        .collect();

    let bin_points: Vec<usize> = mel_points
        .iter()
        .map(|&f| ((f * N_FFT as f64 / sample_rate as f64).round() as usize).min(n_fft_bins - 1))
        .collect();

    let mut filters = vec![0.0f32; n_mels * n_fft_bins];

    for m in 0..n_mels {
        let left = bin_points[m];
        let center = bin_points[m + 1];
        let right = bin_points[m + 2];
        let row_offset = m * n_fft_bins;

        for k in left..center {
            if center > left {
                filters[row_offset + k] =
                    ((k as f64 - left as f64) / (center as f64 - left as f64)) as f32;
            }
        }
        for k in center..=right {
            if right > center {
                filters[row_offset + k] =
                    ((right as f64 - k as f64) / (right as f64 - center as f64)) as f32;
            }
        }
    }

    filters
}

// ── Inference & CTC Decode ────────────────────────────────────────────────────

fn run_inference(
    model: &MedasrModel,
    pcm: &[f32],
    _prompt: Option<&str>,
) -> Result<String, String> {
    // 1. Extract log-mel features
    let (features, attention_mask) = extract_log_mel_features(pcm)?;

    // 2. Run ONNX inference with named inputs
    let mut session = model
        .session
        .lock()
        .map_err(|e| format!("Session lock poisoned: {}", e))?;

    let outputs = session
        .run(ort::inputs![
            "input_features" => TensorRef::from_array_view(&features)
                .map_err(|e| format!("Failed to create input tensor: {}", e))?,
            "attention_mask" => TensorRef::from_array_view(&attention_mask)
                .map_err(|e| format!("Failed to create mask tensor: {}", e))?
        ])
        .map_err(|e| format!("Inference failed: {}", e))?;

    // 3. Extract logits: shape [1, frames, vocab_size]
    let (shape, data) = outputs[0]
        .try_extract_tensor::<f32>()
        .map_err(|e| format!("Failed to extract output: {}", e))?;

    let dims = &*shape;
    if dims.len() != 3 {
        return Err(format!("Unexpected output shape: {:?}", dims));
    }
    let time_steps = dims[1] as usize;
    let vocab_size = dims[2] as usize;

    // 4. CTC greedy decode
    let text = ctc_greedy_decode(data, time_steps, vocab_size, &model.vocab, model.blank_token_id);
    Ok(text)
}

/// CTC greedy decode: argmax → collapse repeats → drop blank → map tokens → clean up.
fn ctc_greedy_decode(
    logits: &[f32],
    time_steps: usize,
    vocab_size: usize,
    vocab: &[String],
    blank_id: usize,
) -> String {
    let mut result = String::new();
    let mut last_token_id = usize::MAX;

    for t in 0..time_steps {
        let offset = t * vocab_size;

        // Find token with highest logit (chunked for better cache locality)
        let mut best_id = 0;
        let mut best_val = f32::NEG_INFINITY;
        for v in 0..vocab_size {
            let val = logits[offset + v];
            if val > best_val {
                best_val = val;
                best_id = v;
            }
        }

        // Skip blank, special, and repeated tokens
        if best_id != blank_id && best_id != last_token_id {
            if best_id < vocab.len() {
                let token = &vocab[best_id];
                if should_skip_token(token) {
                    last_token_id = best_id;
                    continue;
                }
                if let Some(word) = decode_piece(token) {
                    let punct_word = match word {
                        "period" => ".",
                        "comma" => ",",
                        "colon" => ":",
                        _ => word,
                    };
                    if !punct_word.is_empty() && !result.is_empty() && token.starts_with('\u{2581}') && punct_word != " " {
                        result.push(' ');
                    }
                    result.push_str(punct_word);
                }
            }
        }
        last_token_id = best_id;
    }

    let text = result.trim().to_string();
    text.trim_end_matches("</s>").trim().to_string()
}

fn should_skip_token(token: &str) -> bool {
    token.is_empty()
        || matches!(
            token,
            "<epsilon>" | "<s>" | "</s>" | "<unk>" | "[" | "]" | "{" | "}" | "(" | ")"
        )
        || token.starts_with("<extra_id_")
        || token == "▁["
        || token == "▁]"
        || token == "▁{"
        || token == "▁}"
}

fn decode_piece(token: &str) -> Option<&str> {
    if token.starts_with('\u{2581}') {
        let word = token.split_at(3).1;
        if word.is_empty() {
            Some(" ")
        } else {
            Some(word)
        }
    } else {
        Some(token)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn silence_does_not_decode_to_brackets() {
        if !is_model_downloaded() {
            eprintln!("Model not installed — skipping");
            return;
        }
        ensure_worker(&model_dir().to_string_lossy().to_string()).expect("worker");
        let pcm = vec![0.0f32; 16000];
        let text = transcribe(pcm, None).expect("transcribe");
        eprintln!("Silence: {:?}", text);
        assert!(!text.contains('['), "got bracket garbage: {}", text);
    }
}
