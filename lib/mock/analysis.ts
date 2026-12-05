import type {
  AnalysisResult,
  Anomaly,
  BBox,
  Detection,
  Door,
  DoorStatus,
  Frame,
  Position,
  SeatZone,
  ZoneStatus,
  ZoneStatusValue,
} from "@/lib/schemas";
import { TRAIN_BY_ID, TRAIN_CONFIG, hashString, levelFor, seeded } from "./config";
import sampleAnalyses from "./sample-analyses.json";
import { freeSeatsFor, apportion } from "./snapshot";

/** Default seat zones / doors per coach camera (used when the manager skips zone drawing). */
export function defaultLayout(coachNo: number): { seat_zones: SeatZone[]; doors: Door[] } {
  const p = `C${coachNo}`;
  const zoneX: Array<[number, number]> = [
    [0.05, 0.2],
    [0.3, 0.2],
    [0.55, 0.2],
    [0.78, 0.18],
  ];
  const doorX = [0.1, 0.35, 0.6, 0.85];
  return {
    seat_zones: zoneX.map(([x, w], i) => ({
      zone_id: `${p}-Z${i + 1}`,
      bbox: [x, 0.55, w, 0.35],
      capacity: 6,
      nearest_door_id: `${p}-D${i + 1}`,
    })),
    doors: doorX.map((x, i) => ({
      door_id: `${p}-D${i + 1}`,
      index: i + 1,
      side: "right",
      bbox: [x, 0.2, 0.06, 0.4],
    })),
  };
}

interface Person {
  id: number;
  posture: "seated" | "standing";
  zone_id: string | null;
  /** base image box */
  bbox: BBox;
  phase: number;
  conf: number;
  /** top-down map coords */
  mx: number;
  my: number;
  active: boolean;
}

interface ScriptedAnomaly extends Anomaly {
  from_ms: number;
  to_ms: number;
}

function scriptedAnomalies(coachNo: number, doors: Door[]): ScriptedAnomaly[] {
  const door = (i: number) => doors.find((d) => d.index === i) ?? doors[0];
  if (!door(1)) return [];
  if (coachNo === 2) {
    const d = door(3);
    return [
      {
        id: "A1",
        type: "unattended_bag",
        severity: "high",
        bbox: [Math.min(0.92, d.bbox[0] + 0.1), 0.75, 0.06, 0.08],
        message: `Bag left near Door ${d.index} for 40 s`,
        from_ms: 500,
        to_ms: Number.POSITIVE_INFINITY,
      },
    ];
  }
  if (coachNo === 3) {
    const d = door(4);
    return [
      {
        id: "A2",
        type: "overcrowding",
        severity: "medium",
        bbox: [Math.max(0, d.bbox[0] - 0.08), 0.12, 0.2, 0.6],
        message: `Dense standing crowd blocking Door ${d.index}`,
        from_ms: 12_000,
        to_ms: Number.POSITIVE_INFINITY,
      },
    ];
  }
  const d = door(1);
  return [
    {
      id: "A3",
      type: "door_obstruction",
      severity: "low",
      bbox: [d.bbox[0] - 0.01, d.bbox[1], d.bbox[2] + 0.02, d.bbox[3]],
      message: `Passenger leaning on Door ${d.index}`,
      from_ms: 20_000,
      to_ms: 26_000,
    },
  ];
}

export function anomaliesTimeline(coachNo: number, doors: Door[] = defaultLayout(coachNo).doors) {
  return scriptedAnomalies(coachNo, doors);
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;
const clamp01 = (n: number) => Math.max(0, Math.min(1, n));

function zoneStatusValue(free: number, capacity: number): ZoneStatusValue {
  if (free <= 0) return "full";
  if (free >= capacity / 2) return "free";
  return "partial";
}

export interface MockAnalysisInput {
  camera_id: string;
  train_id: string;
  coach_no: number;
  duration_ms?: number;
  width?: number;
  height?: number;
  seat_zones?: SeatZone[];
  doors?: Door[];
}

/**
 * Real cascade output (YOLO11-Pose + Gemini) for the three sample CCTV stills in backend/images,
 * pre-computed by backend/export_samples.py. Images are served from /coaches/coach-{n}.jpg.
 */
const SAMPLES = sampleAnalyses as unknown as Record<string, Omit<AnalysisResult, "camera_id" | "train_id" | "coach_no">>;

/** The analysis of the coach's sample still, for demo feeds (no clip, no custom zones). */
export function sampleAnalysis(input: Pick<MockAnalysisInput, "camera_id" | "train_id" | "coach_no">): AnalysisResult | null {
  const keys = Object.keys(SAMPLES);
  if (!keys.length) return null;
  const s = SAMPLES[String(((input.coach_no - 1) % keys.length) + 1)];
  return s ? { ...s, camera_id: input.camera_id, train_id: input.train_id, coach_no: input.coach_no } : null;
}

/**
 * Mock of the inference server. Demo feeds (no clip, no custom zones) get the real analysis of the
 * coach's sample still; uploaded clips get a deterministic ~2 fps timeline where people sway,
 * sit down / get up and counts drift, so overlays look alive.
 */
export function mockAnalysis(input: MockAnalysisInput): AnalysisResult {
  if (!input.duration_ms && !input.seat_zones?.length && !input.doors?.length) {
    const sample = sampleAnalysis(input);
    if (sample) return sample;
  }
  return simulatedAnalysis(input);
}

/** Deterministic simulated timeline (used for uploaded clips in mock mode). */
export function simulatedAnalysis(input: MockAnalysisInput): AnalysisResult {
  const coachNo = input.coach_no;
  const layout = defaultLayout(coachNo);
  const zones = input.seat_zones?.length ? input.seat_zones : layout.seat_zones;
  const doors = input.doors?.length ? input.doors : layout.doors;
  const duration = Math.max(2_000, Math.min(input.duration_ms ?? 30_000, 120_000));
  const fps = 2;
  const nFrames = Math.floor(duration / (1000 / fps));
  const rnd = seeded(hashString(`${input.camera_id}|${input.train_id}|${coachNo}`));

  const baseLoad = TRAIN_BY_ID[input.train_id]?.base_load[coachNo - 1] ?? [88, 64, 95][coachNo - 1] ?? 64;
  const seatsTotal = TRAIN_CONFIG.seats_total_per_coach;
  const visibleCap = zones.reduce((a, z) => a + z.capacity, 0) || 1;
  const scale = seatsTotal / visibleCap;

  // ---- initial population -------------------------------------------------
  const freeVisible = Math.round(freeSeatsFor(baseLoad, seatsTotal) / scale);
  const zoneFree = apportion(
    Math.min(visibleCap, freeVisible),
    zones.map((_, i) => (i === 2 ? 2.5 : 0.3) + rnd()),
  ).map((f, i) => Math.min(f, zones[i].capacity));

  let nextId = 1;
  const people: Person[] = [];
  zones.forEach((z, zi) => {
    const [zx, zy, zw, zh] = z.bbox;
    const slotW = zw / Math.max(1, z.capacity);
    const occupiedSlots = new Set<number>();
    const occ = z.capacity - zoneFree[zi];
    const slots = Array.from({ length: z.capacity }, (_, i) => i).sort(() => rnd() - 0.5);
    slots.slice(0, occ).forEach((s) => occupiedSlots.add(s));
    for (let s = 0; s < z.capacity; s++) {
      const bx = zx + s * slotW + slotW * 0.05;
      people.push({
        id: nextId++,
        posture: "seated",
        zone_id: z.zone_id,
        bbox: [bx, zy - 0.12 + rnd() * 0.03, slotW * 0.9, zh * 0.75 + 0.1],
        phase: rnd() * Math.PI * 2,
        conf: 0.8 + rnd() * 0.18,
        mx: zx + (s + 0.5) * slotW,
        my: 0.1,
        active: occupiedSlots.has(s),
      });
    }
  });

  const peopleTarget = Math.round((baseLoad / 100) * TRAIN_CONFIG.coach_capacity);
  const seatedTotal = seatsTotal - freeVisible * scale;
  const standingVisible = Math.max(1, Math.min(24, Math.round(Math.max(0, peopleTarget - seatedTotal) / scale)));
  const doorWeights = doors.map((_, i) => (i === 2 ? 0.4 : 1) + rnd());
  const standingPool = standingVisible + 4; // a few extra who board/alight during the clip
  for (let k = 0; k < standingPool; k++) {
    // cluster standing people around doors
    const total = doorWeights.reduce((a, b) => a + b, 0);
    let r = rnd() * total;
    let di = 0;
    while (di < doorWeights.length - 1 && r > doorWeights[di]) r -= doorWeights[di++];
    const d = doors[di];
    const cx = clamp01(d.bbox[0] + d.bbox[2] / 2 + (rnd() - 0.5) * 0.18);
    const h = 0.5 + rnd() * 0.12;
    const w = 0.045 + rnd() * 0.025;
    people.push({
      id: nextId++,
      posture: "standing",
      zone_id: null,
      bbox: [clamp01(cx - w / 2), 0.14 + rnd() * 0.12, w, h],
      phase: rnd() * Math.PI * 2,
      conf: 0.72 + rnd() * 0.25,
      mx: cx,
      my: 0.28 + rnd() * 0.44,
      active: k < standingVisible,
    });
  }

  const script = scriptedAnomalies(coachNo, doors);
  const frames: Frame[] = [];

  for (let f = 0; f < nFrames; f++) {
    const t_ms = f * (1000 / fps);

    // Drift: every ~4 s someone sits / stands up, someone boards or alights.
    if (f > 0 && f % 8 === 0) {
      const seated = people.filter((p) => p.posture === "seated");
      const flip = seated[Math.floor(rnd() * seated.length)];
      if (flip) flip.active = !flip.active;
      const standing = people.filter((p) => p.posture === "standing");
      const s = standing[Math.floor(rnd() * standing.length)];
      if (s) s.active = !s.active;
    }

    const active = people.filter((p) => p.active);
    const detections: Detection[] = active.map((p) => {
      const sway = p.posture === "standing" ? 0.006 : 0.0015;
      const [x, y, w, h] = p.bbox;
      return {
        id: p.id,
        class: "person",
        confidence: round3(Math.min(0.99, p.conf + Math.sin(f / 3 + p.phase) * 0.02)),
        bbox: [
          round3(clamp01(x + Math.sin(f / 5 + p.phase) * sway)),
          round3(clamp01(y + Math.cos(f / 7 + p.phase) * sway * 0.5)),
          round3(w),
          round3(h),
        ],
        posture: p.posture,
        zone_id: p.zone_id,
      };
    });

    const zone_status: ZoneStatus[] = zones.map((z) => {
      const occupied = active.filter((p) => p.zone_id === z.zone_id).length;
      const free = Math.max(0, z.capacity - occupied);
      return { zone_id: z.zone_id, occupied, free, status: zoneStatusValue(free, z.capacity) };
    });

    const standingNow = active.filter((p) => p.posture === "standing");
    const door_status: DoorStatus[] = doors.map((d) => {
      const dc = d.bbox[0] + d.bbox[2] / 2;
      return {
        door_id: d.door_id,
        standing_near: standingNow.filter((p) => Math.abs(p.bbox[0] + p.bbox[2] / 2 - dc) < 0.1).length,
        free_seats_near: zone_status
          .filter((zs) => zones.find((z) => z.zone_id === zs.zone_id)?.nearest_door_id === d.door_id)
          .reduce((a, zs) => a + zs.free, 0),
      };
    });

    const freeV = zone_status.reduce((a, z) => a + z.free, 0);
    const seats_free = Math.min(seatsTotal, Math.round(freeV * scale));
    const seated = seatsTotal - seats_free;
    const standing = Math.round(standingNow.length * scale);
    const peopleN = seated + standing;
    const load_pct = Math.min(100, Math.round((peopleN / TRAIN_CONFIG.coach_capacity) * 100));

    // Top-down map: visible half + mirrored opposite half of the coach.
    const positions: Position[] = [];
    for (const p of active) {
      const wob = Math.sin(f / 6 + p.phase) * (p.posture === "standing" ? 0.01 : 0);
      positions.push({ id: p.id, x: round3(clamp01(p.mx + wob)), y: round3(p.my) });
      positions.push({
        id: 1000 + p.id,
        x: round3(clamp01(p.mx + (p.posture === "standing" ? 0.03 : 0) - wob)),
        y: round3(p.posture === "seated" ? 0.9 : 1 - p.my),
      });
    }

    const anomalies: Anomaly[] = script
      .filter((a) => t_ms >= a.from_ms && t_ms <= a.to_ms)
      .map(({ id, type, severity, bbox, message }) => ({ id, type, severity, bbox, message }));

    frames.push({
      t_ms,
      detections,
      zone_status,
      door_status,
      positions,
      occupancy: {
        people: peopleN,
        seated,
        standing,
        seats_total: seatsTotal,
        seats_free,
        load_pct,
        level: levelFor(load_pct),
      },
      anomalies,
    });
  }

  return {
    schema_version: "1.0",
    camera_id: input.camera_id,
    train_id: input.train_id,
    coach_no: coachNo,
    video: { duration_ms: nFrames * (1000 / fps), width: input.width ?? 1280, height: input.height ?? 720, fps_analyzed: fps },
    processing: { model: "yolov8n-int8.onnx", device: "cpu", avg_latency_ms: 9.4 },
    seat_zones: zones,
    doors,
    frames,
  };
}

export function defaultCameraId(trainId: string, coachNo: number): string {
  return `${trainId.replace(/^PNK-/, "")}-C${coachNo}-CAM1`;
}
