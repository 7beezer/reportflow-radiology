use std::collections::VecDeque;

// ── Constants ─────────────────────────────────────────────────────────────────

/// Frame size in samples at 16kHz (~20ms per frame).
const FRAME_SIZE: usize = 320;
/// Minimum speech frames before declaring speech onset (reduces false triggers).
const MIN_SPEECH_FRAMES: usize = 3;
/// Hangover frames: keep marking speech after energy drops (prevents cutting word endings).
const HANGOVER_FRAMES: usize = 15;
/// How many frames of pre-speech audio to keep (captures word beginnings).
const PRE_BUFFER_FRAMES: usize = 10;
/// Noise floor adaptation rate: higher = faster adaptation.
const NOISE_ADAPT_RATE: f32 = 0.05;
/// Multiplier above noise floor to trigger speech onset (in dB).
const SPEECH_ONSET_DB: f32 = 6.0;
/// Multiplier above noise floor to maintain speech (in dB, lower = easier to maintain).
const SPEECH_HANGOVER_DB: f32 = 3.0;
/// Minimum noise floor energy to avoid locking at silence.
const MIN_NOISE_FLOOR: f32 = 0.001;
/// Maximum noise floor energy (caps adaptation in very noisy environments).
const MAX_NOISE_FLOOR: f32 = 0.1;

// ── Energy helpers ────────────────────────────────────────────────────────────

#[inline]
fn rms_energy(samples: &[f32]) -> f32 {
    if samples.is_empty() {
        return 0.0;
    }
    let sum: f32 = samples.iter().map(|s| s * s).sum();
    (sum / samples.len() as f32).sqrt()
}

#[inline]
fn energy_to_db(energy: f32) -> f32 {
    if energy <= 0.0 {
        return -120.0;
    }
    20.0 * energy.log10()
}

/// Zero-crossing rate: fraction of sign changes in the signal.
#[inline]
fn zero_crossing_rate(samples: &[f32]) -> f32 {
    if samples.len() < 2 {
        return 0.0;
    }
    let mut crossings = 0usize;
    for i in 1..samples.len() {
        if (samples[i] >= 0.0) != (samples[i - 1] >= 0.0) {
            crossings += 1;
        }
    }
    crossings as f32 / (samples.len() - 1) as f32
}

// ── VAD ───────────────────────────────────────────────────────────────────────

/// Fixed-size frame buffer — avoids per-frame Vec allocation in the pre-buffer.
struct FrameBuf {
    data: Vec<f32>,
}

impl FrameBuf {
    fn new() -> Self {
        Self {
            data: Vec::with_capacity(FRAME_SIZE),
        }
    }

    #[inline]
    fn as_slice(&self) -> &[f32] {
        &self.data
    }
}

pub struct EnergyVad {
    /// Adaptive noise floor estimate (RMS energy).
    noise_floor: f32,
    /// Frames of consecutive speech detected.
    speech_frames: usize,
    /// Frames of consecutive silence after speech (hangover countdown).
    hangover_frames: usize,
    /// Whether we're currently in a speech region.
    speaking: bool,
    /// Pre-speech ring buffer: stores recent audio frames so word beginnings aren't lost.
    /// Uses FrameBuf to avoid per-frame Vec allocation.
    pre_buffer: VecDeque<FrameBuf>,
    /// Frame accumulator: collects samples until we have a full frame.
    frame_accumulator: Vec<f32>,
}

impl EnergyVad {
    pub fn new() -> Self {
        Self {
            noise_floor: MIN_NOISE_FLOOR,
            speech_frames: 0,
            hangover_frames: 0,
            speaking: false,
            pre_buffer: VecDeque::with_capacity(PRE_BUFFER_FRAMES + 1),
            frame_accumulator: Vec::with_capacity(FRAME_SIZE * 2),
        }
    }

    #[allow(dead_code)]
    pub fn reset(&mut self) {
        self.noise_floor = MIN_NOISE_FLOOR;
        self.speech_frames = 0;
        self.hangover_frames = 0;
        self.speaking = false;
        self.pre_buffer.clear();
        self.frame_accumulator.clear();
    }

    /// Process incoming audio samples. Returns VAD decision.
    /// Audio is accumulated into frames; decisions are made per-frame.
    pub fn process(&mut self, samples: &[f32]) -> VadResult {
        self.frame_accumulator.extend_from_slice(samples);

        // Process complete frames
        let mut result = VadResult {
            is_speech: false,
            phrase_ended: false,
        };

        while self.frame_accumulator.len() >= FRAME_SIZE {
            let frame: Vec<f32> = self.frame_accumulator.drain(..FRAME_SIZE).collect();
            let frame_result = self.process_frame(&frame);
            result.is_speech = result.is_speech || frame_result.is_speech;
            result.phrase_ended = result.phrase_ended || frame_result.phrase_ended;
        }

        result
    }

    fn process_frame(&mut self, frame: &[f32]) -> VadResult {
        let energy = rms_energy(frame);
        let energy_db = energy_to_db(energy);
        let zcr = zero_crossing_rate(frame);

        // Adaptive noise floor: update only during silence
        if !self.speaking || self.hangover_frames > 0 {
            if energy < self.noise_floor * 2.0 {
                self.noise_floor = self.noise_floor * (1.0 - NOISE_ADAPT_RATE)
                    + energy * NOISE_ADAPT_RATE;
                self.noise_floor = self.noise_floor.clamp(MIN_NOISE_FLOOR, MAX_NOISE_FLOOR);
            }
        }

        let noise_db = energy_to_db(self.noise_floor);

        let onset_threshold_db = noise_db + SPEECH_ONSET_DB;
        let hangover_threshold_db = noise_db + SPEECH_HANGOVER_DB;

        let zcr_is_speech_like = zcr > 0.01 && zcr < 0.4;

        let is_above_onset = energy_db > onset_threshold_db && zcr_is_speech_like;
        let is_above_hangover = energy_db > hangover_threshold_db;

        // State machine
        if self.speaking {
            if is_above_hangover || self.hangover_frames > 0 {
                if is_above_hangover {
                    self.hangover_frames = HANGOVER_FRAMES;
                    self.speech_frames += 1;
                } else {
                    self.hangover_frames = self.hangover_frames.saturating_sub(1);
                }

                VadResult {
                    is_speech: true,
                    phrase_ended: false,
                }
            } else {
                self.speaking = false;
                self.speech_frames = 0;
                self.hangover_frames = 0;

                VadResult {
                    is_speech: false,
                    phrase_ended: true,
                }
            }
        } else {
            if is_above_onset {
                self.speech_frames += 1;
                if self.speech_frames >= MIN_SPEECH_FRAMES {
                    self.speaking = true;
                    self.hangover_frames = HANGOVER_FRAMES;

                    VadResult {
                        is_speech: true,
                        phrase_ended: false,
                    }
                } else {
                    VadResult {
                        is_speech: false,
                        phrase_ended: false,
                    }
                }
            } else {
                self.speech_frames = 0;

                // Keep a rolling pre-buffer of recent audio (captures word onsets)
                if self.pre_buffer.len() >= PRE_BUFFER_FRAMES {
                    self.pre_buffer.pop_front();
                }
                let mut fb = FrameBuf::new();
                fb.data.extend_from_slice(frame);
                self.pre_buffer.push_back(fb);

                VadResult {
                    is_speech: false,
                    phrase_ended: false,
                }
            }
        }
    }

    /// Returns the pre-buffered audio (captures word beginnings before VAD trigger).
    /// Writes into a reusable buffer to avoid per-call allocation.
    pub fn flush_pre_buffer_into(&mut self, out: &mut Vec<f32>) {
        for fb in self.pre_buffer.drain(..) {
            out.extend_from_slice(fb.as_slice());
        }
    }
}

pub struct VadResult {
    pub is_speech: bool,
    pub phrase_ended: bool,
}
