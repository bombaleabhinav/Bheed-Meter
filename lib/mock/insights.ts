import type { Alert, Insights, TrainSnapshot } from "@/lib/schemas";
import { STATIONS, TRAIN_CONFIG, istIso, stationName } from "./config";
import { anomaliesTimeline, defaultCameraId } from "./analysis";
import { stationsInOrder } from "./snapshot";

/**
 * Alerts that the simulated camera timelines raise (first appearance of each anomaly).
 * Coaches listed in `liveCoaches` have real camera readings, so they get no scripted alerts.
 */
export function mockAlerts(trainId: string, now: number = Date.now(), liveCoaches: readonly number[] = []): Alert[] {
  const out: Alert[] = [];
  for (let c = 1; c <= TRAIN_CONFIG.coaches; c++) {
    if (liveCoaches.includes(c)) continue;
    for (const a of anomaliesTimeline(c)) {
      out.push({
        id: a.id,
        coach_no: c,
        camera_id: defaultCameraId(trainId, c),
        t_ms: a.from_ms,
        type: a.type,
        severity: a.severity,
        message: a.message,
        at: istIso(now - 25_000 - (30_000 - a.from_ms)),
      });
    }
  }
  const rank = { high: 0, medium: 1, low: 2 } as const;
  return out.sort((a, b) => rank[a.severity] - rank[b.severity]);
}

/** Forecast: load % at the next 3 stations, one value per coach. */
export function mockForecast(snapshot: TrainSnapshot, now: number = Date.now()): Insights["forecast"] {
  const order = stationsInOrder(snapshot.direction);
  const i = order.findIndex((s) => s.id === snapshot.current_station_id);
  const n = Math.min(4, STATIONS.length - 1);
  const out: Insights["forecast"] = [];
  for (let k = 1; k <= n; k++) {
    // Stop at the terminus — a train towards Maan never "reaches" PCMC next.
    if (i + k >= order.length) break;
    const st = order[i + k];
    const eta = now + k * TRAIN_CONFIG.segment_seconds * 1000;
    // Office-corridor pattern: loads peak near the IT park end, then taper.
    const trend = [4, -2, -10, -18][k - 1] ?? -20;
    out.push({
      station_id: st.id,
      eta: istIso(Math.round(eta / 60_000) * 60_000),
      coach_load_pct: snapshot.coaches.map((c, ci) =>
        Math.max(5, Math.min(100, Math.round(c.load_pct + trend + ((ci * 7 + k * 3) % 9) - 4))),
      ),
    });
  }
  return out;
}

export function mockSummaries(snapshot: TrainSnapshot): Insights["summaries"] {
  return snapshot.coaches.map((c) => {
    const best = [...c.doors].sort((a, b) => b.free_seats_near - a.free_seats_near)[0];
    const worst = [...c.doors].sort((a, b) => b.standing_near - a.standing_near)[0];
    let text: string;
    if (c.level === "crush") {
      const alt = [...snapshot.coaches].sort((a, b) => b.seats_free - a.seats_free)[0];
      text = `Coach ${c.coach_no} is at crush load (${c.load_pct}%) with ${c.seats_free} free seats; advise riders to use Coach ${alt.coach_no}.`;
    } else if (c.level === "high") {
      text = `Coach ${c.coach_no} is heavily loaded (${c.load_pct}%), densest near Door ${worst?.index}; ${c.seats_free} seats free.`;
    } else {
      text = `Coach ${c.coach_no} has ${c.seats_free} free seats, mostly around Door ${best?.index}; standing crowd near Door ${worst?.index}.`;
    }
    return { coach_no: c.coach_no, text };
  });
}

export function mockInsights(snapshot: TrainSnapshot, now: number = Date.now(), liveCoaches: readonly number[] = []): Insights {
  return {
    train_id: snapshot.train_id,
    generated_at: istIso(now),
    summaries: mockSummaries(snapshot),
    alerts: mockAlerts(snapshot.train_id, now, liveCoaches),
    forecast: mockForecast(snapshot, now),
    source: "mock",
  };
}

export function mockChatAnswer(snapshot: TrainSnapshot, question: string): string {
  const q = question.toLowerCase();
  const byFree = [...snapshot.coaches].sort((a, b) => b.seats_free - a.seats_free || a.load_pct - b.load_pct);
  const byLoad = [...snapshot.coaches].sort((a, b) => b.load_pct - a.load_pct);
  const where = `${snapshot.train_id} is between ${stationName(snapshot.current_station_id)} and ${stationName(snapshot.next_station_id)}`;
  if (/(free|seat|empty|space)/.test(q)) {
    const c = byFree[0];
    const d = [...c.doors].sort((a, b) => b.free_seats_near - a.free_seats_near)[0];
    return `Coach ${c.coach_no} has the most free seats (${c.seats_free} of ${c.seats_total}, load ${c.load_pct}%). Door ${d.index} is closest to ${d.free_seats_near} of them.`;
  }
  if (/(crowd|busy|full|worst|packed|load)/.test(q)) {
    const c = byLoad[0];
    return `Coach ${c.coach_no} is the most crowded at ${c.load_pct}% (${c.level}), ${c.people} people and ${c.seats_free} free seats.`;
  }
  if (/(alert|bag|safety|incident|anomal)/.test(q)) {
    return mockAlerts(snapshot.train_id)
      .map((a) => `• [${a.severity}] Coach ${a.coach_no}: ${a.message}`)
      .join("\n");
  }
  if (/(where|station|next|location)/.test(q)) return `${where}.`;
  const lines = snapshot.coaches.map(
    (c) => `Coach ${c.coach_no}: ${c.load_pct}% (${c.level}), ${c.seats_free} free seats`,
  );
  return `${where}.\n${lines.join("\n")}`;
}
