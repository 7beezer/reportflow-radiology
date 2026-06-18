use crate::medasr;

/// Simple batch transcription — no streaming, no VAD, no ring buffer.
/// Takes full audio PCM (f32, 16kHz mono), runs MedASR ONNX once, returns corrected text.
/// This is the ONLY dictation function. Runs after STOP.
pub fn final_transcribe(pcm: Vec<f32>, model_path: String) -> Result<String, String> {
    medasr::ensure_worker(&model_path)?;
    medasr::transcribe(pcm, None)
}
