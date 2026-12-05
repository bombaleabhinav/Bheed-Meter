import type { Direction, SnapshotCoach, SnapshotDoor, TrainSnapshot } from "@/lib/schemas";
import {
  STATIONS,
  TRAINS,
  TRAIN_BY_ID,
  TRAIN_CONFIG,
  hashString,
  istIso,
  levelFor,
  seeded,
  type MockTrain,
} from "./config";

/**
 * Deterministic train simulator. Everything is a pure function of
 * (train_id, time), so every serverless instance returns the same picture
 * and ETAs/countdowns always look live.
 */

const BUCKET_MS = 5_000;

export function stationsInOrder(direction: Direction) {
  return direction === "towards_maan" ? STATIONS : [...STATIONS].reverse();
}

/** Position along the route (in stations, travel order) at time `now`. */
export function trainProgress(train: MockTrain, now: number): number {
  const n = STATIONS.length;
  const p = now / 1000 / TRAIN_CONFIG.segment_seconds + train.offset;
  return ((p % n) + n) % n;
}

/** Seconds until `train` reaches `stationId` (always ≥ 0, wraps around the loop). */
export function etaSeconds(train: MockTrain, stationId: string, now: number): number {
  const order = stationsInOrder(train.direction);
  const si = order.findIndex((s) => s.id === stationId);
  if (si < 0) return Number.POSITIVE_INFINITY;
  const n = order.length;
  const d = (((si - trainProgress(train, now)) % n) + n) % n;
  return Math.round(d * TRAIN_CONFIG.segment_seconds);
}

/** Trains in `direction` sorted by ETA at `stationId`. */
export function upcomingTrains(stationId: string, direction: Direction, now: number) {
  return TRAINS.filter((t) => t.direction === direction)
    .map((t) => ({ train: t, eta_seconds: etaSeconds(t, stationId, now) }))
    .sort((a, b) => a.eta_seconds - b.eta_seconds);
}

/** Split `total` into integer parts proportional to `weights` (largest remainder). */
export function apportion(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0) || 1;
  const raw = weights.map((w) => (w / sum) * total);
  const out = raw.map(Math.floor);
  let rest = total - out.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => ({ i, f: r - Math.floor(r) })).sort((a, b) => b.f - a.f);
  for (let k = 0; rest > 0 && k < order.length; k++, rest--) out[order[k].i]++;
  return out;
}

export function freeSeatsFor(loadPct: number, seatsTotal: number = TRAIN_CONFIG.seats_total_per_coach): number {
  const x = Math.max(0, (95 - loadPct) / 95);
  return Math.min(seatsTotal, Math.round(seatsTotal * Math.pow(x, 1.6)));
}

function simulateCoach(train: MockTrain, coachIdx: number, now: number, progress: number): SnapshotCoach {
  const t = Math.floor(now / BUCKET_MS) * BUCKET_MS;
  const ts = t / 1000;
  const n = STATIONS.length;
  const base = train.base_load[coachIdx] ?? 60;
  const drift =
    5 * Math.sin(ts / 47 + coachIdx * 1.7) +
    2.5 * Math.sin(ts / 13 + coachIdx * 2.3) +
    6 * Math.sin((Math.PI * progress) / n) -
    3;
  const load_pct = Math.max(5, Math.min(100, Math.round(base + drift)));
  const cap = TRAIN_CONFIG.coach_capacity;
  const seats_total = TRAIN_CONFIG.seats_total_per_coach;
  const people = Math.round((load_pct / 100) * cap);
  const seats_free = Math.min(freeSeatsFor(load_pct, seats_total), Math.max(0, seats_total - Math.min(people, seats_total)));
  const seated = Math.min(people, seats_total - seats_free);
  const standing = Math.max(0, people - seated);

  // Per-door spread changes slowly (every minute) so recommendations are stable.
  const rnd = seeded(hashString(`${train.train_id}:${coachIdx}:${Math.floor(now / 60_000)}`));
  const freeW = Array.from({ length: TRAIN_CONFIG.doors_per_side }, () => 0.15 + rnd() * rnd() * 2);
  const standW = freeW.map((w) => 0.3 + 1 / (w + 0.2) + rnd() * 0.5);
  const freeNear = apportion(seats_free, freeW);
  const standNear = apportion(standing, standW);

  const doors: SnapshotDoor[] = freeNear.map((f, i) => ({
    door_id: `C${coachIdx + 1}-D${i + 1}`,
    index: i + 1,
    standing_near: standNear[i],
    free_seats_near: f,
  }));

  return {
    coach_no: coachIdx + 1,
    people,
    seats_total,
    seats_free,
    load_pct,
    level: levelFor(load_pct),
    doors,
  };
}

export function simulateSnapshot(trainId: string, now: number = Date.now()): TrainSnapshot | null {
  const train = TRAIN_BY_ID[trainId];
  if (!train) return null;
  const order = stationsInOrder(train.direction);
  const p = trainProgress(train, now);
  const i = Math.floor(p);
  return {
    schema_version: "1.0",
    train_id: train.train_id,
    line: "pink",
    direction: train.direction,
    current_station_id: order[i].id,
    next_station_id: order[(i + 1) % order.length].id,
    updated_at: istIso(Math.floor(now / BUCKET_MS) * BUCKET_MS),
    coaches: Array.from({ length: TRAIN_CONFIG.coaches }, (_, c) => simulateCoach(train, c, now, p)),
  };
}
