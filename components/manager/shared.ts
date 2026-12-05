import type { AnalysisResult, Frame, Level, Severity, ZoneStatus, ZoneStatusValue } from "@/lib/schemas";

/* ------------------------------ fetching ------------------------------ */

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

type Parser<T> = { parse: (v: unknown) => T };

function redirectIfUnauthorized(res: Response) {
  if (res.status === 401 && typeof window !== "undefined") {
    window.location.href = `/manager/login?next=${encodeURIComponent(window.location.pathname)}`;
  }
}

async function errorFrom(res: Response): Promise<HttpError> {
  let msg = `HTTP ${res.status}`;
  try {
    const j = (await res.json()) as { message?: unknown };
    if (typeof j?.message === "string") msg = j.message;
  } catch {
    /* not JSON */
  }
  return new HttpError(res.status, msg);
}

export async function getJson<T>(url: string, schema: Parser<T>): Promise<T> {
  const res = await fetch(url, { cache: "no-store" });
  redirectIfUnauthorized(res);
  if (!res.ok) throw await errorFrom(res);
  return schema.parse(await res.json());
}

export async function postJson<T>(url: string, body: unknown, schema: Parser<T>): Promise<{ data: T; res: Response }> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  redirectIfUnauthorized(res);
  if (!res.ok) throw await errorFrom(res);
  return { data: schema.parse(await res.json()), res };
}

/* ------------------------------ timeline ------------------------------ */

/** Index of the frame whose t_ms is nearest to `t` (frames sorted by t_ms). -1 if empty. */
export function nearestFrameIndex(frames: ReadonlyArray<Pick<Frame, "t_ms">>, t: number): number {
  if (frames.length === 0) return -1;
  let lo = 0;
  let hi = frames.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].t_ms < t) lo = mid + 1;
    else hi = mid;
  }
  if (lo > 0 && Math.abs(frames[lo - 1].t_ms - t) <= Math.abs(frames[lo].t_ms - t)) return lo - 1;
  return lo;
}

/** Some frames carry only deltas (e.g. anomalies); reuse the latest non-empty zone status. */
export function zoneStatusAt(frames: ReadonlyArray<Frame>, i: number): ZoneStatus[] {
  for (let k = Math.min(i, frames.length - 1); k >= 0; k--) if (frames[k].zone_status.length) return frames[k].zone_status;
  return [];
}

export function positionsAt(frames: ReadonlyArray<Frame>, i: number): Frame["positions"] {
  for (let k = Math.min(i, frames.length - 1); k >= 0; k--) if (frames[k].positions.length) return frames[k].positions;
  return [];
}

export function timelineDuration(a: AnalysisResult): number {
  const last = a.frames[a.frames.length - 1]?.t_ms ?? 0;
  return Math.max(a.video.duration_ms || 0, last + 500, 1000);
}

export function fmtMs(ms: number): string {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** "2026-12-05T11:19:40+05:30" → "11:19:40" (timestamps are already IST). */
export function istClock(iso: string): string {
  return iso.slice(11, 19);
}

export function defaultCameraId(trainId: string, coachNo: number): string {
  return `${trainId.replace(/^PNK-/, "")}-C${coachNo}-CAM1`;
}

/* ------------------------------- colours ------------------------------ */

export const ZONE_FILL: Record<ZoneStatusValue, string> = {
  free: "rgba(34,197,94,0.30)",
  partial: "rgba(245,158,11,0.32)",
  full: "rgba(239,68,68,0.32)",
};
export const ZONE_STROKE: Record<ZoneStatusValue, string> = { free: "#22c55e", partial: "#f59e0b", full: "#ef4444" };

export const LEVEL_TEXT: Record<Level, string> = {
  low: "text-emerald-600",
  medium: "text-amber-600",
  high: "text-orange-600",
  crush: "text-red-500",
};

export const SEVERITY_CLASS: Record<Severity, string> = {
  high: "bg-red-600 text-white",
  medium: "bg-amber-400 text-black",
  low: "bg-zinc-500 text-white",
};

/** One colour per coach — used consistently in tabs, maps and the forecast chart. */
/** Monochrome + purple on the light UI (coach 3 is also drawn dashed in charts). */
export const COACH_COLORS = ["#18181b", "#7e5fb5", "#a1a1aa"] as const;
export const coachColor = (coachNo: number) => COACH_COLORS[(coachNo - 1) % COACH_COLORS.length];

/* -------------------------------- feeds ------------------------------- */

/** demo = sample still / simulation · live = live looping-video cascade · upload = local clip · rtsp = registered camera */
export type FeedSource = "demo" | "live" | "upload" | "rtsp";

export interface Feed {
  coach_no: number;
  camera_id: string;
  camera_name: string;
  source: FeedSource;
  status: "loading" | "ready" | "error";
  analysis: AnalysisResult | null;
  /** Object URL of a locally-selected clip. Never uploaded to Next.js / stored. */
  videoUrl: string | null;
  rtspUrl?: string | null;
  analysisSource?: "inference" | "mock";
  error?: string;
}

export const feedKey = (trainId: string, coachNo: number) => `${trainId}:${coachNo}`;
