fn rms_energy(samples: &[f32]) -> f32 {
    if samples.is_empty() {
        return 0.0;
    }
    let sum: f32 = samples.iter().map(|s| s * s).sum();
    (sum / samples.len() as f32).sqrt()
}

const SPEECH_THRESHOLD: f32 = 0.012;
const SILENCE_THRESHOLD: f32 = 0.006;
const MIN_SPEECH_FRAMES: u32 = 2;
const END_SILENCE_FRAMES: u32 = 8;

pub struct EnergyVad {
    speech_frames: u32,
    silence_frames: u32,
    speaking: bool,
}

impl EnergyVad {
    pub fn new() -> Self {
        Self {
            speech_frames: 0,
            silence_frames: 0,
            speaking: false,
        }
    }

    pub fn reset(&mut self) {
        self.speech_frames = 0;
        self.silence_frames = 0;
        self.speaking = false;
    }

    pub fn process(&mut self, samples: &[f32]) -> VadResult {
        let energy = rms_energy(samples);
        let is_speech = if self.speaking {
            energy > SILENCE_THRESHOLD
        } else {
            energy > SPEECH_THRESHOLD
        };

        if is_speech {
            self.speech_frames += 1;
            self.silence_frames = 0;
            if !self.speaking && self.speech_frames >= MIN_SPEECH_FRAMES {
                self.speaking = true;
            }
            return VadResult {
                is_speech: self.speaking,
                phrase_ended: false,
            };
        }

        self.speech_frames = 0;
        if self.speaking {
            self.silence_frames += 1;
            if self.silence_frames >= END_SILENCE_FRAMES {
                self.speaking = false;
                self.silence_frames = 0;
                return VadResult {
                    is_speech: false,
                    phrase_ended: true,
                };
            }
            return VadResult {
                is_speech: true,
                phrase_ended: false,
            };
        }

        VadResult {
            is_speech: false,
            phrase_ended: false,
        }
    }
}

pub struct VadResult {
    pub is_speech: bool,
    pub phrase_ended: bool,
}
