/**
 * Backend abstraction layer.
 * In Tauri (desktop): uses Tauri IPC invoke commands.
 * In web (Replit preview / browser): falls through to the HTTP API.
 *
 * All functions return the same shapes so the rest of the app
 * doesn't need to know which mode it's running in.
 */

declare global {
  interface Window {
    /** Tauri v1 / withGlobalTauri */
    __TAURI__?: unknown;
    /** Tauri v2 runtime bridge */
    __TAURI_INTERNALS__?: unknown;
  }
}

/** True when running inside the Tauri desktop shell (Windows, macOS, Linux). */
export const isTauri = () =>
  typeof window !== "undefined" &&
  ("__TAURI_INTERNALS__" in window || "__TAURI__" in window);

// Lazy-load Tauri invoke to avoid crashing in browsers
async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke: tauriInvoke } = await import("@tauri-apps/api/core");
  return tauriInvoke<T>(cmd, args);
}

class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

async function apiFetch<T>(input: RequestInfo, init?: RequestInit): Promise<T> {
  const r = await fetch(input, init);
  if (!r.ok) {
    const text = await r.text().catch(() => r.statusText);
    // Try to extract a clean error message from JSON body like { "error": "..." }
    try {
      const parsed = JSON.parse(text) as Record<string, unknown>;
      if (typeof parsed.error === "string") throw new ApiError(r.status, parsed.error);
    } catch (e) {
      if (e instanceof ApiError) throw e;
    }
    throw new ApiError(r.status, text);
  }
  return r.json() as Promise<T>;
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
  templateId?: number | null;
  rawDictation?: string | null;
  clinicalHistory?: string | null;
  findings?: string | null;
  impression?: string | null;
  structuredContent?: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Lightweight report for list views — omits heavy TEXT fields. */
export interface ReportSummary {
  id: number;
  patientName: string;
  patientId: string;
  modality: string;
  studyType: string;
  studyDate: string;
  status: string;
  templateId?: number | null;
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
  /** Tauri returns isSystem; HTTP API returns isDefault — normalized here */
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
  preferredInputDevice?: string | null;
}

export interface StructuredReport {
  clinicalHistory: string;
  findings: string;
  impression: string;
  structuredContent: string;
}

// ---------- Reports ----------

export async function getReports(): Promise<ReportSummary[]> {
  if (isTauri()) return invoke<ReportSummary[]>("get_reports");
  return apiFetch<ReportSummary[]>("/api/reports");
}

export async function getReport(id: number): Promise<Report> {
  if (isTauri()) return invoke<Report>("get_report", { id });
  return apiFetch<Report>(`/api/reports/${id}`);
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
  return apiFetch<Report>("/api/reports", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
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
    templateId: number | null;
  }>
): Promise<Report> {
  if (isTauri()) return invoke<Report>("update_report", { id, input: data });
  return apiFetch<Report>(`/api/reports/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
}

export async function deleteReport(id: number): Promise<void> {
  if (isTauri()) return invoke<void>("delete_report", { id });
  const r = await fetch(`/api/reports/${id}`, { method: "DELETE" });
  if (!r.ok) throw new ApiError(r.status, r.statusText);
}

export async function finalizeReport(id: number): Promise<Report> {
  if (isTauri()) return invoke<Report>("finalize_report", { id });
  return apiFetch<Report>(`/api/reports/${id}/finalize`, { method: "PATCH" });
}

export async function getReportStats(): Promise<ReportStats> {
  if (isTauri()) return invoke<ReportStats>("get_report_stats");
  const raw = await apiFetch<{ total: number; finalized: number; drafts?: number; draft?: number }>("/api/reports/stats");
  return { total: raw.total, finalized: raw.finalized, draft: raw.draft ?? raw.drafts ?? 0 };
}

export async function structureReport(
  reportId: number,
  input: { rawDictation: string; templateId?: number }
): Promise<StructuredReport> {
  if (isTauri())
    return invoke<StructuredReport>("structure_report", { reportId, input });
  return apiFetch<StructuredReport>(`/api/reports/${reportId}/structure`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

// ---------- Templates ----------

function normalizeTemplate(t: Record<string, unknown>): Template {
  return {
    ...(t as Omit<Template, "isSystem">),
    isSystem: Boolean(t.isSystem ?? t.isDefault ?? false),
  };
}

export async function getTemplates(): Promise<Template[]> {
  if (isTauri()) return invoke<Template[]>("get_templates");
  const raw = await apiFetch<Record<string, unknown>[]>("/api/templates");
  return raw.map(normalizeTemplate);
}

export async function getTemplate(id: number): Promise<Template> {
  if (isTauri()) return invoke<Template>("get_template", { id });
  const raw = await apiFetch<Record<string, unknown>>(`/api/templates/${id}`);
  return normalizeTemplate(raw);
}

export async function createTemplate(input: {
  name: string;
  modality: string;
  description?: string;
  blocks: string;
}): Promise<Template> {
  if (isTauri()) return invoke<Template>("create_template", { input });
  const raw = await apiFetch<Record<string, unknown>>("/api/templates", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return normalizeTemplate(raw);
}

export async function updateTemplate(
  id: number,
  input: { name?: string; modality?: string; description?: string; blocks?: string }
): Promise<Template> {
  if (isTauri()) {
    // Desktop: invoke update_template if available; fall back to error
    try {
      return await invoke<Template>("update_template", { id, input });
    } catch {
      throw new Error("Template editing requires a newer desktop build.");
    }
  }
  const raw = await apiFetch<Record<string, unknown>>(`/api/templates/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return normalizeTemplate(raw);
}

export async function deleteTemplate(id: number): Promise<void> {
  if (isTauri()) return invoke<void>("delete_template", { id });
  const r = await fetch(`/api/templates/${id}`, { method: "DELETE" });
  if (!r.ok) throw new ApiError(r.status, r.statusText);
}

// ---------- Settings ----------

export async function getSettings(): Promise<Settings> {
  if (isTauri()) return invoke<Settings>("get_settings");
  return apiFetch<Settings>("/api/settings");
}

export async function updateSettings(data: Partial<Settings>): Promise<Settings> {
  if (isTauri()) return invoke<Settings>("update_settings", { input: data });
  return apiFetch<Settings>("/api/settings", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
}

// ---------- Voice engine (Tauri-only; web falls back to Web Speech API) ----------

export async function checkMedasrModelReady(): Promise<boolean> {
  if (!isTauri()) return false;
  return invoke<boolean>("medasr_model_ready");
}

export async function ensureMedasrModel(): Promise<string> {
  if (!isTauri()) throw new Error("Voice engine setup requires the desktop app.");
  return invoke<string>("ensure_medasr_model");
}

export async function downloadMedasrModel(): Promise<string> {
  return ensureMedasrModel();
}

export async function listInputDevices(): Promise<string[]> {
  if (!isTauri()) return [];
  return invoke<string[]>("list_input_devices");
}

export async function startDictation(deviceName?: string): Promise<void> {
  if (!isTauri()) throw new Error("Local dictation requires the desktop app.");
  return invoke<void>("start_dictation", { deviceName: deviceName ?? null });
}

export async function stopDictation(): Promise<void> {
  if (!isTauri()) throw new Error("Local dictation requires the desktop app.");
  return invoke<void>("stop_dictation");
}

export async function savePdfBytes(filename: string, bytes: number[]): Promise<boolean> {
  if (!isTauri()) throw new Error("PDF save requires the desktop app.");
  return invoke<boolean>("save_pdf_bytes", { filename, bytes });
}

// ---------- Settings images (header/signature stored on filesystem) ----------

export async function saveSettingsImage(name: string, bytes: number[]): Promise<string> {
  if (!isTauri()) throw new Error("Image storage requires the desktop app.");
  return invoke<string>("save_settings_image", { name, bytes });
}

export async function loadSettingsImage(name: string): Promise<number[] | null> {
  if (!isTauri()) return null;
  const result = await invoke<number[] | null>("load_settings_image", { name });
  return result;
}

export async function deleteSettingsImage(name: string): Promise<void> {
  if (!isTauri()) return;
  return invoke<void>("delete_settings_image", { name });
}

export async function getImagesDir(): Promise<string> {
  if (!isTauri()) return "";
  return invoke<string>("get_images_dir");
}

// Backwards compatibility aliases
export const checkWhisperModelReady = checkMedasrModelReady;
export const downloadWhisperModel = downloadMedasrModel;
