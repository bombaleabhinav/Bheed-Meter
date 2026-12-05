import "server-only";
import { TrainSnapshot, type Alert } from "@/lib/schemas";
import { simulateSnapshot } from "@/lib/mock/snapshot";
import { istIso } from "@/lib/mock/config";
import { loadReadings, type CoachReading } from "@/lib/store";

/**
 * Latest TrainSnapshot: simulated baseline, overridden per coach by any fresh
 * reading ingested from a real analysis (Supabase / memory).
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
  const liveCoaches: number[] = [];
  const liveAlerts: Alert[] = [];
  let latest = Date.parse(sim.updated_at);
  const coaches = sim.coaches.map((c) => {
    const r = readings.get(c.coach_no);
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
