# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

BheedMeter: live crowd guidance for Pune Metro (Pink Line) from in-coach CCTV. Next.js 15 (App Router) + React 19 + TypeScript + Tailwind 3, zod everywhere, three.js for the 3D train. The README is the detailed reference for env vars, API routes, JSON contracts, Supabase setup and deploy.

## Commands

```bash
npm run dev               # http://localhost:3000 (works with no env vars: full mock mode)
npm test                  # vitest run (tests/**/*.test.ts)
npx vitest run tests/recommend.test.ts      # single file
npx vitest run -t "tie-breaks coaches"       # single test by name
npm run typecheck         # tsc --noEmit
npm run lint              # next lint
npm run build             # next build (standalone output unless on Vercel)
npm run build:artifact    # static demo bundle -> artifact/dist (esbuild + tailwind CLI)

# backend/ (Python inference API)
cd backend && uvicorn server:app --port 8000    # needs GEMINI_API_KEY (+ GOOGLE_GENAI_USE_VERTEXAI=true for Vertex keys)
cd backend && python export_samples.py          # regenerate lib/mock/sample-analyses.json + live-analyses.json + public/coaches/*.jpg
cd backend && python export_samples.py --live-only   # only the live-loop replay (keeps Gemini-computed stills; no key → YOLO-only)

docker compose up -d --build                    # app + inference + Caddy (HTTPS), see README "Single VM"
```

The dev machine is Windows: the default PowerShell is 5.1, which has no `&&`, so run the commands above through the Bash tool (Git Bash) or chain them with `;` in PowerShell. The backend has no test suite; `tests/` only covers the TypeScript side.

Demo entry points: `/`, `/track/DEMO-TICKET-001` (rider), `/manager` (passcode `metro123`). `GET /api/health` reports which subsystems are real vs mock.

## Architecture

**Mock-first, env-gated, never-break.** Every external dependency has a mock and silently falls back to it on missing config *or* runtime error:
- `lib/inference.ts`: proxies to `${INFERENCE_URL}/analyze`, zod-validates `AnalysisResult`, else `lib/mock/analysis.ts`. It returns `{ result, source, error? }` instead of throwing; `/api/analyze` exposes these as the `x-bm-source` and `x-bm-fallback-reason` headers.
- `lib/gemini.ts`: Gemini structured output (insights, chat, rider reasons) with a per-instance TTL cache; else `lib/mock/insights.ts`.
- `lib/store.ts`: Supabase (service-role key, server only) for tickets / cameras / `coach_readings`; else module-level Maps. Supabase errors degrade to memory.

Keep this pattern when adding features: new external calls need a mock path and must not throw to the UI.

**Data flow for train state.** `lib/mock/snapshot.ts` simulates a deterministic baseline `TrainSnapshot` from `lib/mock/config.ts` (stations, trains, coach layouts: placeholders). `lib/train.ts#getSnapshot` overlays any fresh per-coach reading posted to `/api/ingest` (TTL `READING_TTL_MS` = 10 min) on top of the simulation. `lib/rider.ts` builds the `RiderView` for a ticket from that snapshot plus `lib/recommend.ts`.

**Single source of truth for door colours.** `lib/recommend.ts` (`recommend`, `doorStatus`, `doorStates`) decides the recommended coach/door and the `recommended | standing | crowded` traffic light (green / yellow / red). The rider page, 2D diagrams, the dashboard and the 3D train all consume it; don't re-derive door status elsewhere. `recommend(coaches, { coachNo })` forces the coach the control room selected (dashboard "Riders follow selection" → `POST /api/focus` → memory-only `getRiderFocus` in `lib/store.ts`, 5-min TTL, used by `lib/rider.ts`); pass the same `coachNo` everywhere the recommendation is shown. It's covered by `tests/recommend.test.ts`.

**Schemas.** All wire contracts live in `lib/schemas.ts` (zod + inferred types). Coordinates are normalized 0–1 (`bbox = [x, y, w, h]`), timestamps are IST ISO-8601 (`+05:30`, use `istIso` from `lib/mock/config.ts`). Route handlers validate input with zod and use helpers in `lib/http.ts` (`json` sets `no-store`, `badRequest`, `notFound`).

**Inference server (`backend/`).** `cascade_pipeline.py` is the CV cascade: YOLO11-Pose classifies sitting/standing on the edge, and only low-confidence boxes are face-blurred, batched into one collage and sent to Gemini. `process_image()` is shared by the batch CLI (`main`) and `server.py` (FastAPI), which maps cascade output onto the `AnalysisResult` contract (`frame_from_result`). The response adds optional `media` (the still to display) and `summary` (Gemini advice). `/analyze` without `video_url` analyses the coach's sample still. In mock mode, demo feeds use the pre-computed `lib/mock/sample-analyses.json` (regenerate with `export_samples.py` after changing the backend mapping), and uploaded clips use `simulatedAnalysis`. The Python `AnalyzeIn`/`SeatZoneIn`/`DoorIn` models mirror `lib/schemas.ts`, so keep them in sync. Gemini mode is explicit: `GOOGLE_GENAI_USE_VERTEXAI=true` means Vertex, because an `AQ.` key can belong to either service.

**Live CCTV loop.** `server.py`'s `LiveLoop` runs `live_video_cascade.py`'s reader + scene cache on `backend/demo_videos/` (one clip per coach) on wall-clock ticks every 2.5 s (mid-slot, `t = now mod duration`) and serves `GET /live` (`LiveState` in `lib/schemas.ts`); it starts on the first poll and pauses after 60 s idle. Seat zones / doors are fitted to each scene's letterbox content rect. Next proxies it via `getLive` (`lib/inference.ts`, 1 s cache, replay fallback `lib/mock/live.ts` ← `lib/mock/live-analyses.json`) as `/api/live`, and `lib/train.ts` overlays it on coaches 1–3 of `liveTrainId()` (the demo rider's next train, `lib/live.ts`); readings from a manager's own clip/camera beat it (`readingOverridesLive`). The dashboard plays `public/live/coach-{n}.mp4` (H.264 copies; the originals are mp4v, which browsers can't play) in `VideoOverlay`'s `live` mode, synced to the server clock. Don't put an inline function in SWR's `refreshInterval` (new identity each render resets the timer).

**Video never touches the server.** The manager uploads clips from the browser directly to `${NEXT_PUBLIC_INFERENCE_URL}/upload` (`components/manager/analyzeClient.ts`); the clip plays only locally, and only the resulting JSON is POSTed to `/api/ingest`. Don't add routes that accept or persist video.

**Auth.** `middleware.ts` gates `/manager/*` and the manager APIs (`/api/analyze`, `/api/chat`, `/api/insights/*`, `/api/cameras`, `/api/ingest`, `/api/live`, `/api/focus`, `/api/verify`). Gated pages redirect to `/manager/login?next=…`, and gated APIs return 401 (signed out) or 403 (Google account not allowed). Access = demo passcode cookie (`lib/auth.ts`, `MANAGER_PASSCODE`) OR a Supabase Google session whose email passes `MANAGER_ALLOWED_EMAILS` (`lib/supabase/env.ts`). Both paths must keep working. A new manager-only route must be added to the middleware `matcher`. Rider/ticket/train routes are public. In Docker, Caddy protects the inference API (`/infer/*`) via `forward_auth` to `/api/verify`, which just returns 204 because the middleware does the actual check.

**Server-only boundary.** `lib/store.ts`, `lib/train.ts`, `lib/rider.ts`, `lib/gemini.ts`, `lib/inference.ts` import `server-only`. Pure logic usable in the browser lives in `lib/recommend.ts`, `lib/mock/*`, `lib/schemas.ts`, `lib/i18n.ts`.

**Static demo build (`artifact/`).** `scripts/build-artifact.mjs` bundles the same React components into a server-less page with hash views `#home`, `#rider`, `#admin`. `artifact/mockApi.ts` intercepts `/api/*` in the browser and reimplements the routes using only the pure `lib/mock` + `lib/recommend` modules; `artifact/shims/` replaces `next/link` and `next/dynamic`. **When you change an API route's shape or behaviour, mirror it in `artifact/mockApi.ts`.** Components used by the artifact must not import server-only modules or other Next-only APIs without a shim.

**3D train.** `components/train3d/scene.ts` is plain three.js (orthographic, fixed top-down camera tilted 18°, line-art: flat fills + black outlines, roof view, no interior/people); `Train3D.tsx` is the React wrapper with hover tooltips and click-to-select. Used on the landing hero (`components/landing/LandingTrain.tsx`) and the manager dashboard; the dashboard falls back to 2D `CoachMap` without WebGL. The rider page deliberately uses the 2D `TrainDiagram`, not 3D.

**i18n.** Rider UI supports `en | mr | hi` via `lib/i18n.ts`; `LocalizedText` objects in schemas carry all three. New rider-facing strings need all three languages.

## Design conventions

Light, monochrome UI with a subtle purple accent, font Inter Tight. Green on the train/diagrams is reserved for "board here" (don't use green for livery or decoration). The CCTV video stays in a dark frame on the dashboard. UI primitives are shadcn-style in `components/ui/`; `cn()` is in `lib/utils.ts`. Import alias `@/` maps to the repo root.

## Deploy

Single VM via `docker-compose.yml` (app + `backend/` + Caddy; the app's Gemini key is `GEMINI_API_KEY`, the cascade's is `VERTEX_API_KEY`, which compose passes to the backend as `GEMINI_API_KEY`, with `CASCADE_USE_VERTEXAI` defaulting to true), Vercel (zero config; `output: "standalone"` is skipped when `VERCEL` is set), or Cloud Run via `Dockerfile`. `NEXT_PUBLIC_*` vars are inlined at build time (Docker build args); the server also reads `SUPABASE_URL` / `SUPABASE_ANON_KEY` at runtime. DB schema: `supabase/migrations/0001_init.sql` (RLS on, no public policies; only server routes touch tables).
