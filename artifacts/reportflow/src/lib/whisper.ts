/**
 * Whisper audio capture + transcription utilities.
 *
 * Desktop (Tauri): captures mic → PCM f32 16 kHz mono → whisper.cpp
 * Web fallback:    uses Web Speech API (Chrome/Edge only)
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
  // Decode the audio blob at any sample rate
  const arrayBuffer = await blob.arrayBuffer();
  const audioCtx = new AudioContext();
  const decoded = await audioCtx.decodeAudioData(arrayBuffer);
  audioCtx.close();

  const targetSampleRate = 16000;
  const numFrames = Math.ceil(
    (decoded.length / decoded.sampleRate) * targetSampleRate
  );

  // Offline context to resample
  const offlineCtx = new OfflineAudioContext(1, numFrames, targetSampleRate);
  const source = offlineCtx.createBufferSource();
  source.buffer = decoded;
  source.connect(offlineCtx.destination);
  source.start(0);
  const rendered = await offlineCtx.startRendering();
  return rendered.getChannelData(0); // mono Float32Array at 16 kHz
}

// ── WhisperRecorder: records mic and sends PCM to Tauri command ──────────────

export class WhisperRecorder {
  private mediaRecorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private stream: MediaStream | null = null;

  async start(): Promise<void> {
    this.chunks = [];
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    // Prefer audio/webm for broadest support; browser picks if unsupported
    const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
      ? "audio/webm;codecs=opus"
      : "audio/webm";
    this.mediaRecorder = new MediaRecorder(this.stream, { mimeType });
    this.mediaRecorder.ondataavailable = (e) => {
      if (e.data.size > 0) this.chunks.push(e.data);
    };
    this.mediaRecorder.start(200); // collect every 200 ms
  }

  async stop(language?: string): Promise<string> {
    if (!this.mediaRecorder || !this.stream) {
      throw new Error("Recorder not started");
    }

    return new Promise((resolve, reject) => {
      this.mediaRecorder!.onstop = async () => {
        try {
          const blob = new Blob(this.chunks, { type: "audio/webm" });
          const pcmFloat32 = await resampleTo16kHzMono(blob);
          // Tauri needs a regular Array<number> (JSON-serializable)
          const pcmArray = Array.from(pcmFloat32);
          const transcript = await transcribeAudio(pcmArray, language ?? "en");
          resolve(transcript);
        } catch (err) {
          reject(err);
        } finally {
          this.stream!.getTracks().forEach((t) => t.stop());
          this.stream = null;
        }
      };
      this.mediaRecorder!.stop();
    });
  }

  isRecording(): boolean {
    return this.mediaRecorder?.state === "recording";
  }
}

// ── WebSpeechRecorder: Web Speech API (browser/web mode) ────────────────────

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

// ── Unified factory ──────────────────────────────────────────────────────────

/**
 * Returns true if whisper.cpp local transcription is available
 * (i.e. running in Tauri with the model downloaded).
 */
export function canUseWhisper(): boolean {
  return isTauri();
}
