use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, Sender, TryRecvError};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{SampleFormat, Stream};
use tauri::{AppHandle, Emitter};

use super::ring_buffer::RingBuffer;
use super::stabilizer::TranscriptStabilizer;
use super::vad::EnergyVad;
use crate::medasr;

pub const TARGET_SAMPLE_RATE: u32 = 16000;

// ── Timing constants ──────────────────────────────────────────────────────────

/// Ring buffer capacity: 60 seconds of audio (covers long medical dictations).
const RING_SECONDS: usize = 60;
/// Maximum audio length sent to the model per decode cycle.
/// Capped at 60s to bound inference time (~1.2s for 60s audio).
const MAX_DECODE_SECONDS: usize = 60;
/// Minimum interval between decode attempts (ms).
/// Actual interval = max(DECODE_INTERVAL_MS, inference_time) due to channel capacity = 1.
const DECODE_INTERVAL_MS: u64 = 800;
/// Don't decode until at least 0.4s of audio has accumulated.
const MIN_DECODE_SECONDS: f32 = 0.4;
/// Main loop poll interval — controls responsiveness to stop signal and results.
const POLL_INTERVAL_MS: u64 = 50;

// ── Events ────────────────────────────────────────────────────────────────────

#[derive(serde::Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct DictationUpdate {
    pub full: String,
    pub tentative: String,
    pub processing: bool,
}

struct SharedState {
    ring: Mutex<RingBuffer>,
    vad: Mutex<EnergyVad>,
    stabilizer: Mutex<TranscriptStabilizer>,
    had_speech: AtomicBool,
    consecutive_errors: Mutex<u32>,
    /// Pre-allocated buffer for VAD pre-buffer flush (avoids per-speech allocation).
    vad_pre_buf: Mutex<Vec<f32>>,
}

/// Owns the dictation thread (and cpal stream) — safe to store in AppState.
pub struct DictationHandle {
    stop_tx: Sender<()>,
    #[allow(dead_code)]
    join: Option<JoinHandle<()>>,
}

impl DictationHandle {
    pub fn start(app: AppHandle, model_path: String, device_name: Option<String>) -> Result<Self, String> {
        medasr::ensure_worker(&model_path)?;

        let (stop_tx, stop_rx) = mpsc::channel::<()>();
        let join = thread::Builder::new()
            .name("dictation-main".into())
            .spawn(move || dictation_thread(app, stop_rx, device_name))
            .map_err(|e| format!("Failed to start dictation thread: {}", e))?;

        Ok(Self {
            stop_tx,
            join: Some(join),
        })
    }

    /// Non-blocking stop — signal the thread and return immediately.
    /// The thread will clean up and exit on its own.
    pub fn stop(self) {
        let _ = self.stop_tx.send(());
        // Don't wait for thread join — let it clean up in the background.
        // The thread will stop the cpal stream and emit a final update.
        // We intentionally don't join here to avoid blocking the UI.
    }
}

impl Drop for DictationHandle {
    fn drop(&mut self) {
        // Ensure the thread exits even if stop() was never called
        // (e.g., app close, navigation away, panic).
        let _ = self.stop_tx.send(());
    }
}

// ── Inference thread ──────────────────────────────────────────────────────────

struct InferenceRequest {
    pcm: Vec<f32>,
}

struct InferenceResult {
    text: String,
}

struct InferenceError {
    message: String,
}

fn inference_worker(
    rx: mpsc::Receiver<InferenceRequest>,
    tx: mpsc::Sender<Result<InferenceResult, InferenceError>>,
) {
    for req in rx {
        match medasr::transcribe(req.pcm, None) {
            Ok(text) => {
                let _ = tx.send(Ok(InferenceResult { text }));
            }
            Err(e) => {
                let _ = tx.send(Err(InferenceError { message: e }));
            }
        }
    }
}

// ── Main dictation thread ─────────────────────────────────────────────────────

fn dictation_thread(app: AppHandle, stop_rx: Receiver<()>, device_name: Option<String>) {
    let shared = Arc::new(SharedState {
        ring: Mutex::new(RingBuffer::new(
            TARGET_SAMPLE_RATE as usize * RING_SECONDS,
        )),
        vad: Mutex::new(EnergyVad::new()),
        stabilizer: Mutex::new(TranscriptStabilizer::new()),
        had_speech: AtomicBool::new(false),
        consecutive_errors: Mutex::new(0),
        vad_pre_buf: Mutex::new(Vec::with_capacity(TARGET_SAMPLE_RATE as usize)),
    });

    // Open microphone — use specified device or fall back to system default
    let stream = match open_microphone(Arc::clone(&shared), device_name.as_deref(), app.clone()) {
        Ok(s) => s,
        Err(err) => {
            let _ = app.emit("dictation-error", err);
            return;
        }
    };

    if stream.play().is_err() {
        let _ = app.emit("dictation-error", "Failed to start microphone stream");
        return;
    }
    let _ = app.emit("dictation-debug", "Microphone stream started successfully");

    // Spawn inference thread.
    // Channel capacity = 1: at most 1 pending request while inference runs.
    // If channel is full (inference busy), try_send fails → skip this decode cycle.
    // This naturally adapts: early (fast inference) = frequent decodes,
    // later (slow inference) = fewer decodes, but each with more complete audio.
    let (audio_tx, audio_rx) = mpsc::sync_channel::<InferenceRequest>(1);
    let (result_tx, result_rx) = mpsc::channel::<Result<InferenceResult, InferenceError>>();
    let _inference_handle = thread::Builder::new()
        .name("medasr-inference".into())
        .spawn(move || inference_worker(audio_rx, result_tx));

    let max_decode_samples = MAX_DECODE_SECONDS * TARGET_SAMPLE_RATE as usize;
    let min_samples = (TARGET_SAMPLE_RATE as f32 * MIN_DECODE_SECONDS) as usize;
    let mut last_decode = Instant::now();
    let mut last_decode_succeeded = false;
    let mut pcm_buf: Vec<f32> = Vec::with_capacity(max_decode_samples);

    loop {
        // 1. Check for stop signal (non-blocking)
        if stop_rx.try_recv().is_ok() {
            break;
        }

        // 2. Collect any inference results (non-blocking)
        loop {
            match result_rx.try_recv() {
                Ok(Ok(result)) => {
                    if let Ok(mut errors) = shared.consecutive_errors.lock() {
                        *errors = 0;
                    }
            if let Ok(mut stabilizer) = shared.stabilizer.lock() {
                        let update = stabilizer.update(result.text.trim());
                        emit_update(
                            &app,
                            &shared,
                            &update.full,
                            &update.tentative,
                            false,
                        );
                        last_decode_succeeded = true;
                    }
                }
                Ok(Err(err)) => {
                    let mut errors = shared.consecutive_errors.lock().unwrap_or_else(|e| e.into_inner());
                    *errors += 1;
                    let count = *errors;
                    drop(errors);
                    if count <= 3 {
                        let _ = app.emit("dictation-error", format!("Transcription error: {}", err.message));
                    }
                }
                Err(TryRecvError::Empty) => break,
                Err(TryRecvError::Disconnected) => break,
            }
        }

        // 3. Send all accumulated audio for decode if interval elapsed
        if last_decode.elapsed() >= Duration::from_millis(DECODE_INTERVAL_MS) {
            // Check: we need speech detected speech AND enough audio accumulated
            let should_send = {
                let had_speech = shared.had_speech.load(Ordering::SeqCst);
                let ring = match shared.ring.lock() {
                    Ok(r) => r,
                    Err(_) => {
                        thread::sleep(Duration::from_millis(POLL_INTERVAL_MS));
                        continue;
                    }
                };
                let ring_len = ring.len();
                let _ = app.emit("dictation-debug", format!("VAD check: had_speech={}, ring_len={}, min_samples={}", had_speech, ring_len, min_samples));
                had_speech && ring_len >= min_samples
            };

            if should_send {
                // Grab ALL accumulated audio (up to MAX_DECODE_SECONDS).
                let pcm_len = {
                    let ring = shared.ring.lock().unwrap_or_else(|e| e.into_inner());
                    ring.last_n_into(max_decode_samples, &mut pcm_buf)
                };
                let _ = app.emit("dictation-debug", format!("Sending decode request: {} samples ({:.1}s)", pcm_len, pcm_len as f32 / 16000.0));

                // Show "processing" indicator only if no recent text
                let show_processing = !last_decode_succeeded;
                if show_processing {
                    emit_update(
                        &app,
                        &shared,
                        &current_full(&shared),
                        &current_tentative(&shared),
                        true,
                    );
                }

                // Non-blocking send: if inference busy, skip this cycle.
                if pcm_len >= min_samples
                    && audio_tx.try_send(InferenceRequest { pcm: pcm_buf[..pcm_len].to_vec() }).is_ok()
                {
                    last_decode = Instant::now();
                    last_decode_succeeded = false;
                } else {
                    let _ = app.emit("dictation-debug", "Inference channel full, skipping decode cycle");
                }
            }
        }

        // 4. Sleep briefly
        thread::sleep(Duration::from_millis(POLL_INTERVAL_MS));
    }

    // ── Cleanup: stop mic, send final decode with complete audio, emit final ────

    drop(stream); // Stop cpal stream

    // Send one final decode with ALL recorded audio to capture the last words.
    // This ensures nothing is lost at the end of the dictation.
    let has_final_work = {
        let ring = shared.ring.lock().unwrap_or_else(|e| e.into_inner());
        let pcm_len = ring.last_n_into(max_decode_samples, &mut pcm_buf);
        if pcm_len >= min_samples {
            // Blocking send — waits for channel space if inference is busy.
            let _ = audio_tx.send(InferenceRequest { pcm: pcm_buf[..pcm_len].to_vec() });
            true
        } else {
            false
        }
    };

    // Wait for the final inference result (with timeout to avoid hanging).
    if has_final_work {
        match result_rx.recv_timeout(Duration::from_secs(5)) {
            Ok(Ok(result)) => {
                if let Ok(mut stabilizer) = shared.stabilizer.lock() {
                    stabilizer.update(result.text.trim());
                }
            }
            Ok(Err(err)) => {
                let _ = app.emit("dictation-error", format!("Final transcription error: {}", err.message));
            }
            Err(_) => {} // timeout or disconnected — proceed to drain
        }
    }

    // Drain any other results that snuck in
    while let Ok(inner) = result_rx.try_recv() {
        if let Ok(inference_result) = inner {
            if let Ok(mut stabilizer) = shared.stabilizer.lock() {
                stabilizer.update(inference_result.text.trim());
            }
        }
    }

    // Finalize and emit last update
    let (final_full, final_tentative) = {
        if let Ok(mut stabilizer) = shared.stabilizer.lock() {
            stabilizer.finalize_phrase();
            (stabilizer.full(), stabilizer.tentative().to_string())
        } else {
            (String::new(), String::new())
        }
    };
    emit_update(&app, &shared, &final_full, &final_tentative, false);
}

// ── Microphone setup ──────────────────────────────────────────────────────────

    fn open_microphone(shared: Arc<SharedState>, device_name: Option<&str>, app: AppHandle) -> Result<Stream, String> {
    let host = cpal::default_host();

    let device = if let Some(name) = device_name {
        // Find the named device from the enumerated list
        let devices = host
            .input_devices()
            .map_err(|e| format!("Failed to enumerate input devices: {}", e))?;
        devices
            .filter_map(|d| d.name().ok().map(|n| (n, d)))
            .find(|(n, _)| n == name)
            .map(|(_, d)| d)
            .ok_or_else(|| format!("Microphone '{}' not found — it may have been unplugged", name))?
    } else {
        host.default_input_device()
            .ok_or("No microphone input device found")?
    };

    let supported = device
        .default_input_config()
        .map_err(|e| format!("Microphone config error: {}", e))?;

    let sample_format = supported.sample_format();
    let config: cpal::StreamConfig = supported.into();

    match sample_format {
        SampleFormat::F32 => {
            let rate = config.sample_rate.0;
            let shared_capture = Arc::clone(&shared);
            let app_capture = app.clone();
            // Pre-allocate resample output buffer (reused across callbacks)
            let max_out = (4800 * (TARGET_SAMPLE_RATE as f64 / rate as f64).ceil() as usize).max(256);
            let mut resample_buf: Vec<f32> = vec![0.0; max_out];
            device
                .build_input_stream(
                    &config,
                    move |data: &[f32], _| {
                        let n = resample_into(data, rate, TARGET_SAMPLE_RATE, &mut resample_buf);
                        on_audio(&shared_capture, &resample_buf[..n], &app_capture);
                    },
                    |err| eprintln!("Microphone stream error: {}", err),
                    None,
                )
                .map_err(|e| format!("Failed to build microphone stream: {}", e))
        }
        SampleFormat::I16 => {
            let rate = config.sample_rate.0;
            let shared_capture = Arc::clone(&shared);
            let app_capture = app.clone();
            // Pre-allocate resample output buffer (reused across callbacks)
            let max_out = (4800 * (TARGET_SAMPLE_RATE as f64 / rate as f64).ceil() as usize).max(256);
            let mut resample_buf: Vec<f32> = vec![0.0; max_out];
            device
                .build_input_stream(
                    &config,
                    move |data: &[i16], _| {
                        // Convert I16→f32 and resample in one pass — no intermediate Vec
                        let ratio = from_rate_ratio(rate, TARGET_SAMPLE_RATE);
                        let out_len = ((data.len() as f64) * ratio).ceil() as usize;
                        let out_len = out_len.min(resample_buf.len());
                        for i in 0..out_len {
                            let src_idx = (i as f64) / ratio;
                            let i0 = src_idx.floor() as usize;
                            let i1 = (i0 + 1).min(data.len() - 1);
                            let t = (src_idx - i0 as f64) as f32;
                            let s0 = data[i0] as f32 / i16::MAX as f32;
                            let s1 = data[i1] as f32 / i16::MAX as f32;
                            resample_buf[i] = s0 * (1.0 - t) + s1 * t;
                        }
                        on_audio(&shared_capture, &resample_buf[..out_len], &app_capture);
                    },
                    |err| eprintln!("Microphone stream error: {}", err),
                    None,
                )
                .map_err(|e| format!("Failed to build microphone stream: {}", e))
        }
        SampleFormat::U16 => {
            let rate = config.sample_rate.0;
            let shared_capture = Arc::clone(&shared);
            let app_capture = app.clone();
            // Pre-allocate resample output buffer (reused across callbacks)
            let max_out = (4800 * (TARGET_SAMPLE_RATE as f64 / rate as f64).ceil() as usize).max(256);
            let mut resample_buf: Vec<f32> = vec![0.0; max_out];
            device
                .build_input_stream(
                    &config,
                    move |data: &[u16], _| {
                        // Convert U16→f32 and resample in one pass — no intermediate Vec
                        let ratio = from_rate_ratio(rate, TARGET_SAMPLE_RATE);
                        let out_len = ((data.len() as f64) * ratio).ceil() as usize;
                        let out_len = out_len.min(resample_buf.len());
                        for i in 0..out_len {
                            let src_idx = (i as f64) / ratio;
                            let i0 = src_idx.floor() as usize;
                            let i1 = (i0 + 1).min(data.len() - 1);
                            let t = (src_idx - i0 as f64) as f32;
                            let s0 = (data[i0] as f32 / u16::MAX as f32) * 2.0 - 1.0;
                            let s1 = (data[i1] as f32 / u16::MAX as f32) * 2.0 - 1.0;
                            resample_buf[i] = s0 * (1.0 - t) + s1 * t;
                        }
                        on_audio(&shared_capture, &resample_buf[..out_len], &app_capture);
                    },
                    |err| eprintln!("Microphone stream error: {}", err),
                    None,
                )
                .map_err(|e| format!("Failed to build microphone stream: {}", e))
        }
        other => Err(format!("Unsupported microphone sample format: {:?}", other)),
    }
}

    fn on_audio(shared: &SharedState, pcm: &[f32], app: &AppHandle) {
        if let Ok(mut ring) = shared.ring.lock() {
            ring.push(pcm);
        }
        if let Ok(mut vad) = shared.vad.lock() {
            let result = vad.process(pcm);
            if let Ok(mut stabilizer) = shared.stabilizer.lock() {
                // Debug: log VAD state
                let _ = app.emit("dictation-debug", format!(
                    "VAD: is_speech={}, phrase_ended={}, had_speech={}", 
                    result.is_speech, result.phrase_ended, shared.had_speech.load(Ordering::SeqCst)
                ));
            }
            if result.is_speech {
                // On first speech detection, flush pre-buffer into the ring buffer
                if !shared.had_speech.load(Ordering::SeqCst) {
                    let _ = app.emit("dictation-debug", "First speech detected - flushing pre-buffer");
                    let mut pre_buf = shared.vad_pre_buf.lock().unwrap_or_else(|e| e.into_inner());
                    pre_buf.clear();
                    vad.flush_pre_buffer_into(&mut pre_buf);
                    if !pre_buf.is_empty() {
                        if let Ok(mut ring) = shared.ring.lock() {
                            ring.push(&pre_buf);
                            let _ = app.emit("dictation-debug", format!("Flushed {} samples from pre-buffer", pre_buf.len()));
                        }
                    }
                }
                shared.had_speech.store(true, Ordering::SeqCst);
            }
            if result.phrase_ended {
                if let Ok(mut stabilizer) = shared.stabilizer.lock() {
                    stabilizer.finalize_phrase();
                }
                shared.had_speech.store(false, Ordering::SeqCst);
                let _ = app.emit("dictation-debug", "Phrase ended");
            }
        }
    }

fn emit_update(app: &AppHandle, shared: &SharedState, full: &str, tentative: &str, processing: bool) {
    let payload = if full.is_empty() && tentative.is_empty() {
        DictationUpdate {
            full: current_full(shared),
            tentative: current_tentative(shared),
            processing,
        }
    } else {
        DictationUpdate {
            full: full.to_string(),
            tentative: tentative.to_string(),
            processing,
        }
    };
    let _ = app.emit("dictation-update", payload);
}

fn current_full(shared: &SharedState) -> String {
    shared
        .stabilizer
        .lock()
        .map(|mut s| s.full())
        .unwrap_or_default()
}

fn current_tentative(shared: &SharedState) -> String {
    shared
        .stabilizer
        .lock()
        .map(|s| s.tentative().to_string())
        .unwrap_or_default()
}

/// Pre-computed resample ratio (to_rate / from_rate as f64 reciprocal for index computation).
#[inline]
fn from_rate_ratio(from_rate: u32, to_rate: u32) -> f64 {
    (to_rate as f64) / (from_rate as f64)
}

/// Resample `input` into a pre-allocated output buffer. Returns the number of samples written.
fn resample_into(input: &[f32], from_rate: u32, to_rate: u32, out: &mut [f32]) -> usize {
    if from_rate == to_rate || input.is_empty() {
        let n = input.len().min(out.len());
        out[..n].copy_from_slice(&input[..n]);
        return n;
    }
    let ratio = from_rate_ratio(from_rate, to_rate);
    let out_len = ((input.len() as f64) * ratio).ceil() as usize;
    let out_len = out_len.min(out.len());
    for i in 0..out_len {
        let src_idx = (i as f64) / ratio;
        let i0 = src_idx.floor() as usize;
        let i1 = (i0 + 1).min(input.len() - 1);
        let t = (src_idx - i0 as f64) as f32;
        let s0 = input[i0];
        let s1 = input[i1];
        out[i] = s0 * (1.0 - t) + s1 * t;
    }
    out_len
}
