/**
 * Whisper audio capture + transcription utilities.
 *
 * Desktop (Tauri): captures mic PCM via Web Audio API → 16 kHz mono f32
 *   → whisper.cpp inference → transcript delivered chunk-by-chunk in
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

// ── PCM helpers ─────────────────────────────────────────────────────────────

function mergeFloat32(chunks: Float32Array[]): Float32Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const merged = new Float32Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  return merged;
}

function resampleFloat32(
  input: Float32Array,
  fromRate: number,
  toRate: number
): Float32Array {
  if (fromRate === toRate) return input;
  const outLen = Math.ceil((input.length / fromRate) * toRate);
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const srcIdx = (i * fromRate) / toRate;
    const i0 = Math.floor(srcIdx);
    const i1 = Math.min(i0 + 1, input.length - 1);
    const t = srcIdx - i0;
    out[i] = input[i0]! * (1 - t) + input[i1]! * t;
  }
  return out;
}

// ── WhisperRecorder: chunked real-time transcription via Tauri ───────────────
//
// Uses ScriptProcessorNode for cross-platform PCM capture (WebView2 + WKWebView).
// MediaRecorder + blob decode is unreliable on macOS where only audio/mp4 is
// available and fragments cannot be concatenated for decodeAudioData.

export interface WhisperCallbacks {
  /** Called with the transcript of each processed chunk */
  onChunk: (text: string) => void;
  /** Called when a chunk starts or finishes processing */
  onProcessing: (active: boolean) => void;
  /** Called on per-chunk failures; fatal after MAX_CONSECUTIVE_ERRORS */
  onError?: (msg: string) => void;
}

const CHUNK_INTERVAL_MS = 4000;
const MIN_SAMPLES = 3200; // ~0.2 s at 16 kHz
const MAX_CONSECUTIVE_ERRORS = 3;

export class WhisperRecorder {
  private audioCtx: AudioContext | null = null;
  private processor: ScriptProcessorNode | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private silentGain: GainNode | null = null;
  private pcmChunks: Float32Array[] = [];
  private sampleRate = 48000;
  private stream: MediaStream | null = null;
  private intervalId: ReturnType<typeof setInterval> | null = null;
  private callbacks: WhisperCallbacks | null = null;
  private stopped = false;
  private consecutiveErrors = 0;

  async start(callbacks: WhisperCallbacks): Promise<void> {
    this.callbacks = callbacks;
    this.stopped = false;
    this.pcmChunks = [];
    this.consecutiveErrors = 0;

    this.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    this.audioCtx = new AudioContext();
    this.sampleRate = this.audioCtx.sampleRate;

    this.source = this.audioCtx.createMediaStreamSource(this.stream);
    this.processor = this.audioCtx.createScriptProcessor(4096, 1, 1);
    this.processor.onaudioprocess = (ev) => {
      if (this.stopped) return;
      this.pcmChunks.push(new Float32Array(ev.inputBuffer.getChannelData(0)));
    };

    // Route through zero-gain node so onaudioprocess fires without speaker output
    this.silentGain = this.audioCtx.createGain();
    this.silentGain.gain.value = 0;
    this.source.connect(this.processor);
    this.processor.connect(this.silentGain);
    this.silentGain.connect(this.audioCtx.destination);

    this.intervalId = setInterval(() => void this.flushChunk(), CHUNK_INTERVAL_MS);
  }

  private async flushChunk(): Promise<void> {
    if (!this.pcmChunks.length || !this.callbacks) return;
    const raw = mergeFloat32(this.pcmChunks.splice(0));
    this.callbacks.onProcessing(true);
    try {
      const pcm = resampleFloat32(raw, this.sampleRate, 16000);
      if (pcm.length < MIN_SAMPLES) return;
      const text = await transcribeAudio(Array.from(pcm), "en");
      this.consecutiveErrors = 0;
      if (text.trim()) {
        this.callbacks.onChunk(text.trim());
      }
    } catch (err) {
      this.consecutiveErrors += 1;
      const msg = err instanceof Error ? err.message : "Transcription failed";
      this.callbacks.onError?.(msg);
      if (this.consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
        this.callbacks.onError?.(`Dictation stopped after repeated errors: ${msg}`);
        await this.stop();
      }
    } finally {
      if (!this.stopped) this.callbacks?.onProcessing(false);
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }

    try {
      if (this.pcmChunks.length > 0) {
        await this.flushChunk();
      }
    } catch {
      // final flush errors are non-fatal on stop
    }

    this.processor?.disconnect();
    this.source?.disconnect();
    this.silentGain?.disconnect();
    this.stream?.getTracks().forEach((t) => t.stop());
    if (this.audioCtx && this.audioCtx.state !== "closed") {
      await this.audioCtx.close();
    }

    this.processor = null;
    this.source = null;
    this.silentGain = null;
    this.stream = null;
    this.audioCtx = null;
    this.callbacks?.onProcessing(false);
  }

  isRecording(): boolean {
    return !this.stopped && this.audioCtx !== null;
  }
}

// ── WebSpeechRecorder: Web Speech API (browser/web mode) ─────────────────────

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
