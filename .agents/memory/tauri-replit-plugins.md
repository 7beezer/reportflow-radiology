---
name: Tauri white screen / Replit plugins conflict
description: Why the Tauri desktop app shows a white screen when built inside the Replit environment, and how to fix it.
---

## Rule
Replit's Vite plugins (`@replit/vite-plugin-runtime-error-modal`, `@replit/vite-plugin-cartographer`, `@replit/vite-plugin-dev-banner`) inject browser-specific JS/HTML that breaks the Tauri webview, causing a white screen on startup (with the UI visible only for a sub-second on hard refresh).

## Fix
In `vite.config.ts`, guard the Replit plugin block with a Tauri detection check **before** the `REPL_ID` check:

```typescript
const isTauriBuild =
  process.env.TAURI_ENV_TARGET_TRIPLE !== undefined ||
  process.env.TAURI_DEBUG !== undefined ||
  process.env.TAURI !== undefined;

...(!isBuild && !isTauriBuild && process.env.REPL_ID !== undefined
  ? [ /* Replit plugins */ ]
  : [])
```

Tauri sets `TAURI_ENV_TARGET_TRIPLE` during `cargo tauri dev` and `cargo tauri build`. The `beforeDevCommand` in `tauri.conf.json` runs Vite inside the Replit container, so `REPL_ID` is set — without the guard, Replit plugins load and break the webview.

**Why:** The `beforeDevCommand` (`pnpm exec cross-env PORT=24567 BASE_PATH=/ vite ...`) runs inside the Replit environment, so `REPL_ID` is always defined when building for Tauri on Replit.
