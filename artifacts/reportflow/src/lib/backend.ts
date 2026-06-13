/**
 * Backend abstraction layer.
 * In Tauri (desktop): uses Tauri IPC invoke commands.
 * In web (Replit preview / browser): falls through to the HTTP API.
 *
 * All functions return the same shapes so the rest of the app
 * doesn't need to know which mode it's running in.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
declare global { interface Window { __TAURI__?: unknown } }

export const isTauri = () =>
  typeof window !== "undefined" && "__TAURI__" in window;

// Lazy-load Tauri invoke to avoid crashing in browsers
async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke: tauriInvoke } = await import("@tauri-apps/api/core");
  return tauriInvoke<T>(cmd, args);
}

// ---------- Report types (mirrors Rust models + existing OpenAPI types) ----------
export interface Report {
  id: number;
  patientName: string;
  patientId: string;
  modality: string;
  studyType: string;
  studyDate: string;
  status: string;
  rawDictation?: string | null;
  clinicalHistory?: string | null;
  findings?: string | null;
  impression?: string | null;
  structuredContent?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ReportStats {
  total: number;
  finalized: number;
  draft: number;
}

export interface Template {
  id: number;
  name: string;
  modality: string;
  description?: string | null;
  blocks: string;
  isSystem: boolean;
  createdAt: string;
}

export interface Settings {
  id: number;
  clinicName?: string | null;
  radiologistName?: string | null;
  radiologistCredentials?: string | null;
  openrouterApiKey?: string | null;
  defaultModel?: string | null;
}

export interface StructuredReport {
  clinicalHistory: string;
  findings: string;
  impression: string;
  structuredContent: string;
}

// ---------- Reports ----------

export async function getReports(): Promise<Report[]> {
  if (isTauri()) return invoke<Report[]>("get_reports");
  const r = await fetch("/api/reports");
  return r.json();
}

export async function getReport(id: number): Promise<Report> {
  if (isTauri()) return invoke<Report>("get_report", { id });
  const r = await fetch(`/api/reports/${id}`);
  return r.json();
}

export async function createReport(input: {
  patientName: string;
  patientId: string;
  modality: string;
  studyType: string;
  studyDate: string;
  templateId?: number;
}): Promise<Report> {
  if (isTauri()) return invoke<Report>("create_report", { input });
  const r = await fetch("/api/reports", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return r.json();
}

export async function updateReport(
  id: number,
  data: Partial<{
    rawDictation: string;
    clinicalHistory: string;
    findings: string;
    impression: string;
    structuredContent: string;
    status: string;
  }>
): Promise<Report> {
  if (isTauri()) return invoke<Report>("update_report", { id, input: data });
  const r = await fetch(`/api/reports/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  return r.json();
}

export async function deleteReport(id: number): Promise<void> {
  if (isTauri()) return invoke<void>("delete_report", { id });
  await fetch(`/api/reports/${id}`, { method: "DELETE" });
}

export async function finalizeReport(id: number): Promise<Report> {
  if (isTauri()) return invoke<Report>("finalize_report", { id });
  const r = await fetch(`/api/reports/${id}/finalize`, { method: "POST" });
  return r.json();
}

export async function getReportStats(): Promise<ReportStats> {
  if (isTauri()) return invoke<ReportStats>("get_report_stats");
  const r = await fetch("/api/reports/stats");
  return r.json();
}

export async function structureReport(
  reportId: number,
  input: { rawDictation: string; templateId?: number }
): Promise<StructuredReport> {
  if (isTauri())
    return invoke<StructuredReport>("structure_report", {
      reportId,
      input,
    });
  const r = await fetch(`/api/reports/${reportId}/structure`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return r.json();
}

// ---------- Templates ----------

export async function getTemplates(): Promise<Template[]> {
  if (isTauri()) return invoke<Template[]>("get_templates");
  const r = await fetch("/api/templates");
  return r.json();
}

export async function getTemplate(id: number): Promise<Template> {
  if (isTauri()) return invoke<Template>("get_template", { id });
  const r = await fetch(`/api/templates/${id}`);
  return r.json();
}

export async function createTemplate(input: {
  name: string;
  modality: string;
  description?: string;
  blocks: string;
}): Promise<Template> {
  if (isTauri()) return invoke<Template>("create_template", { input });
  const r = await fetch("/api/templates", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return r.json();
}

export async function deleteTemplate(id: number): Promise<void> {
  if (isTauri()) return invoke<void>("delete_template", { id });
  await fetch(`/api/templates/${id}`, { method: "DELETE" });
}

// ---------- Settings ----------

export async function getSettings(): Promise<Settings> {
  if (isTauri()) return invoke<Settings>("get_settings");
  const r = await fetch("/api/settings");
  return r.json();
}

export async function updateSettings(data: Partial<Settings>): Promise<Settings> {
  if (isTauri()) return invoke<Settings>("update_settings", { input: data });
  const r = await fetch("/api/settings", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  return r.json();
}

// ---------- Whisper (Tauri-only; web falls back to Web Speech API) ----------

export async function checkWhisperModelReady(): Promise<boolean> {
  if (!isTauri()) return false;
  return invoke<boolean>("whisper_model_ready");
}

export async function downloadWhisperModel(): Promise<string> {
  if (!isTauri()) throw new Error("Whisper model download requires the desktop app.");
  return invoke<string>("download_whisper_model");
}

export async function transcribeAudio(pcm: number[], language?: string): Promise<string> {
  if (!isTauri()) throw new Error("Local transcription requires the desktop app.");
  return invoke<string>("transcribe_audio", { pcm, language });
}
