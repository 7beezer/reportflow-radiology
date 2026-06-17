/**
 * Desktop dictation via Rust pipeline (cpal + MedASR ONNX) and Web Speech API fallback.
 *
 * Tauri architecture (identical on macOS / Windows / Linux):
 *   cpal mic thread → ring buffer → VAD → inference thread → stabilizer → events → UI
 */

import { isTauri, startDictation, stopDictation } from "./backend";

// ── Web Speech API fallback (browser only) ───────────────────────────────────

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

export interface MedasrCallbacks {
  onTranscript: (full: string, tentative: string) => void;
  onProcessing: (active: boolean) => void;
  onError?: (msg: string) => void;
}

interface DictationUpdatePayload {
  full: string;
  tentative: string;
  processing: boolean;
}

/** Rust-native streaming dictation — same pipeline on all desktop OSes. */
export class MedasrRecorder {
  private callbacks: MedasrCallbacks | null = null;
  private unlistenUpdate: (() => void) | null = null;
  private unlistenError: (() => void) | null = null;
  private active = false;

  async start(callbacks: MedasrCallbacks, deviceName?: string): Promise<void> {
    this.callbacks = callbacks;
    this.active = true;

    const { listen } = await import("@tauri-apps/api/event");

    this.unlistenUpdate = await listen<DictationUpdatePayload>(
      "dictation-update",
      (event) => {
        if (!this.active || !this.callbacks) return;
        const { full, tentative, processing } = event.payload;
        this.callbacks.onTranscript(full, tentative);
        this.callbacks.onProcessing(processing);
      },
    );

    this.unlistenError = await listen<string>("dictation-error", (event) => {
      if (!this.active || !this.callbacks) return;
      this.callbacks.onError?.(event.payload);
      if (event.payload.startsWith("Dictation stopped")) {
        void this.cleanup();
      }
    });

    await startDictation(deviceName);
  }

  /** Non-blocking stop — sends stop signal and returns immediately. */
  async stop(): Promise<void> {
    if (!this.active) return;
    this.active = false;
    // Fire-and-forget — don't await the thread join
    stopDictation().catch(() => {});
    await this.cleanup();
  }

  private async cleanup(): Promise<void> {
    this.unlistenUpdate?.();
    this.unlistenError?.();
    this.unlistenUpdate = null;
    this.unlistenError = null;
    this.callbacks?.onProcessing(false);
    this.callbacks = null;
    this.active = false;
  }

  isRecording(): boolean {
    return this.active;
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
        "Voice input is not supported in this browser. Use Chrome or Edge.",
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

export function canUseMedasr(): boolean {
  return isTauri();
}

/** Backwards compatibility alias */
export const canUseWhisper = canUseMedasr;
export const WhisperRecorder = MedasrRecorder;
export type WhisperCallbacks = MedasrCallbacks;
