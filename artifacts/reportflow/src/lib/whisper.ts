/**
 * Hybrid speech-to-text system:
 * - Web Speech API → live transcription (real-time into the transcription field)
 * - MediaRecorder  → full session audio capture → MedASR ONNX (post-STOP only)
 *
 * KEY ARCHITECTURE:
 * - No VAD, no streaming inference, no WebSocket, no real-time backend
 * - Web Speech API is the ONLY live transcription source
 * - MedASR ONNX runs EXACTLY once per session after STOP
 * - Sessions are independent with clean state reset
 */

// ── Browser audio device enumeration ────────────────────────────────────────

export async function listAudioDevices(): Promise<MediaDeviceInfo[]> {
  try {
    await navigator.mediaDevices.getUserMedia({ audio: true });
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter(d => d.kind === 'audioinput');
  } catch {
    return [];
  }
}

// ── Resample audio to 16kHz mono (for MedASR ONNX) ─────────────────────────

export async function audioBlobToPcmF32(blob: Blob): Promise<Float32Array> {
  const arrayBuffer = await blob.arrayBuffer();
  const audioCtx = new AudioContext();
  try {
    const audioBuffer = await audioCtx.decodeAudioData(arrayBuffer);
    const channelData = audioBuffer.getChannelData(0);
    if (audioBuffer.sampleRate === 16000) return channelData;
    return resampleAudio(channelData, audioBuffer.sampleRate, 16000);
  } finally {
    await audioCtx.close();
  }
}

function resampleAudio(input: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate || input.length === 0) return input;
  const ratio = toRate / fromRate;
  const outLen = Math.ceil(input.length * ratio);
  const output = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const srcIdx = i / ratio;
    const i0 = Math.min(Math.floor(srcIdx), input.length - 1);
    const i1 = Math.min(i0 + 1, input.length - 1);
    const t = srcIdx - i0;
    output[i] = input[i0] * (1 - t) + input[i1] * t;
  }
  return output;
}

// ── Web Speech API types ──────────────────────────────────────────────────────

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
  abort(): void;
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

// ── WebSpeechRecorder ───────────────────────────────────────────────────────
// Manages Web Speech API with continuous mode, auto-restart on end/error,
// and complete transcript rebuilt from scratch on every result event.

export type TranscriptCallback = (displayText: string, finalText: string) => void;
export type ErrorCallback = (msg: string) => void;

export class WebSpeechRecorder {
  private recognition: SpeechRecognitionInstance | null = null;
  private onTranscript: TranscriptCallback;
  private onError: ErrorCallback;
  private active = false;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private currentFinal = '';

  constructor(onTranscript: TranscriptCallback, onError: ErrorCallback) {
    this.onTranscript = onTranscript;
    this.onError = onError;
  }

  get isActive(): boolean {
    return this.active;
  }

  get finalText(): string {
    return this.currentFinal;
  }

  start(): void {
    if (this.active) return;
    this.active = true;
    this.currentFinal = '';

    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      this.onError('Speech recognition not supported in this browser.');
      this.active = false;
      return;
    }

    this.createRecognition(SR);
  }

  private createRecognition(SR: new () => SpeechRecognitionInstance): void {
    if (!this.active) return;

    try {
      const rec = new SR();
      rec.continuous = true;
      rec.interimResults = true;
      rec.lang = 'en-US';

      rec.onresult = (ev: SpeechRecognitionEvent) => {
        if (!this.active) return;
        let final = '';
        let interim = '';
        for (let i = 0; i < ev.results.length; i++) {
          const r = ev.results[i];
          if (r.isFinal) {
            final += r[0].transcript;
          } else {
            interim += r[0].transcript;
          }
        }
        this.currentFinal = final;
        const display = interim ? `${final} ${interim}` : final;
        this.onTranscript(display, final);
      };

      rec.onerror = (ev: SpeechRecognitionErrorEvent) => {
        if (!this.active) return;
        if (ev.error === 'not-allowed' || ev.error === 'audio-capture') {
          this.onError(`Microphone access denied: ${ev.error}`);
          this.active = false;
          return;
        }
        // macOS: system dictation service not enabled
        if (ev.error === 'service-not-allowed') {
          this.onError('service-not-allowed');
          this.active = false;
          return;
        }
        this.scheduleRestart(SR);
      };

      rec.onend = () => {
        if (!this.active) return;
        this.scheduleRestart(SR);
      };

      rec.start();
      this.recognition = rec;
    } catch (err) {
      this.onError(`Failed to start speech recognition: ${err}`);
      this.active = false;
    }
  }

  private scheduleRestart(SR: new () => SpeechRecognitionInstance): void {
    if (!this.active) return;
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = setTimeout(() => {
      if (this.active) {
        this.createRecognition(SR);
      }
    }, 150);
  }

  stop(): void {
    this.active = false;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    try {
      this.recognition?.stop();
    } catch { /* ignore - recognition might already be stopped */ }
    try {
      this.recognition?.abort();
    } catch { /* ignore */ }
    this.recognition = null;
  }

  reset(): void {
    this.stop();
    this.currentFinal = '';
  }
}

// ── AudioCapture ────────────────────────────────────────────────────────────
// Uses MediaRecorder to capture the full dictation session audio.
// Audio is sent to MedASR ONNX ONLY after STOP.

export class AudioCapture {
  private mediaRecorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private stream: MediaStream | null = null;

  async start(deviceId?: string): Promise<void> {
    const constraints: MediaStreamConstraints = {
      audio: deviceId ? { deviceId: { exact: deviceId } } : true,
    };
    this.stream = await navigator.mediaDevices.getUserMedia(constraints);
    this.chunks = [];
    const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
      ? 'audio/webm;codecs=opus'
      : 'audio/webm';
    this.mediaRecorder = new MediaRecorder(this.stream, { mimeType });
    this.mediaRecorder.ondataavailable = (e: BlobEvent) => {
      if (e.data.size > 0) this.chunks.push(e.data);
    };
    this.mediaRecorder.start();
  }

  stop(): Promise<Blob> {
    return new Promise((resolve, reject) => {
      if (!this.mediaRecorder || !this.stream) {
        reject(new Error('AudioCapture not started'));
        return;
      }

      this.mediaRecorder.onstop = () => {
        this.stream?.getTracks().forEach(t => t.stop());
        this.stream = null;
        const blob = new Blob(this.chunks, {
          type: this.mediaRecorder?.mimeType || 'audio/webm',
        });
        this.chunks = [];
        resolve(blob);
      };

      try {
        if (this.mediaRecorder.state !== 'inactive') {
          this.mediaRecorder.stop();
        }
      } catch (e) {
        this.stream?.getTracks().forEach(t => t.stop());
        this.stream = null;
        reject(e);
      }
    });
  }

  cleanup(): void {
    try {
      if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
        this.mediaRecorder.stop();
      }
    } catch { /* ignore */ }
    this.stream?.getTracks().forEach(t => t.stop());
    this.stream = null;
    this.mediaRecorder = null;
    this.chunks = [];
  }
}


