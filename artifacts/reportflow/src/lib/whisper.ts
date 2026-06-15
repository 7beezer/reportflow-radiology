/**
 * Whisper audio capture + transcription utilities.
 *
 * Desktop (Tauri): captures mic in 4-second rolling chunks → PCM f32 16 kHz
 *   mono → whisper.cpp inference → transcript delivered chunk-by-chunk in
 *   real time via callbacks.
 * Web fallback:    uses Web Speech API (Chrome/Edge only) with interim results.
 */

import { isTauri, transcribeAudio } from "./backend";

// ── Web Speech API fallback ──────────────────────────────────────────────────

interface SpeechRecognitionEvent extends Event {
  resultIndex: number;
  results: SpeechRecognitionResultList;
}

interface SpeechRecognitionErrorEvent extends Event {
  error: string;
}

interface SpeechRecognitionInstance extends EventTarget {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  start(): void;
  stop(): void;
  onstart: ((ev: Event) => void) | null;
  onend: ((ev: Event) => void) | null;
  onresult: ((ev: SpeechRecognitionEvent) => void) | null;
  onerror: ((ev: SpeechRecognitionErrorEvent) => void) | null;
}

declare global {
  interface Window {
    SpeechRecognition?: new () => SpeechRecognitionInstance;
    webkitSpeechRecognition?: new () => SpeechRecognitionInstance;
  }
}

export type TranscriptCallback = (text: string, isFinal: boolean) => void;
export type ErrorCallback = (msg: string) => void;

// ── Resample audio to 16 kHz mono Float32 for whisper ───────────────────────

async function resampleTo16kHzMono(blob: Blob): Promise<Float32Array> {
  const arrayBuffer = await blob.arrayBuffer();
  const audioCtx = new AudioContext();
  const decoded = await audioCtx.decodeAudioData(arrayBuffer);
  audioCtx.close();

  const targetSampleRate = 16000;
  const numFrames = Math.ceil(
    (decoded.length / decoded.sampleRate) * targetSampleRate
  );

  const offlineCtx = new OfflineAudioContext(1, numFrames, targetSampleRate);
  const source = offlineCtx.createBufferSource();
  source.buffer = decoded;
  source.connect(offlineCtx.destination);
  source.start(0);
  const rendered = await offlineCtx.startRendering();
  return rendered.getChannelData(0);
}

// ── WhisperRecorder: chunked real-time transcription via Tauri ───────────────
//
// Audio is sliced into 4-second windows. Each window is resampled and sent
// to whisper.cpp. Transcripts arrive via `onChunk` callback while recording
// is still active — text appears in the UI in near-real time.

export interface WhisperCallbacks {
  /** Called with the transcript of each processed chunk */
  onChunk: (text: string) => void;
  /** Called when a chunk starts or finishes processing */
  onProcessing: (active: boolean) => void;
}

const CHUNK_INTERVAL_MS = 4000; // process every 4 seconds
const MIN_SAMPLES = 3200;       // ~0.2 s at 16 kHz — skip silent/tiny chunks

export class WhisperRecorder {
  private mediaRecorder: MediaRecorder | null = null;
  private pendingChunks: Blob[] = [];
  private recordedMimeType = "audio/webm";
  private stream: MediaStream | null = null;
  private intervalId: ReturnType<typeof setInterval> | null = null;
  private callbacks: WhisperCallbacks | null = null;
  private stopped = false;

  async start(callbacks: WhisperCallbacks): Promise<void> {
    this.callbacks = callbacks;
    this.stopped = false;
    this.pendingChunks = [];

    this.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    // Prefer webm/opus (Chromium/WebView2/Linux), fall back to mp4 (macOS WKWebView),
    // then empty string so the browser picks its own native default.
    const mimeType =
      MediaRecorder.isTypeSupported("audio/webm;codecs=opus") ? "audio/webm;codecs=opus" :
      MediaRecorder.isTypeSupported("audio/webm") ? "audio/webm" :
      MediaRecorder.isTypeSupported("audio/mp4") ? "audio/mp4" :
      "";
    this.recordedMimeType = mimeType || "audio/webm";
    this.mediaRecorder = new MediaRecorder(this.stream, mimeType ? { mimeType } : undefined);
    this.mediaRecorder.ondataavailable = (e) => {
      if (e.data.size > 0) this.pendingChunks.push(e.data);
    };
    this.mediaRecorder.start(200);

    // Flush a chunk every CHUNK_INTERVAL_MS
    this.intervalId = setInterval(() => void this.flushChunk(), CHUNK_INTERVAL_MS);
  }

  /** Pull pending audio blobs, resample, run whisper, fire onChunk. */
  private async flushChunk(): Promise<void> {
    if (!this.pendingChunks.length || !this.callbacks) return;
    const blobs = this.pendingChunks.splice(0); // take all, clear
    this.callbacks.onProcessing(true);
    try {
      const blob = new Blob(blobs, { type: this.recordedMimeType });
      const pcm = await resampleTo16kHzMono(blob);
      if (pcm.length < MIN_SAMPLES) return; // too short / silent
      const text = await transcribeAudio(Array.from(pcm), "en");
      if (text.trim()) {
        this.callbacks.onChunk(text.trim());
      }
    } catch {
      // suppress per-chunk errors — don't crash the whole session
    } finally {
      if (!this.stopped) this.callbacks?.onProcessing(false);
    }
  }

  /** Stop recording, flush any remaining audio, then resolve. */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
    if (!this.mediaRecorder || !this.stream) return;

    return new Promise<void>((resolve, reject) => {
      this.mediaRecorder!.onstop = async () => {
        try {
          // Final flush for any audio buffered after the last interval
          if (this.pendingChunks.length > 0) {
            await this.flushChunk();
          }
          resolve();
        } catch (err) {
          reject(err);
        } finally {
          this.stream?.getTracks().forEach((t) => t.stop());
          this.stream = null;
          this.callbacks?.onProcessing(false);
        }
      };
      this.mediaRecorder!.stop();
    });
  }

  isRecording(): boolean {
    return this.mediaRecorder?.state === "recording";
  }
}

// ── WebSpeechRecorder: Web Speech API (browser/web mode) ─────────────────────
// Delivers both interim (isFinal=false) and final (isFinal=true) results so
// the UI can show live partial text while the user speaks.

export class WebSpeechRecorder {
  private recognition: SpeechRecognitionInstance | null = null;
  private onTranscript: TranscriptCallback;
  private onError: ErrorCallback;

  constructor(onTranscript: TranscriptCallback, onError: ErrorCallback) {
    this.onTranscript = onTranscript;
    this.onError = onError;
  }

  start(): void {
    const SpeechRecognition =
      window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      this.onError(
        "Voice input is not supported in this browser. Use Chrome or Edge."
      );
      return;
    }

    this.recognition = new SpeechRecognition();
    this.recognition.continuous = true;
    this.recognition.interimResults = true;
    this.recognition.lang = "en-US";

    this.recognition.onresult = (ev: SpeechRecognitionEvent) => {
      let interim = "";
      let final = "";
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const r = ev.results[i];
        if (r.isFinal) final += r[0].transcript;
        else interim += r[0].transcript;
      }
      if (final) this.onTranscript(final, true);
      else if (interim) this.onTranscript(interim, false);
    };

    this.recognition.onerror = (ev: SpeechRecognitionErrorEvent) => {
      this.onError(`Speech recognition error: ${ev.error}`);
    };

    this.recognition.start();
  }

  stop(): void {
    this.recognition?.stop();
  }
}

// ── Helpers ──────────────────────────────────────────────────────────────────

export function canUseWhisper(): boolean {
  return isTauri();
}
