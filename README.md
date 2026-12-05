# BheedMeter

**Live crowd guidance for Pune Metro (Pink Line), built from in-coach CCTV.**

BheedMeter turns in-coach camera feeds into two things:

| Who | Page | What they get |
|---|---|---|
| Control-room staff | `/manager` (desktop) | Live feed with detection overlays, top-down coach occupancy maps, Gemini summaries, safety alerts, a crowd forecast and an "Ask the feed" chat |
| Riders | `/track/{ticketId}` (mobile) | Next train at their station, a 3-coach diagram with the **recommended door (green)** and **crowded doors (red)**, in English / मराठी / हिंदी |

**Privacy:** no video is ever stored. Uploaded clips play only in the manager's browser. Only JSON (boxes, counts, events) is sent back and persisted.

The landing page and dashboard show a **static top-down 3D model of the train** (three.js, line-art style: flat fills with black outlines) at a platform. It shows the roof structure: panels and seams, AC units, hatches, vents, gangway bellows, cab noses with windscreens. Doors follow a traffic light: **green** = board here, **yellow** = room to stand, **red** = crowded. Hover a coach or door for details; on the dashboard, click a coach to select it. If WebGL isn't available, the dashboard falls back to 2D coach maps.

The UI is a light, monochrome design with a subtle purple accent, set in Inter Tight.

Everything runs on **mock data by default**. To plug in the real inference server, Gemini or Supabase, you only set environment variables.

---

## Quick start (mock mode)

```bash
npm install
cp .env.example .env.local     # all values optional
npm run dev                    # http://localhost:3000
```

- Landing page: `/`
- Rider view: `/track/DEMO-TICKET-001`
- Manager dashboard: `/manager`. Use the demo passcode `metro123` or **Continue with Google** (once Supabase is configured).

With no env vars set:
- inference returns a deterministic 60-frame mock timeline per coach;
- Gemini routes return realistic templated answers;
- tickets and cameras live in an in-memory store, and `DEMO-TICKET-001` always works.

`GET /api/health` shows which mode each part is in. The same info appears as pills in the dashboard's top bar.

```bash
npm test          # vitest: recommendation logic, mock data, overlay timeline, seat-zone editor, auth helpers
npm run typecheck
npm run lint
```

---

## Environment variables

| Variable | Where | Purpose |
|---|---|---|
| `INFERENCE_URL` | server | Inference server base URL. Empty → built-in mock. `/api/analyze` proxies to `${INFERENCE_URL}/analyze`. |
| `NEXT_PUBLIC_INFERENCE_URL` | browser (build-time) | Same server, for **direct** browser uploads to `${url}/upload`. Empty → no upload, mock result after 1.5 s. |
| `GEMINI_API_KEY` | server | Enables Gemini. Empty → mock summaries, forecast, chat and rider reasons. |
| `GEMINI_MODEL` | server | Default `gemini-2.5-flash`. |
| `NEXT_PUBLIC_APP_URL` | both | Public URL, used to build `track_url` in tickets. Falls back to the request origin. |
| `MANAGER_PASSCODE` | server | Demo passcode for `/manager` (default `metro123`). |
| `SUPABASE_URL` | server | Supabase project URL (persistence). |
| `SUPABASE_SERVICE_ROLE_KEY` | server | Service-role key, used **only** in server routes. Never exposed to the browser. |
| `NEXT_PUBLIC_SUPABASE_URL` | both | Supabase URL for Google sign-in (falls back to `SUPABASE_URL`). |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` / `SUPABASE_ANON_KEY` | both | Anon key for Google sign-in. Use `SUPABASE_ANON_KEY` to provide it at runtime. |
| `MANAGER_ALLOWED_EMAILS` | server | Comma-separated emails and/or `@domain` entries allowed into `/manager` via Google. **Empty → any Google account.** Set this before going public. |

---

## Supabase

### 1. Database (tickets, cameras, latest per-coach readings)

Run `supabase/migrations/0001_init.sql` in the Supabase SQL editor (or `supabase db push`). It creates:

- `tickets`: tickets created by the WhatsApp bot through `POST /api/tickets`
- `cameras`: cameras registered from the dashboard (seat zones and doors as JSON)
- `coach_readings`: the latest aggregated JSON per coach. Never video.

RLS is enabled with no public policies, because the app only talks to these tables from server routes using the service-role key. If Supabase is unreachable, every call falls back to the in-memory store.

### 2. "Continue with Google" for the manager dashboard

The first Google sign-in automatically creates the user in Supabase Auth, so the one button covers both sign-up and sign-in.

1. **Google Cloud Console** → APIs & Services → Credentials → *Create OAuth client ID* (Web application).
   Authorised redirect URI: `https://<your-project-ref>.supabase.co/auth/v1/callback`
2. **Supabase** → Authentication → Providers → **Google**: enable it and paste the client ID and secret.
3. **Supabase** → Authentication → URL Configuration:
   - Site URL: your app URL (e.g. `https://bheedmeter.vercel.app`)
   - Redirect URLs: `http://localhost:3000/auth/callback`, `https://<your-app>/auth/callback`
4. Set `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, and preferably `MANAGER_ALLOWED_EMAILS`.

How it fits together:
- `/manager/login` shows **Continue with Google** whenever the Supabase URL and anon key are set. The passcode stays available as a fallback.
- The OAuth flow (PKCE) returns to `/auth/callback`, which exchanges the code for a session cookie and checks `MANAGER_ALLOWED_EMAILS`.
- `middleware.ts` refreshes the Supabase session and grants access if there is either an allowed Google session or a valid passcode cookie. Signed-out API calls get `401`, and disallowed accounts get `403`.
- The top bar shows the signed-in account. Sign out (`DELETE /api/auth`) clears both kinds of session.

---

## Connecting the real inference server

The inference server (YOLO + seat zones) needs to expose:

| Endpoint | Called by | Request | Response |
|---|---|---|---|
| `POST /upload` | **browser** (direct, multipart) | `file`, `camera_id`, `train_id`, `coach_no`, optional `seat_zones` / `doors` (JSON strings) | an `AnalysisResult`, **or** `{ "video_url": "…" }` |
| `POST /analyze` | `/api/analyze` (server) | `{ camera_id, train_id, coach_no, video_url?, seat_zones?, doors?, duration_ms?, width?, height? }` | `AnalysisResult` |
| `GET /live` | `/api/live` + train snapshot (server) | — | `LiveState`: the live looping-video cascade (see below) |

Video files never pass through Next.js or Vercel functions (body-size limits, and the no-storage rule). Because the browser uploads straight to the server, enable **CORS** for your app's origin there.

After an analysis, the dashboard posts the JSON to `/api/ingest`. That makes the train snapshot and rider pages use the real counts for that coach for the next 10 minutes; after that, the simulator takes over again. The same endpoint is what an on-prem RTSP connector would call.

Every inference response is validated with zod. On any error or schema mismatch the app falls back to the mock and reports the reason in the `x-bm-fallback-reason` header.

### Bundled inference server (`backend/`)

`backend/server.py` (FastAPI) implements both endpoints on top of the CV cascade in `backend/cascade_pipeline.py`:

1. **YOLO11-Pose on the edge** detects people and classifies sitting / standing from keypoints (bent knees, raised arm on a grab handle).
2. Only **low-confidence or ambiguous** boxes are merged into crops, **face-blurred**, stitched into one grid and sent to **Gemini in a single call**, which returns sitting / standing counts per crop plus English and Marathi boarding advice.
3. The counts are mapped onto seat zones and doors and returned as an `AnalysisResult`, with an extra `summary` (Gemini's advice and the cascade stats) and `media` (the still it was computed from).

`POST /analyze` without a `video_url` analyses the coach's **sample CCTV still** (`backend/images/img{1,2,3}.jpeg`, also served by the app as `/coaches/coach-{n}.jpg`). The results are cached and warmed at startup. `POST /upload` accepts an image or a video; video is sampled at 1 fps (at most 20 frames) and Gemini runs once per clip, on the middle frame. Uploads are decoded from a temp file that is deleted immediately.

```bash
cd backend
pip install torch torchvision --index-url https://download.pytorch.org/whl/cpu && pip install -r requirements.txt
GEMINI_API_KEY=… GOOGLE_GENAI_USE_VERTEXAI=true uvicorn server:app --port 8000
python cascade_pipeline.py --input images        # original batch CLI: annotated images + coach_occupancy.json
python export_samples.py                          # refresh lib/mock/sample-analyses.json + live-analyses.json + public/coaches/*
python export_samples.py --live-only              # only the live-loop replay (keeps the Gemini-computed stills)
```

`GOOGLE_GENAI_USE_VERTEXAI=true` uses Vertex AI Express Mode; otherwise the key is used with the Gemini Developer API. The cascade tries `CASCADE_GEMINI_MODEL` (default `gemini-3-flash-preview`) and falls back through newer/lighter models if one is unavailable.

In mock mode (no `INFERENCE_URL`), the dashboard's demo feeds use `lib/mock/sample-analyses.json`, which is real cascade output for the three stills.

### Live CCTV loop (`GET /live`)

`backend/demo_videos/` holds one looping CCTV clip per coach (10 s each: two stills, 5 s apart). `server.py` runs the cascade from `backend/live_video_cascade.py` on them in a background thread:

- Ticks are aligned to the wall clock: every `LIVE_INTERVAL_S` (2.5 s) it analyses the frame at `now mod duration` of each video, mid-slot (1.25 s, 3.75 s, …) so a tick never lands on a scene cut. Repeated scenes come from a thumbnail cache (Gemini only runs on new scenes; an edge-only result is retried after 60 s).
- `GET /live` returns, per coach, the cascade's own record (`live_video_cascade.py` format) and an `AnalysisResult` whose `frames` hold the latest result for each sampled position in the loop, plus `server_time_ms`, `cycle` and `updated_at`. The loop starts on the first request and pauses after `LIVE_IDLE_S` (60 s) without one. `LIVE_ENABLED=false` turns it off.
- The app proxies it as `/api/live` (manager only) and attaches it to coaches 1–3 of **the train the demo rider (`DEMO-TICKET-001`) is waiting for**: the train snapshot, 3D train, rider page and Gemini insights all follow it server-side, even with no dashboard open. A reading from a manager's own clip or camera still wins for its coach.
- The dashboard plays `public/live/coach-{n}.mp4` (H.264 copies of the clips), kept at `server clock mod duration`, draws the latest boxes for the scene on screen, and shows the tick, update time, cache hits and best coach as the JSON updates.
- **Riders follow selection** (dashboard toggle, on by default): the coach the manager selects becomes the one riders of that train are told to board (`recommend(coaches, { coachNo })`, best door inside it, "control room" reason). The dashboard re-sends it every minute via `/api/focus`; the server forgets it after 5 minutes, or when the toggle is turned off.
- Without an inference server, `lib/mock/live.ts` replays `lib/mock/live-analyses.json` (one loop of real cascade output) on the same clock, so the demo behaves the same. Regenerate it with `python export_samples.py --live-only`.

The original standalone script still works: `python live_video_cascade.py [--show]` writes `output_live/coach_occupancy.json` every tick.

---

## API

| Route | Method | Auth | Purpose |
|---|---|---|---|
| `/api/analyze` | POST | manager | `AnalysisResult` (proxy or mock) |
| `/api/ingest` | POST | manager | Store the latest per-coach JSON from an analysis |
| `/api/focus` | POST | manager | `{ train_id, coach_no \| null }`: the dashboard's selected coach; riders of that train are told to board it (expires after 5 min without a refresh) |
| `/api/live` | GET | manager | `LiveState` + `train_id`: live looping-video cascade (proxy or wall-clock replay), updates every 2.5 s |
| `/api/cameras` | GET / POST | manager | List / register cameras (upload or RTSP) |
| `/api/trains/[trainId]` | GET | — | `TrainSnapshot` |
| `/api/insights/[trainId]` | GET | manager | `Insights` (Gemini structured output, zod-validated, mock fallback) |
| `/api/chat` | POST | manager | `{ train_id, question, history? }` → `{ answer, source }` |
| `/api/tickets` | POST | — | `{ station_id, destination_id, language, phone? }` → `Ticket` with `track_url` (for the WhatsApp bot) |
| `/api/tickets/[ticketId]` | GET | — | `Ticket` |
| `/api/track/[ticketId]` | GET | — | `RiderView` |
| `/api/auth` | GET / POST / DELETE | — | Session info / passcode sign-in / sign out |
| `/auth/callback` | GET | — | Supabase OAuth return URL |
| `/api/health` | GET | — | Modes: inference, Gemini, storage |

---

## JSON contracts

All schemas live in [`lib/schemas.ts`](lib/schemas.ts) and every payload is validated with zod at the boundary. Coordinates are **normalized 0–1** (`bbox = [x, y, w, h]`, top-left origin). Timestamps are ISO-8601 with `+05:30`. `level` is `low | medium | high | crush` (load < 40, < 70, < 90, ≥ 90 %).

<details><summary><code>AnalysisResult</code> — inference server → dashboard</summary>

```json
{
  "schema_version": "1.0",
  "camera_id": "T07-C2-CAM1", "train_id": "PNK-T07", "coach_no": 2,
  "video": { "duration_ms": 30000, "width": 1280, "height": 720, "fps_analyzed": 2 },
  "processing": { "model": "yolov8n-int8.onnx", "device": "cpu", "avg_latency_ms": 9.4 },
  "seat_zones": [ { "zone_id": "C2-Z1", "bbox": [0.05, 0.55, 0.20, 0.35], "capacity": 6, "nearest_door_id": "C2-D1" } ],
  "doors": [ { "door_id": "C2-D1", "index": 1, "side": "right", "bbox": [0.10, 0.20, 0.06, 0.40] } ],
  "frames": [ {
    "t_ms": 0,
    "detections": [ { "id": 1, "class": "person", "confidence": 0.91, "bbox": [0.12, 0.40, 0.07, 0.45], "posture": "seated", "zone_id": "C2-Z1" } ],
    "zone_status": [ { "zone_id": "C2-Z1", "occupied": 5, "free": 1, "status": "partial" } ],
    "door_status": [ { "door_id": "C2-D1", "standing_near": 3, "free_seats_near": 1 } ],
    "positions": [ { "id": 1, "x": 0.15, "y": 0.80 } ],
    "occupancy": { "people": 38, "seated": 30, "standing": 8, "seats_total": 48, "seats_free": 12, "load_pct": 64, "level": "medium" },
    "anomalies": [ { "id": "A1", "type": "unattended_bag", "severity": "high", "bbox": [0.70, 0.75, 0.06, 0.08], "message": "Bag left near Door 3 for 40 s" } ]
  } ]
}
```
`positions` are top-down coach-map coordinates (x along the coach, y across it). The dashboard draws the frame whose `t_ms` is nearest to `video.currentTime`.
</details>

<details><summary><code>TrainSnapshot</code></summary>

```json
{
  "schema_version": "1.0", "train_id": "PNK-T07", "line": "pink", "direction": "towards_maan",
  "current_station_id": "SPPU", "next_station_id": "AUNDH", "updated_at": "2026-12-05T11:20:05+05:30",
  "coaches": [ { "coach_no": 2, "people": 38, "seats_total": 48, "seats_free": 12, "load_pct": 64, "level": "medium",
    "doors": [ { "door_id": "C2-D3", "index": 3, "standing_near": 1, "free_seats_near": 5 } ] } ]
}
```
</details>

<details><summary><code>Insights</code> — Gemini output</summary>

```json
{
  "train_id": "PNK-T07", "generated_at": "2026-12-05T11:20:06+05:30",
  "summaries": [ { "coach_no": 2, "text": "Coach 2 has free seats around Door 3; standing crowd near Door 2." } ],
  "alerts": [ { "id": "A1", "coach_no": 2, "camera_id": "T07-C2-CAM1", "t_ms": 500, "type": "unattended_bag", "severity": "high", "message": "Bag left near Door 3 for 40 s", "at": "2026-12-05T11:19:40+05:30" } ],
  "forecast": [ { "station_id": "AUNDH", "eta": "2026-12-05T11:23:00+05:30", "coach_load_pct": [90, 70, 97] } ],
  "source": "gemini"
}
```
</details>

<details><summary><code>Ticket</code> and <code>RiderView</code></summary>

```json
{ "ticket_id": "DEMO-TICKET-001", "station_id": "CIVIL_COURT", "destination_id": "MAAN", "direction": "towards_maan",
  "platform": "2", "language": "mr", "phone": null, "created_at": "2026-12-05T11:15:00+05:30",
  "track_url": "https://<app-url>/track/DEMO-TICKET-001" }
```
```json
{
  "ticket": { "ticket_id": "DEMO-TICKET-001", "station_id": "CIVIL_COURT", "platform": "2", "direction": "towards_maan", "language": "mr" },
  "station": { "id": "CIVIL_COURT", "name": { "en": "District Court", "mr": "जिल्हा न्यायालय", "hi": "जिला न्यायालय" }, "platform_side": "right" },
  "next_train": { "train_id": "PNK-T07", "eta_seconds": 180, "level": "medium",
    "coaches": [ { "coach_no": 1, "load_pct": 88, "level": "high", "seats_free": 2, "doors": [ { "door_id": "C1-D1", "index": 1, "status": "crowded" } ] } ] },
  "recommendation": { "coach_no": 2, "door_id": "C2-D3", "door_index": 3, "free_seats_near": 5,
    "reason": { "en": "Coach 2 has the most free seats, closest to Door 3.", "mr": "…", "hi": "…" } },
  "updated_at": "2026-12-05T11:20:05+05:30"
}
```
</details>

### Recommendation logic ([`lib/recommend.ts`](lib/recommend.ts), unit-tested)

1. Pick the coach with the most free seats (tie-break: lowest `load_pct`).
2. In that coach, pick the door with the most `free_seats_near` (tie-break: lowest `standing_near`).
3. A door is **crowded** (red) if `standing_near ≥ 6` or its coach is `high` / `crush`.
4. Every other door is **standing** (yellow): not crowded, so there is room to stand. The chosen door is **recommended** (green).

Door `status` in `RiderView` is one of `recommended | standing | crowded` (`lib/recommend.ts → doorStatus`, shared by the rider page, the 3D train and the dashboard).

---

## Static demo build

`npm run build:artifact` bundles the same React components into `artifact/dist` (`index.html`, `app.js`, `app.css`): a static page with three views, `#home` (website), `#rider` (rider) and `#admin` (control room), and a floating switcher between them. There is no server: `artifact/mockApi.ts` answers `/api/*` in the browser with the same mock and recommendation logic (`lib/mock`, `lib/recommend`). Tickets, cameras and uploaded-clip results last for the browser session. Sign-in is skipped in this build.

## Deploy

### Single VM (Docker Compose)

`docker-compose.yml` runs three containers: the app, the inference API (`backend/`) and Caddy, which serves HTTPS with automatic Let's Encrypt certificates.

```bash
cp .env.example .env    # DOMAIN, NEXT_PUBLIC_APP_URL=https://<domain>, MANAGER_PASSCODE, GEMINI_API_KEY, VERTEX_API_KEY …
docker compose up -d --build
```

Caddy routes `/infer/*` to the inference API, for direct browser uploads, and everything else to the app. Before forwarding an `/infer` request, it checks the caller's cookies against `/api/verify`, so only signed-in managers can use the inference API. Inside the compose network the app reaches the API at `http://inference:8000`. The VM needs ports 80 and 443 open, and about 3 GB of disk for the images.

### Vercel

1. Import the repo into Vercel. No config needed: Next.js is detected and `output: "standalone"` is skipped on Vercel.
2. Add the env vars you need (all optional). Add `https://<app>.vercel.app/auth/callback` to the Supabase redirect URLs.
3. Deploy. Routes are serverless functions and the middleware runs on the Edge.

```bash
npx vercel --prod
```

### Google Cloud Run

The `Dockerfile` builds the Next.js standalone server, which listens on `$PORT`.

```bash
gcloud run deploy bheedmeter --source . --region asia-south1 --allow-unauthenticated \
  --set-env-vars GEMINI_MODEL=gemini-2.5-flash,MANAGER_PASSCODE=change-me \
  --set-env-vars SUPABASE_URL=https://xxxx.supabase.co,SUPABASE_ANON_KEY=…,MANAGER_ALLOWED_EMAILS=@yourorg.in \
  --set-secrets GEMINI_API_KEY=gemini-key:latest,SUPABASE_SERVICE_ROLE_KEY=supabase-service-role:latest
```

`NEXT_PUBLIC_*` values are inlined at **build** time. Server-side, the app also reads `SUPABASE_URL` / `SUPABASE_ANON_KEY` at runtime, so Google sign-in works with plain runtime env vars. For browser-side direct uploads (`NEXT_PUBLIC_INFERENCE_URL`), build the image with a build arg:

```bash
docker build --build-arg NEXT_PUBLIC_INFERENCE_URL=https://infer.example.com -t bheedmeter .
docker run -p 8080:8080 --env-file .env.local bheedmeter
```

---

## Project structure

```
app/
  page.tsx                          landing
  manager/page.tsx                  dashboard (gated by middleware.ts)
  manager/login/page.tsx            Google (Supabase) + passcode sign-in
  auth/callback/route.ts            OAuth code exchange
  track/[ticketId]/page.tsx         rider view
  api/…                             route handlers (see API table)
components/manager/                 Dashboard, VideoOverlay, CoachMap, InsightsPanel, AlertsList,
                                    ForecastChart, ChatBox, AddCameraDialog, SeatZoneEditor, LoginForm
components/train3d/                 3D train: scene.ts (three.js line-art scene), Train3D.tsx (React wrapper)
components/landing/                 LandingTrain (live 3D hero)
components/rider/                   RiderApp, TrainDiagram, RecommendationBanner, CoachDetails, LanguageSwitch
lib/                                schemas, recommend, i18n, gemini, inference, store, train, rider, auth
lib/supabase/                       Supabase Auth config + server client
lib/mock/                           stations/trains config, simulator, mock analysis/insights/tickets
supabase/migrations/0001_init.sql   database schema
tests/                              vitest
Dockerfile                          Cloud Run image
```

The 3D train lives in `components/train3d/` (`scene.ts` is plain three.js; `Train3D.tsx` is the React wrapper). It is modelled on Pune Metro proportions: a 3-car DMC–TC–DMC set with ~21 m bodies 2.9 m wide, 4 double-leaf doors per side, longitudinal seating, sloped cab noses and 750 V DC third rail (no pantograph), docked at a side platform. The orthographic camera is fixed, looking straight down and tilted 18° towards the platform so the door side reads. Door status shows on the door leaves, the roof-edge door lamps and the platform markings. The livery (white body, black window band with grey glass, purple waist stripe) is a placeholder; adjust the colours in `scene.ts`.

Stations, coach layout and capacities in `lib/mock/config.ts` are **placeholders**: the route and train layout are configurable.
