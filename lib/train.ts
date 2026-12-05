import "server-only";
import { TrainSnapshot, type Alert, type SnapshotCoach } from "@/lib/schemas";
import { simulateSnapshot } from "@/lib/mock/snapshot";
import { istIso } from "@/lib/mock/config";
import { loadReadings, type CoachReading } from "@/lib/store";
import { getLive } from "@/lib/inference";
import { liveCoachValues, liveTrainId, readingOverridesLive } from "@/lib/live";

/**
 * Latest TrainSnapshot: simulated baseline, overridden per coach by
 *  1. the live looping-video cascade (coaches 1–3 of the train the demo rider is waiting for), and
 *  2. any fresh reading ingested from a real analysis (Supabase / memory). On the live train only
 *     readings from a manager's own clip / camera beat the live loop.
 */
export async function getSnapshot(
  trainId: string,
  now: number = Date.now(),
): Promise<{ snapshot: TrainSnapshot; liveCoaches: number[]; liveAlerts: Alert[] } | null> {
  const sim = simulateSnapshot(trainId, now);
  if (!sim) return null;
  let readings = new Map<number, CoachReading>();
  try {
    readings = await loadReadings(trainId, now);
  } catch (e) {
    console.warn("[train] readings unavailable:", e);
  }

  let live = new Map<number, SnapshotCoach>();
  let liveAt: number | null = null;
  if (liveTrainId(now) === trainId) {
    try {
      const { state } = await getLive(now);
      live = liveCoachValues(state);
      if (state.updated_at) liveAt = Date.parse(state.updated_at);
    } catch (e) {
      console.warn("[train] live cascade unavailable:", e);
    }
  }

  const liveCoaches: number[] = [];
  const liveAlerts: Alert[] = [];
  let latest = Date.parse(sim.updated_at);
  const coaches = sim.coaches.map((c) => {
    const r = readings.get(c.coach_no);
    const l = live.get(c.coach_no);
    if (l && !(r && readingOverridesLive(r, trainId))) {
      liveCoaches.push(c.coach_no);
      if (liveAt) latest = Math.max(latest, liveAt);
      return { ...l, doors: l.doors.length ? l.doors : c.doors };
    }
    if (!r) return c;
    liveCoaches.push(c.coach_no);
    liveAlerts.push(...r.alerts);
    latest = Math.max(latest, Date.parse(r.updated_at));
    return {
      coach_no: c.coach_no,
      people: r.people,
      seats_total: r.seats_total,
      seats_free: r.seats_free,
      load_pct: r.load_pct,
      level: r.level,
      doors: r.doors.length ? r.doors : c.doors,
    };
  });
  const snapshot = TrainSnapshot.parse({ ...sim, coaches, updated_at: liveCoaches.length ? istIso(latest) : sim.updated_at });
  return { snapshot, liveCoaches, liveAlerts };
}
