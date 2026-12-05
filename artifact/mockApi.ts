/**
 * In-browser stand-in for the Next.js API routes, used by the static demo build (artifact/).
 * It reuses the same pure mock + recommendation logic the server uses (lib/mock, lib/recommend),
 * and keeps tickets, cameras and ingested readings in memory for the session.
 */
import { simulateSnapshot, upcomingTrains } from "@/lib/mock/snapshot";
import { mockChatAnswer, mockInsights } from "@/lib/mock/insights";
import { mockAnalysis } from "@/lib/mock/analysis";
import { STATION_BY_ID, directionFor, istIso, levelFor, platformFor } from "@/lib/mock/config";
import { builtinTicket, newTicketId, withTrackUrl, type TicketRow } from "@/lib/mock/tickets";
import { doorStates, recommend } from "@/lib/recommend";
import { mockLive } from "@/lib/mock/live";
import { forTrain, liveCoachValues, liveTrainId, readingOverridesLive } from "@/lib/live";
import {
  AnalysisResult,
  Camera,
  CreateCameraRequest,
  CreateTicketRequest,
  RiderView,
  TrainSnapshot,
  type Alert,
  type Level,
  type SnapshotDoor,
} from "@/lib/schemas";

interface Reading {
  camera_id: string;
  people: number;
  seats_total: number;
  seats_free: number;
  load_pct: number;
  level: Level;
  doors: SnapshotDoor[];
  alerts: Alert[];
  at: number;
}

const READING_TTL_MS = 10 * 60_000;
const readings = new Map<string, Reading>();
const tickets = new Map<string, TicketRow>();
const cameras = new Map<string, Camera>();
/** Control-room coach pick per train (POST /api/focus); same 5-min expiry as lib/store.ts. */
const FOCUS_TTL_MS = 5 * 60_000;
const focus = new Map<string, { coach_no: number; at: number }>();
function riderFocus(trainId: string, now = Date.now()): number | null {
  const f = focus.get(trainId);
  return f && now - f.at <= FOCUS_TTL_MS ? f.coach_no : null;
}

function getSnapshot(trainId: string, now = Date.now()) {
  const sim = simulateSnapshot(trainId, now);
  if (!sim) return null;
  const liveAlerts: Alert[] = [];
  const live: number[] = [];
  let latest = 0;
  // Same order as lib/train.ts: live looping-video cascade (rider's train), then ingested readings.
  const liveState = liveTrainId(now) === trainId ? mockLive(now) : null;
  const liveValues = liveState ? liveCoachValues(liveState) : new Map();
  const coaches = sim.coaches.map((c) => {
    const r = readings.get(`${trainId}:${c.coach_no}`);
    const fresh = r && now - r.at <= READING_TTL_MS ? r : undefined;
    const l = liveValues.get(c.coach_no);
    if (l && !(fresh && readingOverridesLive({ camera_id: fresh.camera_id, coach_no: c.coach_no }, trainId))) {
      live.push(c.coach_no);
      if (liveState?.updated_at) latest = Math.max(latest, Date.parse(liveState.updated_at));
      return { ...l, doors: l.doors.length ? l.doors : c.doors };
    }
    if (!r || now - r.at > READING_TTL_MS) return c;
    live.push(c.coach_no);
    liveAlerts.push(...r.alerts);
    latest = Math.max(latest, r.at);
    return { ...c, people: r.people, seats_total: r.seats_total, seats_free: r.seats_free, load_pct: r.load_pct, level: r.level, doors: r.doors.length ? r.doors : c.doors };
  });
  const snapshot = TrainSnapshot.parse({ ...sim, coaches, updated_at: live.length ? istIso(latest) : sim.updated_at });
  return { snapshot, live, liveAlerts };
}

function findTicket(id: string): TicketRow | null {
  return builtinTicket(id) ?? tickets.get(id) ?? null;
}

function riderView(t: TicketRow, now = Date.now()) {
  const station = STATION_BY_ID[t.station_id];
  const base = {
    ticket: { ticket_id: t.ticket_id, station_id: t.station_id, platform: t.platform, direction: t.direction, language: t.language },
    station: { id: station.id, name: station.name, platform_side: station.platform_side },
  };
  const upcoming = upcomingTrains(t.station_id, t.direction, now).filter((u) => u.eta_seconds > 5 && Number.isFinite(u.eta_seconds));
  const next = upcoming[0];
  const snap = next ? getSnapshot(next.train.train_id, now) : null;
  if (!next || !snap) return RiderView.parse({ ...base, next_train: null, following_train: null, recommendation: null, updated_at: istIso(now) });
  const { snapshot } = snap;
  const rec = recommend(snapshot.coaches, { coachNo: riderFocus(snapshot.train_id, now) });
  const avg = snapshot.coaches.reduce((a, c) => a + c.load_pct, 0) / Math.max(1, snapshot.coaches.length);
  return RiderView.parse({
    ...base,
    next_train: {
      train_id: snapshot.train_id,
      eta_seconds: next.eta_seconds,
      level: levelFor(avg),
      coaches: snapshot.coaches.map((c) => ({ coach_no: c.coach_no, load_pct: c.load_pct, level: c.level, seats_free: c.seats_free, doors: doorStates(c, rec) })),
    },
    following_train: upcoming[1] ? { train_id: upcoming[1].train.train_id, eta_seconds: upcoming[1].eta_seconds } : null,
    recommendation: rec,
    updated_at: snapshot.updated_at,
  });
}

/* ------------------------------------------------------------------ */

type Handler = (m: RegExpMatchArray, body: unknown, method: string) => { status?: number; body: unknown; headers?: Record<string, string> };
const notFound = (message: string) => ({ status: 404, body: { error: "not_found", message } });

const routes: Array<[string, RegExp, Handler]> = [
  ["GET", /^\/api\/health$/, () => ({ body: { ok: true, inference: "mock", gemini: "mock", storage: "browser" } })],
  ["GET", /^\/api\/auth$/, () => ({ body: { method: "passcode" } })],
  [
    "GET",
    /^\/api\/live$/,
    () => {
      const now = Date.now();
      const state = mockLive(now);
      const train_id = liveTrainId(now) ?? "";
      return {
        body: { ...state, train_id, coaches: state.coaches.map((c) => ({ ...c, analysis: c.analysis ? forTrain(c.analysis, train_id) : null })) },
        headers: { "x-bm-source": "mock" },
      };
    },
  ],
  ["POST", /^\/api\/auth$/, () => ({ body: { ok: true } })],
  [
    "POST",
    /^\/api\/focus$/,
    (_m, body) => {
      const b = body as { train_id?: string; coach_no?: number | null };
      if (!b.train_id || !simulateSnapshot(b.train_id)) return notFound("unknown train");
      if (b.coach_no == null) focus.delete(b.train_id);
      else focus.set(b.train_id, { coach_no: b.coach_no, at: Date.now() });
      return { body: { train_id: b.train_id, coach_no: riderFocus(b.train_id), ttl_ms: FOCUS_TTL_MS } };
    },
  ],
  ["DELETE", /^\/api\/auth$/, () => ({ body: { ok: true } })],
  [
    "GET",
    /^\/api\/trains\/([^/]+)$/,
    (m) => {
      const s = getSnapshot(decodeURIComponent(m[1]));
      return s ? { body: s.snapshot, headers: { "x-bm-live-coaches": s.live.join(",") } } : notFound("unknown train");
    },
  ],
  [
    "GET",
    /^\/api\/insights\/([^/]+)$/,
    (m) => {
      const s = getSnapshot(decodeURIComponent(m[1]));
      if (!s) return notFound("unknown train");
      const ins = mockInsights(s.snapshot, Date.now(), s.live);
      const seen = new Set<string>();
      const alerts = [...s.liveAlerts, ...ins.alerts].filter((a) => {
        const k = `${a.camera_id}:${a.id}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
      return { body: { ...ins, alerts } };
    },
  ],
  [
    "POST",
    /^\/api\/chat$/,
    (_m, body) => {
      const b = body as { train_id?: string; question?: string };
      const s = b.train_id ? getSnapshot(b.train_id) : null;
      if (!s || !b.question) return { status: 400, body: { error: "bad_request", message: "train_id and question are required" } };
      return { body: { answer: mockChatAnswer(s.snapshot, b.question), source: "mock" } };
    },
  ],
  [
    "POST",
    /^\/api\/analyze$/,
    (_m, body) => {
      const b = body as Parameters<typeof mockAnalysis>[0];
      return { body: AnalysisResult.parse(mockAnalysis({ ...b, coach_no: Number(b.coach_no) })), headers: { "x-bm-source": "mock" } };
    },
  ],
  [
    "POST",
    /^\/api\/ingest$/,
    (_m, body) => {
      const { analysis } = body as { analysis: AnalysisResult };
      const a = AnalysisResult.parse(analysis);
      const frame = a.frames[a.frames.length - 1];
      const seen = new Map<string, { t_ms: number; a: (typeof frame.anomalies)[number] }>();
      for (const f of a.frames) for (const an of f.anomalies) if (!seen.has(an.id)) seen.set(an.id, { t_ms: f.t_ms, a: an });
      const now = Date.now();
      readings.set(`${a.train_id}:${a.coach_no}`, {
        camera_id: a.camera_id,
        people: frame.occupancy.people,
        seats_total: frame.occupancy.seats_total,
        seats_free: frame.occupancy.seats_free,
        load_pct: frame.occupancy.load_pct,
        level: frame.occupancy.level,
        doors: a.doors.map((d) => {
          const s = frame.door_status.find((x) => x.door_id === d.door_id);
          return { door_id: d.door_id, index: d.index, standing_near: s?.standing_near ?? 0, free_seats_near: s?.free_seats_near ?? 0 };
        }),
        alerts: [...seen.values()].map(({ t_ms, a: an }) => ({
          id: `${a.camera_id}-${an.id}`,
          coach_no: a.coach_no,
          camera_id: a.camera_id,
          t_ms,
          type: an.type,
          severity: an.severity,
          message: an.message,
          at: istIso(now),
        })),
        at: now,
      });
      return { body: { ok: true } };
    },
  ],
  ["GET", /^\/api\/cameras$/, () => ({ body: { cameras: [...cameras.values()] } })],
  [
    "POST",
    /^\/api\/cameras$/,
    (_m, body) => {
      const d = CreateCameraRequest.parse(body);
      const camera = Camera.parse({
        ...d,
        camera_id: d.camera_id || `${d.train_id.replace(/^PNK-/, "")}-C${d.coach_no}-${Date.now().toString(36).toUpperCase()}`,
        created_at: istIso(),
      });
      cameras.set(camera.camera_id, camera);
      return { status: 201, body: camera };
    },
  ],
  [
    "POST",
    /^\/api\/tickets$/,
    (_m, body) => {
      const d = CreateTicketRequest.parse(body);
      const direction = directionFor(d.station_id, d.destination_id);
      const row: TicketRow = { ticket_id: newTicketId(), ...d, phone: d.phone ?? null, direction, platform: platformFor(direction), created_at: istIso() };
      tickets.set(row.ticket_id, row);
      return { status: 201, body: withTrackUrl(row, location.origin) };
    },
  ],
  [
    "GET",
    /^\/api\/tickets\/([^/]+)$/,
    (m) => {
      const t = findTicket(decodeURIComponent(m[1]));
      return t ? { body: withTrackUrl(t, location.origin) } : notFound("unknown ticket");
    },
  ],
  [
    "GET",
    /^\/api\/track\/([^/]+)$/,
    (m) => {
      const t = findTicket(decodeURIComponent(m[1]));
      return t ? { body: riderView(t) } : notFound("unknown ticket");
    },
  ],
];

const realFetch = window.fetch.bind(window);

window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const url = new URL(raw, location.href);
  if (url.origin !== location.origin || !url.pathname.startsWith("/api/")) return realFetch(input, init);
  const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
  let body: unknown = null;
  try {
    body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
  } catch {
    body = null;
  }
  await new Promise((r) => setTimeout(r, 40)); // feel like a network call
  for (const [m, re, handler] of routes) {
    const match = url.pathname.match(re);
    if (m !== method || !match) continue;
    try {
      const out = handler(match, body, method);
      return new Response(JSON.stringify(out.body), {
        status: out.status ?? 200,
        headers: { "content-type": "application/json", ...(out.headers ?? {}) },
      });
    } catch (e) {
      return new Response(JSON.stringify({ error: "bad_request", message: e instanceof Error ? e.message : "invalid request" }), {
        status: 400,
        headers: { "content-type": "application/json" },
      });
    }
  }
  return new Response(JSON.stringify({ error: "not_found", message: `${method} ${url.pathname}` }), { status: 404, headers: { "content-type": "application/json" } });
};
