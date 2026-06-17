use std::path::PathBuf;

fn home_dir() -> PathBuf {
    std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(|_| std::env::temp_dir())
}

fn model_dir() -> PathBuf {
    home_dir()
        .join(".reportflow")
        .join("models")
        .join("medasr")
}

fn is_model_complete() -> bool {
    let dir = model_dir();
    dir.join("model.onnx").exists()
        && dir.join("model.onnx.data").exists()
        && dir.join("tokens.txt").exists()
}

#[test]
fn test_medasr_e2e() {
    let model_path = model_dir().join("model.onnx");
    let tokens_path = model_dir().join("tokens.txt");
    let test_dir = model_dir().join("test_wavs");

    if !is_model_complete() {
        eprintln!("Model files not found (need model.onnx + model.onnx.data + tokens.txt) — skipping E2E test");
        return;
    }

    // Load model
    let mut session = ort::session::Session::builder()
        .expect("Failed to create session builder")
        .commit_from_file(&model_path)
        .expect("Failed to load ONNX model");

    // Load tokens
    let content = std::fs::read_to_string(&tokens_path).expect("Failed to read tokens");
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
    let mut vocab = vec![String::new(); max_id + 1];
    for (token, id) in entries {
        vocab[id] = token;
    }

    // Process test wav 1 (biopsy text — short, fast to test)
    let wav_path = test_dir.join("1.wav");
    if !wav_path.exists() {
        eprintln!("Test wav not found — skipping");
        return;
    }

    let pcm = load_wav_16k_mono_f32(&wav_path);
    assert!(pcm.len() > 100, "Audio too short");

    let _ = extract_log_mel_features(&pcm).expect("Feature extraction works");

    // Test all 6 wav files
    let expected_keywords: Vec<Vec<&str>> = vec![
        vec!["PE", "pulmonary"],
        vec!["biopsy", "medical"],
        vec!["PE", "pulmonary"],
        vec!["immunology", "gallbladder"],
        vec!["medication", "doctor"],
        vec!["temperature", "heart"],
    ];

    for i in 0..6 {
        let wav_path = test_dir.join(format!("{}.wav", i));
        if !wav_path.exists() {
            continue;
        }
        let pcm = load_wav_16k_mono_f32(&wav_path);
        let (features, mask) = extract_log_mel_features(&pcm).expect("Feature extraction failed");

        let input_features =
            ort::value::Tensor::from_array(features).expect("Failed to create features tensor");
        let attention_mask =
            ort::value::Tensor::from_array(mask).expect("Failed to create mask tensor");

        let outputs = session
            .run(ort::inputs![
                "input_features" => input_features,
                "attention_mask" => attention_mask,
            ])
            .expect("Inference failed");

        let (shape, data) = outputs[0]
            .try_extract_tensor::<f32>()
            .expect("Failed to extract logits");
        let dims = &*shape;
        let time_steps = dims[1] as usize;
        let vocab_size = dims[2] as usize;
        let text = ctc_greedy_decode(data, time_steps, vocab_size, &vocab, 0);

        eprintln!("Test {}.wav: {}", i, text);

        // Check that output contains expected keywords
        let text_lower = text.to_lowercase();
        let keywords = &expected_keywords[i];
        let found = keywords.iter().any(|kw| text_lower.contains(kw));
        assert!(found, "Test {}.wav: expected {:?} in output: {}", i, keywords, text);
    }

    eprintln!("\nAll 6 tests passed!");
}

/// Simulates the growing-buffer streaming approach:
/// Feed audio incrementally (2s, 4s, 6s, ... full) and verify each decode is coherent.
/// The key invariant: as audio grows, the decoded text must be a monotonically
/// improving prefix of the final full-text output — no word should ever be lost.
#[test]
fn test_streaming_growing_buffer() {
    let model_path = model_dir().join("model.onnx");
    let tokens_path = model_dir().join("tokens.txt");

    if !is_model_complete() {
        eprintln!("Model files not found — skipping streaming test");
        return;
    }

    let mut session = ort::session::Session::builder()
        .expect("Failed to create session builder")
        .commit_from_file(&model_path)
        .expect("Failed to load ONNX model");

    let content = std::fs::read_to_string(&tokens_path).expect("Failed to read tokens");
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
    let mut vocab = vec![String::new(); max_id + 1];
    for (token, id) in entries {
        vocab[id] = token;
    }

    let test_dir = model_dir().join("test_wavs");
    let wav_path = test_dir.join("1.wav");
    if !wav_path.exists() {
        eprintln!("Test wav not found — skipping streaming test");
        return;
    }

    let full_pcm = load_wav_16k_mono_f32(&wav_path);
    let total_seconds = full_pcm.len() as f64 / 16000.0;
    eprintln!("Streaming test: {:.1}s audio, {} samples", total_seconds, full_pcm.len());

    // First: decode full audio to get ground truth
    let full_text = {
        let (full_features, full_mask) =
            extract_log_mel_features(&full_pcm).expect("Feature extraction failed");
        let full_input = ort::value::Tensor::from_array(full_features)
            .expect("Failed to create features tensor");
        let full_mask_val =
            ort::value::Tensor::from_array(full_mask).expect("Failed to create mask tensor");
        let full_outputs = session
            .run(ort::inputs![
                "input_features" => full_input,
                "attention_mask" => full_mask_val,
            ])
            .expect("Inference failed");
        let (full_shape, full_data) = full_outputs[0]
            .try_extract_tensor::<f32>()
            .expect("Failed to extract logits");
        let full_dims = &*full_shape;
        ctc_greedy_decode(full_data, full_dims[1] as usize, full_dims[2] as usize, &vocab, 0)
    };
    eprintln!("  Full text (ground truth): {}", full_text);
    assert!(!full_text.is_empty(), "Full decode produced empty text");

    // Now simulate growing-buffer streaming: decode at 2s intervals
    let step_seconds = 2.0;
    let step_samples = (16000.0 * step_seconds) as usize;
    let full_words: Vec<&str> = full_text.split_whitespace().collect();
    let mut last_word_count = 0usize;

    let mut offset = step_samples;
    while offset <= full_pcm.len() {
        let text = {
            let chunk = &full_pcm[..offset];

            let (features, mask) =
                extract_log_mel_features(chunk).expect("Feature extraction failed");
            let input = ort::value::Tensor::from_array(features)
                .expect("Failed to create features tensor");
            let mask_val =
                ort::value::Tensor::from_array(mask).expect("Failed to create mask tensor");
            let outputs = session
                .run(ort::inputs![
                    "input_features" => input,
                    "attention_mask" => mask_val,
                ])
                .expect("Inference failed");
            let (shape, data) = outputs[0]
                .try_extract_tensor::<f32>()
                .expect("Failed to extract logits");
            let dims = &*shape;
            let decoded =
                ctc_greedy_decode(data, dims[1] as usize, dims[2] as usize, &vocab, 0);

            eprintln!(
                "  {:.1}s: \"{}\" ({} words)",
                offset as f64 / 16000.0,
                decoded,
                decoded.split_whitespace().count()
            );

            decoded
        };

        let chunk_seconds = offset as f64 / 16000.0;
        let word_count = text.split_whitespace().count();

        // The growing buffer must never lose words.
        assert!(
            word_count >= last_word_count,
            "Word count decreased from {} to {} at {:.1}s — text lost!",
            last_word_count, word_count, chunk_seconds
        );

        // The words from the previous decode must be a prefix of the current decode.
        let prev_words: Vec<&str> = full_text.split_whitespace().take(last_word_count).collect();
        let curr_words: Vec<&str> = text.split_whitespace().collect();
        for (j, pw) in prev_words.iter().enumerate() {
            if j < curr_words.len() {
                assert_eq!(
                    *pw, curr_words[j],
                    "Word {} changed from '{}' to '{}' at {:.1}s — instability!",
                    j, pw, curr_words[j], chunk_seconds
                );
            }
        }

        last_word_count = word_count;
        offset += step_samples;
    }

    // Final decode should match or closely approach the full text
    eprintln!(
        "  Streaming: {} words accumulated, full text: {} words",
        last_word_count,
        full_words.len()
    );
    assert!(
        last_word_count >= full_words.len() * 8 / 10,
        "Streaming only captured {}/{} words of the full text",
        last_word_count,
        full_words.len()
    );

    eprintln!("  Streaming test passed!");
}

fn load_wav_16k_mono_f32(path: &PathBuf) -> Vec<f32> {
    let mut reader = hound::WavReader::open(path).expect("Failed to open WAV");
    let spec = reader.spec();
    let samples: Vec<f32> = reader
        .samples::<i32>()
        .map(|s| s.unwrap() as f32 / (1i32 << (spec.bits_per_sample - 1)) as f32)
        .collect();

    let mono = if spec.channels > 1 {
        samples
            .chunks(spec.channels as usize)
            .map(|c| c.iter().sum::<f32>() / spec.channels as f32)
            .collect()
    } else {
        samples
    };

    if spec.sample_rate != 16000 {
        let ratio = spec.sample_rate as f64 / 16000.0;
        let out_len = (mono.len() as f64 / ratio).ceil() as usize;
        let mut out = Vec::with_capacity(out_len);
        for i in 0..out_len {
            let src_idx = i as f64 * ratio;
            let i0 = src_idx.floor() as usize;
            let i1 = (i0 + 1).min(mono.len().saturating_sub(1));
            let t = (src_idx - i0 as f64) as f32;
            out.push(mono[i0] * (1.0 - t) + mono[i1] * t);
        }
        out
    } else {
        mono
    }
}

fn extract_log_mel_features(
    pcm: &[f32],
) -> Result<(ndarray::Array3<f32>, ndarray::Array2<i32>), String> {
    use ndarray::{Array2, Array3};
    use rustfft::num_complex::Complex;
    use rustfft::FftPlanner;

    const N_FFT: usize = 512;
    const WIN_LENGTH: usize = 400;
    const HOP_LENGTH: usize = 160;
    const N_MELS: usize = 128;
    const SAMPLE_RATE: usize = 16000;

    if pcm.is_empty() {
        return Err("Empty audio".to_string());
    }

    let audio = if pcm.len() < WIN_LENGTH {
        let mut padded = vec![0.0f32; WIN_LENGTH];
        padded[..pcm.len()].copy_from_slice(pcm);
        padded
    } else {
        pcm.to_vec()
    };

    let n_frames = if audio.len() >= WIN_LENGTH {
        (audio.len() - WIN_LENGTH) / HOP_LENGTH + 1
    } else {
        0
    };
    if n_frames == 0 {
        return Err("Audio too short".to_string());
    }

    let window: Vec<f32> = (0..WIN_LENGTH)
        .map(|i| {
            let val = std::f32::consts::PI * 2.0 * i as f32 / WIN_LENGTH as f32;
            0.5 * (1.0 - val.cos())
        })
        .collect();

    let mut planner: FftPlanner<f32> = FftPlanner::new();
    let fft = planner.plan_fft_forward(N_FFT);
    let n_fft_bins = N_FFT / 2 + 1;

    let mel_filters = build_mel_filterbank(N_MELS, n_fft_bins, SAMPLE_RATE);

    let mut mel_spec = vec![vec![0.0f32; N_MELS]; n_frames];
    let mut fft_buffer = vec![Complex { re: 0.0f32, im: 0.0f32 }; N_FFT];

    for frame_idx in 0..n_frames {
        let start = frame_idx * HOP_LENGTH;

        for i in 0..WIN_LENGTH {
            fft_buffer[i] = Complex {
                re: audio[start + i] * window[i],
                im: 0.0,
            };
        }
        for i in WIN_LENGTH..N_FFT {
            fft_buffer[i] = Complex { re: 0.0, im: 0.0 };
        }

        fft.process(&mut fft_buffer);

        let power: Vec<f32> = fft_buffer[..n_fft_bins]
            .iter()
            .map(|c| c.re * c.re + c.im * c.im)
            .collect();

        for m in 0..N_MELS {
            let mut val = 0.0f32;
            for k in 0..n_fft_bins {
                val += power[k] * mel_filters[m][k];
            }
            mel_spec[frame_idx][m] = val.max(1e-5).ln();
        }
    }

    let mut features = Array3::<f32>::zeros((1, n_frames, N_MELS));
    for t in 0..n_frames {
        for m in 0..N_MELS {
            features[[0, t, m]] = mel_spec[t][m];
        }
    }

    let attention_mask = Array2::from_elem((1, n_frames), 1i32);

    Ok((features, attention_mask))
}

fn build_mel_filterbank(n_mels: usize, n_fft_bins: usize, sample_rate: usize) -> Vec<Vec<f32>> {
    const N_FFT: usize = 512;
    let hz_to_mel = |hz: f64| -> f64 { 1127.0 * (1.0 + hz / 700.0).ln() };
    let mel_to_hz = |mel: f64| -> f64 { 700.0 * ((mel / 1127.0).exp() - 1.0) };

    let mel_min = hz_to_mel(125.0);
    let mel_max = hz_to_mel(7500.0);

    let mel_points: Vec<f64> = (0..=n_mels + 1)
        .map(|i| mel_min + (mel_max - mel_min) * i as f64 / (n_mels + 1) as f64)
        .map(|m| mel_to_hz(m))
        .collect();

    let bin_points: Vec<usize> = mel_points
        .iter()
        .map(|&f| ((f * N_FFT as f64 / sample_rate as f64).round() as usize).min(n_fft_bins - 1))
        .collect();

    let mut filters = vec![vec![0.0f32; n_fft_bins]; n_mels];

    for m in 0..n_mels {
        let left = bin_points[m];
        let center = bin_points[m + 1];
        let right = bin_points[m + 2];

        for k in left..center {
            if center > left {
                filters[m][k] = ((k as f64 - left as f64) / (center as f64 - left as f64)) as f32;
            }
        }
        for k in center..=right {
            if right > center {
                filters[m][k] =
                    ((right as f64 - k as f64) / (right as f64 - center as f64)) as f32;
            }
        }
    }

    filters
}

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
        let mut best_id = 0;
        let mut best_val = f32::NEG_INFINITY;
        for v in 0..vocab_size {
            let val = logits[offset + v];
            if val > best_val {
                best_val = val;
                best_id = v;
            }
        }

        if best_id != blank_id && best_id != last_token_id {
            if best_id < vocab.len() {
                let token = &vocab[best_id];
                if token.starts_with('\u{2581}') {
                    let word = &token[3..];
                    if !word.is_empty() && !result.is_empty() {
                        result.push(' ');
                    }
                    result.push_str(word);
                } else {
                    result.push_str(token);
                }
            }
        }
        last_token_id = best_id;
    }

    let text = result.trim().to_string();
    text.trim_end_matches("</s>").trim().to_string()
}
