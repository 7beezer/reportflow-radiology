use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{SampleFormat, Stream};
use tauri::{AppHandle, Emitter};

use super::ring_buffer::RingBuffer;
use super::stabilizer::TranscriptStabilizer;
use super::vad::EnergyVad;
use crate::whisper;

pub const TARGET_SAMPLE_RATE: u32 = 16000;
const RING_SECONDS: usize = 10;
const WINDOW_SECONDS: f32 = 4.0;
const DECODE_INTERVAL_MS: u64 = 800;
const MIN_DECODE_SECONDS: f32 = 0.4;
const MAX_CONSECUTIVE_ERRORS: u32 = 4;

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
}

/// Owns the dictation thread (and cpal stream) — safe to store in AppState.
pub struct DictationHandle {
    stop_tx: Sender<()>,
    join: Option<JoinHandle<()>>,
}

impl DictationHandle {
    pub fn start(app: AppHandle, model_path: String) -> Result<Self, String> {
        whisper::ensure_worker(&model_path)?;

        let (stop_tx, stop_rx) = mpsc::channel::<()>();
        let join = thread::Builder::new()
            .name("dictation-main".into())
            .spawn(move || dictation_thread(app, stop_rx))
            .map_err(|e| format!("Failed to start dictation thread: {}", e))?;

        Ok(Self {
            stop_tx,
            join: Some(join),
        })
    }

    pub fn stop(mut self) -> Result<(), String> {
        let _ = self.stop_tx.send(());
        if let Some(join) = self.join.take() {
            join.join()
                .map_err(|_| "Dictation thread panicked".to_string())?;
        }
        Ok(())
    }
}

fn dictation_thread(app: AppHandle, stop_rx: Receiver<()>) {
    let shared = Arc::new(SharedState {
        ring: Mutex::new(RingBuffer::new(
            TARGET_SAMPLE_RATE as usize * RING_SECONDS,
        )),
        vad: Mutex::new(EnergyVad::new()),
        stabilizer: Mutex::new(TranscriptStabilizer::new()),
        had_speech: AtomicBool::new(false),
        consecutive_errors: Mutex::new(0),
    });

    let stream = match open_microphone(Arc::clone(&shared)) {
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

    let window_samples = (TARGET_SAMPLE_RATE as f32 * WINDOW_SECONDS) as usize;
    let min_samples = (TARGET_SAMPLE_RATE as f32 * MIN_DECODE_SECONDS) as usize;

    loop {
        if stop_rx.recv_timeout(Duration::from_millis(DECODE_INTERVAL_MS)) == Ok(()) {
            break;
        }

        let had_speech = shared.had_speech.load(Ordering::SeqCst);
        let pcm = {
            let ring = match shared.ring.lock() {
                Ok(r) => r,
                Err(_) => continue,
            };
            if !had_speech && ring.len() < min_samples {
                continue;
            }
            let window = ring.last_n(window_samples);
            if window.len() < min_samples {
                continue;
            }
            window
        };

        emit_update(&app, &shared, "", "", true);

        let prompt = shared
            .stabilizer
            .lock()
            .ok()
            .map(|s| s.full())
            .filter(|s| !s.is_empty());

        match whisper::transcribe(pcm, prompt) {
            Ok(text) if !text.trim().is_empty() => {
                if let Ok(mut errors) = shared.consecutive_errors.lock() {
                    *errors = 0;
                }
                if let Ok(mut stabilizer) = shared.stabilizer.lock() {
                    let update = stabilizer.update(text.trim());
                    emit_update(
                        &app,
                        &shared,
                        &update.full,
                        &update.tentative,
                        false,
                    );
                }
            }
            Ok(_) => {
                emit_update(
                    &app,
                    &shared,
                    &current_full(&shared),
                    &current_tentative(&shared),
                    false,
                );
            }
            Err(err) => {
                emit_update(
                    &app,
                    &shared,
                    &current_full(&shared),
                    &current_tentative(&shared),
                    false,
                );
                let fatal = {
                    if let Ok(mut errors) = shared.consecutive_errors.lock() {
                        *errors += 1;
                        *errors >= MAX_CONSECUTIVE_ERRORS
                    } else {
                        false
                    }
                };
                let _ = app.emit("dictation-error", err.clone());
                if fatal {
                    let _ = app.emit(
                        "dictation-error",
                        format!("Dictation stopped after repeated errors: {}", err),
                    );
                    break;
                }
            }
        }
    }

    drop(stream);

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

fn open_microphone(shared: Arc<SharedState>) -> Result<Stream, String> {
    let host = cpal::default_host();
    let device = host
        .default_input_device()
        .ok_or("No microphone input device found")?;

    let supported = device
        .default_input_config()
        .map_err(|e| format!("Microphone config error: {}", e))?;

    let sample_format = supported.sample_format();
    let config: cpal::StreamConfig = supported.into();

    match sample_format {
        SampleFormat::F32 => {
            let rate = config.sample_rate.0;
            let shared_capture = Arc::clone(&shared);
            device
                .build_input_stream(
                    &config,
                    move |data: &[f32], _| {
                        let pcm = resample(data, rate, TARGET_SAMPLE_RATE);
                        on_audio(&shared_capture, &pcm);
                    },
                    |err| eprintln!("Microphone stream error: {}", err),
                    None,
                )
                .map_err(|e| format!("Failed to build microphone stream: {}", e))
        }
        SampleFormat::I16 => {
            let rate = config.sample_rate.0;
            let shared_capture = Arc::clone(&shared);
            device
                .build_input_stream(
                    &config,
                    move |data: &[i16], _| {
                        let raw: Vec<f32> = data
                            .iter()
                            .map(|&s| s as f32 / i16::MAX as f32)
                            .collect();
                        let pcm = resample(&raw, rate, TARGET_SAMPLE_RATE);
                        on_audio(&shared_capture, &pcm);
                    },
                    |err| eprintln!("Microphone stream error: {}", err),
                    None,
                )
                .map_err(|e| format!("Failed to build microphone stream: {}", e))
        }
        SampleFormat::U16 => {
            let rate = config.sample_rate.0;
            let shared_capture = Arc::clone(&shared);
            device
                .build_input_stream(
                    &config,
                    move |data: &[u16], _| {
                        let raw: Vec<f32> = data
                            .iter()
                            .map(|&s| (s as f32 / u16::MAX as f32) * 2.0 - 1.0)
                            .collect();
                        let pcm = resample(&raw, rate, TARGET_SAMPLE_RATE);
                        on_audio(&shared_capture, &pcm);
                    },
                    |err| eprintln!("Microphone stream error: {}", err),
                    None,
                )
                .map_err(|e| format!("Failed to build microphone stream: {}", e))
        }
        other => Err(format!("Unsupported microphone sample format: {:?}", other)),
    }
}

fn on_audio(shared: &SharedState, pcm: &[f32]) {
    if let Ok(mut ring) = shared.ring.lock() {
        ring.push(pcm);
    }
    if let Ok(mut vad) = shared.vad.lock() {
        let result = vad.process(pcm);
        if result.is_speech {
            shared.had_speech.store(true, Ordering::SeqCst);
        }
        if result.phrase_ended {
            if let Ok(mut stabilizer) = shared.stabilizer.lock() {
                stabilizer.finalize_phrase();
            }
            shared.had_speech.store(false, Ordering::SeqCst);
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
        .map(|s| s.full())
        .unwrap_or_default()
}

fn current_tentative(shared: &SharedState) -> String {
    shared
        .stabilizer
        .lock()
        .map(|s| s.tentative().to_string())
        .unwrap_or_default()
}

fn resample(input: &[f32], from_rate: u32, to_rate: u32) -> Vec<f32> {
    if from_rate == to_rate || input.is_empty() {
        return input.to_vec();
    }
    let out_len = ((input.len() as f64) * (to_rate as f64) / (from_rate as f64)).ceil() as usize;
    let mut out = Vec::with_capacity(out_len.max(1));
    for i in 0..out_len {
        let src_idx = (i as f64) * (from_rate as f64) / (to_rate as f64);
        let i0 = src_idx.floor() as usize;
        let i1 = (i0 + 1).min(input.len().saturating_sub(1));
        let t = (src_idx - i0 as f64) as f32;
        let s0 = input[i0];
        let s1 = input[i1];
        out.push(s0 * (1.0 - t) + s1 * t);
    }
    out
}
