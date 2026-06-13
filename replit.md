# ReportFlow Radiology

A professional, enterprise-grade web radiology dictation and reporting application. Radiologists dictate findings via voice or text, AI structures the raw dictation into a clinical report (Clinical History / Findings / Impression), and finalized reports can be printed or exported as PDF.

## Run & Operate

- `pnpm --filter @workspace/api-server run dev` — run the API server (port 8080)
- `pnpm --filter @workspace/reportflow run dev` — run the frontend (random port, use workflow)
- `pnpm run typecheck` — full typecheck across all packages
- `pnpm run build` — typecheck + build all packages
- `pnpm --filter @workspace/api-spec run codegen` — regenerate API hooks and Zod schemas from the OpenAPI spec
- `pnpm --filter @workspace/db run push` — push DB schema changes (dev only)
- Required env: `DATABASE_URL` — Postgres connection string
- Required env: `OPENROUTER_API_KEY` — for AI structuring (free models available at openrouter.ai)

## Stack

- pnpm workspaces, Node.js 24, TypeScript 5.9
- Frontend: React + Vite + Tailwind CSS v4 + shadcn/ui + Wouter routing + React Query
- API: Express 5
- DB: PostgreSQL + Drizzle ORM
- Validation: Zod (`zod/v4`), `drizzle-zod`
- API codegen: Orval (from OpenAPI spec)
- Build: esbuild (CJS bundle)
- AI: OpenRouter (fetch-based, no SDK needed)
- Voice: Web Speech API (browser-native, no account required)
- Animations: Framer Motion

## Where things live

- `lib/api-spec/openapi.yaml` — OpenAPI spec (source of truth for all endpoints)
- `lib/db/src/schema/` — Drizzle ORM schema (reports, templates, settings tables)
- `lib/api-client-react/src/generated/` — Generated React Query hooks (do not hand-edit)
- `lib/api-zod/src/generated/` — Generated Zod schemas (do not hand-edit)
- `artifacts/api-server/src/routes/` — Express route handlers (reports, templates, settings, ai)
- `artifacts/reportflow/src/pages/` — All page components
- `artifacts/reportflow/src/components/` — Layout + shadcn/ui components

## Architecture decisions

- Contract-first API: OpenAPI spec drives Zod validation and React Query hooks via Orval codegen. Always edit the spec first, then run codegen.
- AI structuring uses OpenRouter via raw fetch (no SDK) with `meta-llama/llama-3.3-70b-instruct:free` as default. Falls back gracefully if the API key is missing.
- Fallback model chain: if primary model returns 429/529 (rate-limited), the route automatically tries `google/gemma-4-31b-it:free` then `meta-llama/llama-3.2-3b-instruct:free`.
- Voice dictation uses the browser's Web Speech API (Chrome/Edge only). Interim results show live during dictation; final text is committed on sentence end.
- Print/PDF export uses `window.print()` with `@media print` CSS — no server-side PDF generation needed.
- Settings (clinic name, radiologist credentials, OpenRouter key, model) are stored in a single-row DB settings table and read server-side on each AI call.

## Product

- **Dashboard**: Stats cards (total/finalized/drafts), recent activity list, modality breakdown donut chart
- **New Report**: Patient info form (name, ID, modality, study type, date) + optional template picker
- **Workspace**: Split-pane dictation editor (left) + structured report (right). Mic button for real-time voice transcription. "Structure with AI" sends raw dictation to OpenRouter and populates Clinical History / Findings / Impression sections. Auto-saves dictation every 1.5s.
- **Report View**: Document-style view of finalized reports, print button for PDF export
- **Reports List**: Searchable/filterable table (by status, modality, patient name/ID), delete
- **Template Library**: 14 built-in system templates across CT/MRI/Ultrasound/X-Ray, plus user-created custom templates
- **Settings**: Clinic profile, radiologist credentials, OpenRouter API key, AI model selector

## User preferences

_Populate as you build — explicit user instructions worth remembering across sessions._

## Gotchas

- After editing any file in `lib/`, run `pnpm run typecheck:libs` before checking artifact typechecks — stale declarations cause spurious errors.
- The OpenRouter free models (`:free` suffix) have upstream rate limits (~22s cooldown per burst). The fallback chain handles this automatically.
- `response_format: { type: "json_object" }` is NOT used — Llama models don't support it. Instead, the server strips markdown code fences from the response before JSON.parse.
- Voice dictation only works in Chrome/Edge (Web Speech API). Safari and Firefox will show a toast error.
- The DB settings table is a single-row table. The `ensureSettings()` helper in the settings route creates a default row if none exists.

## Pointers

- See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details
