use std::sync::mpsc::{self, SyncSender};
use std::sync::OnceLock;

struct WhisperJob {
    pcm: Vec<f32>,
    prompt: Option<String>,
    reply: SyncSender<Result<String, String>>,
}

static WHISPER_TX: OnceLock<mpsc::Sender<WhisperJob>> = OnceLock::new();

pub fn ensure_worker(model_path: &str) -> Result<(), String> {
    if WHISPER_TX.get().is_some() {
        return Ok(());
    }

    let model = model_path.to_string();
    let (tx, rx) = mpsc::channel::<WhisperJob>();
    std::thread::Builder::new()
        .name("whisper-worker".into())
        .spawn(move || worker_loop(&model, rx))
        .map_err(|e| format!("Failed to start whisper worker: {}", e))?;

    WHISPER_TX
        .set(tx)
        .map_err(|_| "Whisper worker already running".to_string())
}

pub fn transcribe(pcm: Vec<f32>, prompt: Option<String>) -> Result<String, String> {
    let tx = WHISPER_TX.get().ok_or("Whisper worker not initialized")?;
    let (reply_tx, reply_rx) = mpsc::sync_channel(1);
    tx.send(WhisperJob {
        pcm,
        prompt,
        reply: reply_tx,
    })
    .map_err(|e| format!("Whisper worker channel closed: {}", e))?;
    reply_rx.recv().map_err(|e| e.to_string())?
}

fn worker_loop(model_str: &str, rx: mpsc::Receiver<WhisperJob>) {
    use whisper_rs::{FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters};

    let ctx = match WhisperContext::new_with_params(model_str, WhisperContextParameters::default()) {
        Ok(c) => c,
        Err(e) => {
            let msg = format!("Failed to load whisper model: {:?}", e);
            while let Ok(job) = rx.recv() {
                let _ = job.reply.send(Err(msg.clone()));
            }
            return;
        }
    };

    for job in rx {
        let result = run_inference(&ctx, &job.pcm, job.prompt.as_deref());
        let _ = job.reply.send(result);
    }
}

fn run_inference(
    ctx: &whisper_rs::WhisperContext,
    pcm: &[f32],
    prompt: Option<&str>,
) -> Result<String, String> {
    use whisper_rs::{FullParams, SamplingStrategy};

    let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
    params.set_language(Some("en"));
    params.set_print_progress(false);
    params.set_print_realtime(false);
    params.set_print_timestamps(false);
    params.set_suppress_blank(true);
    params.set_no_speech_thold(0.55);
    params.set_single_segment(true);
    if let Some(p) = prompt {
        if !p.is_empty() {
            params.set_initial_prompt(p);
        }
    }

    let mut state = ctx.create_state().map_err(|e| format!("{:?}", e))?;
    state
        .full(params, pcm)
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
}
