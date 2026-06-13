---
name: Tauri dual-mode backend pattern
description: How ReportFlow abstracts HTTP (web dev) vs Tauri invoke (desktop) behind a single backend.ts module
---

ReportFlow supports two runtime modes from a single React codebase:

**Detection:** `isTauri()` checks `typeof window !== 'undefined' && '__TAURI__' in window`.

**Why:** During web development Tauri's bridge is absent, so all calls fall back to HTTP. When the Tauri binary runs, `window.__TAURI__` is injected and `invoke()` is used instead.

**How to apply:** All data access goes through `src/lib/backend.ts`. Each function checks `isTauri()` and calls either `invoke('command_name', args)` or `fetch('/api/...')`. Page components call backend.ts — they never import `@tauri-apps/api` directly or call fetch directly.

The Tauri Rust backend lives in `artifacts/reportflow/src-tauri/src/commands/`. The web backend lives in `artifacts/api-server/src/routes/`. Both implement the same logical API surface.
