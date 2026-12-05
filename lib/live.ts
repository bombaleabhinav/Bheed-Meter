/**
 * Live looping-video cascade: pure helpers shared by the server (lib/train.ts, /api/live), the
 * dashboard and the static demo (artifact/mockApi.ts). No server-only imports.
 */
import type { AnalysisResult, Frame, LiveCoach, LiveState, SnapshotCoach } from "@/lib/schemas";
import { DEMO_TICKET } from "@/lib/mock/tickets";
import { upcomingTrains } from "@/lib/mock/snapshot";
import { defaultCameraId } from "@/lib/mock/analysis";

/** Same rule as lib/rider.ts: trains closer than this have departed. */
const DEPARTED_THRESHOLD_S = 5;

/**
 * The live CCTV loop is attached to coaches 1–3 of the train the demo rider (DEMO-TICKET-001) is
 * waiting for, so the rider page, 3D train and dashboard all show it.
 */
export function liveTrainId(now: number = Date.now()): string | null {
  const next = upcomingTrains(DEMO_TICKET.station_id, DEMO_TICKET.direction, now).find(
    (u) => u.eta_seconds > DEPARTED_THRESHOLD_S && Number.isFinite(u.eta_seconds),
  );
  return next?.train.train_id ?? null;
}

/** The frame sampled on the latest tick (falls back to the last frame of the timeline). */
export function latestFrame(c: Pick<LiveCoach, "analysis" | "latest">): Frame | null {
  const frames = c.analysis?.frames ?? [];
  if (!frames.length) return null;
  return (c.latest && frames.find((f) => f.t_ms === c.latest!.t_ms)) || frames[frames.length - 1];
}

/** Per-coach snapshot values from one analysed frame (shared with /api/ingest). */
export function coachFromFrame(analysis: Pick<AnalysisResult, "coach_no" | "doors">, frame: Frame): SnapshotCoach {
  return {
    coach_no: analysis.coach_no,
    people: frame.occupancy.people,
    seats_total: frame.occupancy.seats_total,
    seats_free: frame.occupancy.seats_free,
    load_pct: frame.occupancy.load_pct,
    level: frame.occupancy.level,
    doors: analysis.doors.map((d) => {
      const s = frame.door_status.find((x) => x.door_id === d.door_id);
      return { door_id: d.door_id, index: d.index, standing_near: s?.standing_near ?? 0, free_seats_near: s?.free_seats_near ?? 0 };
    }),
  };
}

/** Latest live values per coach_no (coaches whose cascade hasn't produced a frame yet are absent). */
export function liveCoachValues(state: LiveState): Map<number, SnapshotCoach> {
  const out = new Map<number, SnapshotCoach>();
  for (const c of state.coaches) {
    const f = latestFrame(c);
    if (c.analysis && f) out.set(c.coach_no, coachFromFrame(c.analysis, f));
  }
  return out;
}

/**
 * A reading ingested from a manager's uploaded clip / registered camera beats the live loop for that
 * coach (it's deliberate); readings from the demo still feeds and the loop itself don't.
 */
export function readingOverridesLive(r: { camera_id: string; train_id?: string; coach_no: number }, trainId: string): boolean {
  return r.camera_id !== defaultCameraId(trainId, r.coach_no) && !r.camera_id.startsWith("LIVE-");
}

/** Re-label a live analysis for the train it is shown on. */
export function forTrain(a: AnalysisResult, trainId: string): AnalysisResult {
  return { ...a, train_id: trainId };
}
