/**
 * Streaming dictation pipeline for Tauri (whisper.cpp) and Web Speech API fallback.
 *
 * Architecture:
 *   Mic → ring buffer → VAD → sliding-window whisper worker → stabilizer → UI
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

function rmsEnergy(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i]! * samples[i]!;
  return Math.sqrt(sum / samples.length);
}

// ── Ring buffer (fixed 10 s @ 16 kHz) ───────────────────────────────────────

const TARGET_SAMPLE_RATE = 16000;
const RING_BUFFER_SECONDS = 10;
const RING_CAPACITY = TARGET_SAMPLE_RATE * RING_BUFFER_SECONDS;

class AudioRingBuffer {
  private readonly buffer = new Float32Array(RING_CAPACITY);
  private writePos = 0;
  private filled = 0;

  push(samples: Float32Array): void {
    for (let i = 0; i < samples.length; i++) {
      this.buffer[this.writePos] = samples[i]!;
      this.writePos = (this.writePos + 1) % RING_CAPACITY;
      this.filled = Math.min(this.filled + 1, RING_CAPACITY);
    }
  }

  lastNSamples(count: number): Float32Array {
    const n = Math.min(count, this.filled);
    const out = new Float32Array(n);
    let readPos = (this.writePos - n + RING_CAPACITY) % RING_CAPACITY;
    for (let i = 0; i < n; i++) {
      out[i] = this.buffer[readPos]!;
      readPos = (readPos + 1) % RING_CAPACITY;
    }
    return out;
  }

  get length(): number {
    return this.filled;
  }

  clear(): void {
    this.writePos = 0;
    this.filled = 0;
  }
}

// ── Energy-based VAD (WebRTC-style thresholds, no extra deps) ───────────────

const VAD_SPEECH_THRESHOLD = 0.012;
const VAD_SILENCE_THRESHOLD = 0.006;
const VAD_MIN_SPEECH_FRAMES = 2;
const VAD_END_SILENCE_FRAMES = 8;

class EnergyVAD {
  private speechFrames = 0;
  private silenceFrames = 0;
  private speaking = false;

  process(samples: Float32Array): { isSpeech: boolean; phraseEnded: boolean } {
    const energy = rmsEnergy(samples);
    const isSpeech = this.speaking
      ? energy > VAD_SILENCE_THRESHOLD
      : energy > VAD_SPEECH_THRESHOLD;

    if (isSpeech) {
      this.speechFrames += 1;
      this.silenceFrames = 0;
      if (!this.speaking && this.speechFrames >= VAD_MIN_SPEECH_FRAMES) {
        this.speaking = true;
      }
      return { isSpeech: this.speaking, phraseEnded: false };
    }

    this.speechFrames = 0;
    if (this.speaking) {
      this.silenceFrames += 1;
      if (this.silenceFrames >= VAD_END_SILENCE_FRAMES) {
        this.speaking = false;
        this.silenceFrames = 0;
        return { isSpeech: false, phraseEnded: true };
      }
      return { isSpeech: true, phraseEnded: false };
    }

    return { isSpeech: false, phraseEnded: false };
  }

  reset(): void {
    this.speechFrames = 0;
    this.silenceFrames = 0;
    this.speaking = false;
  }
}

// ── Transcript stabilizer (committed + tentative) ───────────────────────────

class TranscriptStabilizer {
  private committed = "";
  private tentative = "";
  private lastDecode = "";

  reset(): void {
    this.committed = "";
    this.tentative = "";
    this.lastDecode = "";
  }

  /** Commit all tentative text (e.g. on phrase end / stop). */
  finalizePhrase(): void {
    if (this.tentative) {
      this.committed = joinText(this.committed, this.tentative);
      this.tentative = "";
    }
    this.lastDecode = "";
  }

  update(decode: string): { full: string; committed: string; tentative: string; changed: boolean } {
    const normalized = decode.trim();
    if (!normalized) {
      return { full: this.full(), committed: this.committed, tentative: this.tentative, changed: false };
    }

    const prevWords = this.lastDecode ? this.lastDecode.split(/\s+/) : [];
    const currWords = normalized.split(/\s+/);

    let stableLen = 0;
    for (let i = 0; i < Math.min(prevWords.length, currWords.length); i++) {
      if (prevWords[i] === currWords[i]) stableLen = i + 1;
      else break;
    }

    const stableText = currWords.slice(0, stableLen).join(" ");
    const newTentative = currWords.slice(stableLen).join(" ");

    const prevFull = this.full();
    if (stableText) {
      this.committed = joinText(this.committed, stableText);
    }
    this.tentative = newTentative;
    this.lastDecode = normalized;

    const full = this.full();
    return {
      full,
      committed: this.committed,
      tentative: this.tentative,
      changed: full !== prevFull,
    };
  }

  full(): string {
    return joinText(this.committed, this.tentative);
  }

  getTentative(): string {
    return this.tentative;
  }
}

function joinText(a: string, b: string): string {
  if (!a) return b;
  if (!b) return a;
  return `${a} ${b}`;
}

// ── Streaming WhisperRecorder ─────────────────────────────────────────────────

export interface WhisperCallbacks {
  /** Stable + tentative transcript for the current dictation session */
  onTranscript: (full: string, tentative: string) => void;
  /** Called when a decode pass starts or finishes */
  onProcessing: (active: boolean) => void;
  /** Called on per-decode failures; fatal after MAX_CONSECUTIVE_ERRORS */
  onError?: (msg: string) => void;
}

const DECODE_INTERVAL_MS = 800;
const WINDOW_SECONDS = 4;
const WINDOW_SAMPLES = TARGET_SAMPLE_RATE * WINDOW_SECONDS;
const MIN_DECODE_SAMPLES = TARGET_SAMPLE_RATE * 0.4;
const MAX_CONSECUTIVE_ERRORS = 4;

export class WhisperRecorder {
  private audioCtx: AudioContext | null = null;
  private processor: ScriptProcessorNode | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private silentGain: GainNode | null = null;
  private stream: MediaStream | null = null;
  private intervalId: ReturnType<typeof setInterval> | null = null;
  private callbacks: WhisperCallbacks | null = null;
  private stopped = false;
  private consecutiveErrors = 0;
  private decoding = false;
  private hadSpeech = false;

  private readonly ring = new AudioRingBuffer();
  private readonly vad = new EnergyVAD();
  private readonly stabilizer = new TranscriptStabilizer();
  private captureSampleRate = 48000;

  async start(callbacks: WhisperCallbacks): Promise<void> {
    this.callbacks = callbacks;
    this.stopped = false;
    this.consecutiveErrors = 0;
    this.decoding = false;
    this.hadSpeech = false;
    this.ring.clear();
    this.vad.reset();
    this.stabilizer.reset();

    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    this.audioCtx = new AudioContext();
    this.captureSampleRate = this.audioCtx.sampleRate;

    this.source = this.audioCtx.createMediaStreamSource(this.stream);
    this.processor = this.audioCtx.createScriptProcessor(2048, 1, 1);
    this.processor.onaudioprocess = (ev) => {
      if (this.stopped) return;
      const raw = ev.inputBuffer.getChannelData(0);
      const pcm = resampleFloat32(new Float32Array(raw), this.captureSampleRate, TARGET_SAMPLE_RATE);
      this.ring.push(pcm);
      const vadResult = this.vad.process(pcm);
      if (vadResult.isSpeech) this.hadSpeech = true;
      if (vadResult.phraseEnded) {
        this.stabilizer.finalizePhrase();
        this.hadSpeech = false;
        this.notifyTranscript("");
      }
    };

    this.silentGain = this.audioCtx.createGain();
    this.silentGain.gain.value = 0;
    this.source.connect(this.processor);
    this.processor.connect(this.silentGain);
    this.silentGain.connect(this.audioCtx.destination);

    this.intervalId = setInterval(() => void this.decodeWindow(), DECODE_INTERVAL_MS);
  }

  private notifyTranscript(tentative?: string): void {
    this.callbacks?.onTranscript(
      this.stabilizer.full(),
      tentative ?? this.stabilizer.getTentative(),
    );
  }

  private async decodeWindow(): Promise<void> {
    if (this.stopped || this.decoding || !this.callbacks) return;
    if (!this.hadSpeech && this.ring.length < MIN_DECODE_SAMPLES) return;

    const windowPcm = this.ring.lastNSamples(WINDOW_SAMPLES);
    if (windowPcm.length < MIN_DECODE_SAMPLES) return;

    this.decoding = true;
    this.callbacks.onProcessing(true);
    try {
      const text = await transcribeAudio(
        Array.from(windowPcm),
        "en",
        this.stabilizer.full() || undefined,
      );
      this.consecutiveErrors = 0;
      if (text.trim()) {
        const result = this.stabilizer.update(text.trim());
        if (result.changed) this.notifyTranscript(result.tentative);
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
      this.decoding = false;
      if (!this.stopped) this.callbacks?.onProcessing(false);
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }

    if (!this.decoding && this.ring.length >= MIN_DECODE_SAMPLES) {
      try {
        await this.decodeWindow();
      } catch {
        /* non-fatal */
      }
    }

    this.stabilizer.finalizePhrase();
    this.notifyTranscript("");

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
