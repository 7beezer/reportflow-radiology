# ReportFlow Radiology

A professional, enterprise-grade radiology dictation and reporting application. Radiologists dictate findings via voice or text, AI structures the raw dictation into a clinical report (Clinical History / Findings / Impression), and finalized reports are exported as a professional vector PDF via `@react-pdf/renderer`. The app runs as a web app today and compiles to a **Tauri desktop app** (macOS/Windows/Linux) for fully private, offline-first operation.

## Run & Operate

### Web (development)
- `pnpm --filter @workspace/api-server run dev` — run Express API server (port 8080, PostgreSQL)
- `pnpm --filter @workspace/reportflow run dev` — run React frontend (use workflow)
- `pnpm run typecheck` — full typecheck across all packages
- `pnpm run build` — typecheck + build all packages
- `pnpm --filter @workspace/api-spec run codegen` — regenerate API hooks and Zod schemas from the OpenAPI spec
- `pnpm --filter @workspace/db run push` — push DB schema changes (dev only)
- Required env: `DATABASE_URL` — Postgres connection string
- Required env: `OPENROUTER_API_KEY` — for AI structuring (free models at openrouter.ai)

### Desktop (Tauri)
- Requires local machine with Rust 1.88+ and Tauri CLI v2
- `cd artifacts/reportflow && cargo tauri dev` — run Tauri desktop app (SQLite, local whisper)
- `cd artifacts/reportflow && cargo tauri build` — build distributable binary
- Whisper model (~244 MB) auto-downloads to `~/.reportflow/models/ggml-small.en.bin` on first use

## Stack

- pnpm workspaces, Node.js 24, TypeScript 5.9
- Frontend: React + Vite + Tailwind CSS v4 + shadcn/ui + Wouter routing + React Query
- Rich-text editor: **Tiptap** (StarterKit + Underline + TextAlign) — Word-like document editor
- PDF export: **@react-pdf/renderer** — vector PDF with Libre Baskerville font, optional header/signature
- Voice: **whisper.cpp via whisper-rs** (desktop, offline) + Web Speech API fallback (Chrome/Edge)
- Web API: Express 5 + PostgreSQL + Drizzle ORM (dev/web mode)
- Desktop backend: **Tauri 2** + **SQLite (rusqlite)** (desktop mode)
- AI: OpenRouter via raw fetch — `meta-llama/llama-3.3-70b-instruct:free` with fallback chain
- Animations: Framer Motion

## Where things live

### Web mode
- `lib/api-spec/openapi.yaml` — OpenAPI spec (source of truth)
- `lib/db/src/schema/` — Drizzle ORM schema (reports, templates, settings tables)
- `lib/api-client-react/src/generated/` — Generated React Query hooks (do not hand-edit)
- `lib/api-zod/src/generated/` — Generated Zod schemas (do not hand-edit)
- `artifacts/api-server/src/routes/` — Express route handlers (reports, templates, settings, ai)

### Desktop mode (Tauri)
- `artifacts/reportflow/src-tauri/src/` — Rust backend
  - `db.rs` — SQLite schema + 14 built-in template seeds
  - `models.rs` — shared Rust data models
  - `commands/` — Tauri command handlers (reports, templates, settings, ai, whisper_cmd)
- `artifacts/reportflow/src-tauri/Cargo.toml` — Rust deps (tauri 2, rusqlite, whisper-rs, reqwest)
- `artifacts/reportflow/src-tauri/tauri.conf.json` — Tauri app configuration

### Frontend (shared)
- `artifacts/reportflow/src/lib/backend.ts` — abstraction layer: `isTauri()` → Tauri invoke; else HTTP
- `artifacts/reportflow/src/lib/whisper.ts` — `WhisperRecorder` (Tauri) / `WebSpeechRecorder` (browser)
- `artifacts/reportflow/src/lib/pdf-export.tsx` — `@react-pdf/renderer` document component
- `artifacts/reportflow/src/pages/` — All page components
- `artifacts/reportflow/src/components/` — Layout + shadcn/ui components

## Architecture decisions

- **Dual-mode backend**: `isTauri()` detects `window.__TAURI__` at runtime. All data calls go through `src/lib/backend.ts` which dispatches to either Tauri invoke commands (desktop) or HTTP fetch (web dev). No per-page conditional code needed.
- **Tiptap editor**: The structured report right pane is a full Tiptap document. Content is stored as HTML in the `structuredContent` field. Separate `clinicalHistory` / `findings` / `impression` fields are kept for backward compatibility and PDF text extraction.
- **PDF export**: `@react-pdf/renderer` generates a real vector PDF in-browser (no server, no screenshot). Includes optional hospital header image and doctor signature image, both stored in `localStorage` as base64.
- **whisper-rs audio pipeline**: JS records with `MediaRecorder` → resamples to 16 kHz mono Float32Array via `OfflineAudioContext` → `Array.from(pcmFloat32)` → `invoke("transcribe_audio")` → Rust whisper.cpp inference → returned transcript string.
- **Header & Signature**: Stored in `localStorage` as base64 data URLs. Shown in the report view and embedded in the PDF. Completely optional — absent means the report renders without them.
- **AI structuring**: OpenRouter via raw fetch; returns JSON `{clinicalHistory, findings, impression, structuredContent}`. `structuredContent` is HTML with h2/h3/p tags that loads directly into Tiptap. Markdown fences stripped before `JSON.parse`. Fallback chain: `llama-3.3-70b-instruct:free` → `gemma-4-31b-it:free` → `llama-3.2-3b-instruct:free`.
- **SQLite (Tauri mode)**: Single-file DB at `~/.reportflow/reportflow.db`. `rusqlite` with `bundled` feature so no system SQLite needed. 14 built-in templates seeded on first run.

## Product

- **Dashboard**: Stats cards (total/finalized/drafts), recent activity list, modality breakdown donut chart
- **New Report**: Patient info form (name, ID, modality, study type, date) + optional template picker
- **Workspace**: Split-pane — raw dictation textarea (left) + Tiptap rich-text structured report (right). Mic button for real-time voice transcription (whisper.cpp on desktop, Web Speech API in browser). "Structure with AI" sends raw dictation to OpenRouter and populates all sections. Auto-saves every 1.5s.
- **Report View**: Professional document-style view with optional hospital header and doctor signature. "Export PDF" button generates a vector PDF via `@react-pdf/renderer`.
- **Reports List**: Searchable/filterable table (by status, modality, patient name/ID), delete
- **Template Library**: 14 built-in system templates across CT/MRI/Ultrasound/X-Ray, plus user-created custom templates
- **Settings**: 4 tabs — Clinic Profile, Header & Signature (image upload + draw/upload signature), AI Configuration, About

## User preferences

_Populate as you build — explicit user instructions worth remembering across sessions._

## Gotchas

- After editing any file in `lib/`, run `pnpm run typecheck:libs` before checking artifact typechecks — stale declarations cause spurious errors.
- The OpenRouter free models (`:free` suffix) have upstream rate limits (~22s cooldown per burst). The fallback chain handles this automatically.
- `response_format: { type: "json_object" }` is NOT used — Llama models don't support it. The server strips markdown code fences from the response before `JSON.parse`.
- Voice dictation (Web Speech API fallback) only works in Chrome/Edge. Safari/Firefox will show a toast error.
- Tiptap `setContent()` second arg changed to `SetContentOptions` in v2 — do NOT pass a raw boolean; omit or pass `{}`.
- Tauri `cargo check` / `cargo build` takes several minutes in Replit (whisper.cpp is a large C++ dependency compiled from source). Run on a local machine for the desktop build.
- The DB settings table (PostgreSQL mode) is a single-row table. The `ensureSettings()` helper creates a default row if none exists.

## Pointers

- See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details
