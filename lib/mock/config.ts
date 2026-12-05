import type { Direction, Level, LocalizedText } from "@/lib/schemas";

/**
 * Hardcoded reference data.
 * PLACEHOLDER: the station list, coach layout and capacities below are demo
 * values. The route is configurable — edit STATIONS / TRAIN_CONFIG.
 */

export interface Station {
  id: string;
  name: LocalizedText;
  /** Platform side the doors open on, for riders facing the direction of travel. */
  platform_side: "left" | "right";
}

export const LINE = {
  id: "pink",
  name: { en: "Pink Line (Line 1)", mr: "गुलाबी मार्गिका (मार्ग १)", hi: "पिंक लाइन (लाइन 1)" },
  termini: {
    towards_maan: { en: "Towards Maan / Hinjewadi", mr: "माण / हिंजवडीकडे", hi: "माण / हिंजवडी की ओर" },
    towards_pcmc: { en: "Towards PCMC", mr: "पीसीएमसीकडे", hi: "पीसीएमसी की ओर" },
  } satisfies Record<Direction, LocalizedText>,
} as const;

/** Stations in order, PCMC → Maan. (Placeholder route.) */
export const STATIONS: Station[] = [
  { id: "PCMC", name: { en: "PCMC", mr: "पीसीएमसी", hi: "पीसीएमसी" }, platform_side: "left" },
  { id: "BHOSARI", name: { en: "Bhosari (Nashik Phata)", mr: "भोसरी (नाशिक फाटा)", hi: "भोसरी (नासिक फाटा)" }, platform_side: "left" },
  { id: "KASARWADI", name: { en: "Kasarwadi", mr: "कासारवाडी", hi: "कासारवाडी" }, platform_side: "right" },
  { id: "DAPODI", name: { en: "Dapodi", mr: "दापोडी", hi: "दापोडी" }, platform_side: "left" },
  { id: "KHADKI", name: { en: "Khadki", mr: "खडकी", hi: "खड़की" }, platform_side: "right" },
  { id: "SHIVAJINAGAR", name: { en: "Shivajinagar", mr: "शिवाजीनगर", hi: "शिवाजीनगर" }, platform_side: "left" },
  { id: "CIVIL_COURT", name: { en: "District Court", mr: "जिल्हा न्यायालय", hi: "जिला न्यायालय" }, platform_side: "right" },
  { id: "SPPU", name: { en: "Savitribai Phule Pune University", mr: "सावित्रीबाई फुले पुणे विद्यापीठ", hi: "सावित्रीबाई फुले पुणे विश्वविद्यालय" }, platform_side: "left" },
  { id: "AUNDH", name: { en: "Aundh", mr: "औंध", hi: "औंध" }, platform_side: "right" },
  { id: "BALEWADI_HS", name: { en: "Balewadi High Street", mr: "बालेवाडी हाय स्ट्रीट", hi: "बालेवाड़ी हाई स्ट्रीट" }, platform_side: "left" },
  { id: "BALEWADI_STADIUM", name: { en: "Balewadi Stadium", mr: "बालेवाडी स्टेडियम", hi: "बालेवाड़ी स्टेडियम" }, platform_side: "right" },
  { id: "WAKAD_CHOWK", name: { en: "Wakad Chowk", mr: "वाकड चौक", hi: "वाकड चौक" }, platform_side: "left" },
  { id: "MAAN", name: { en: "Maan (Hinjewadi Phase 3)", mr: "माण (हिंजवडी फेज ३)", hi: "माण (हिंजवडी फेज 3)" }, platform_side: "right" },
];

export const STATION_BY_ID: Record<string, Station> = Object.fromEntries(STATIONS.map((s) => [s.id, s]));

export function stationIndex(id: string): number {
  return STATIONS.findIndex((s) => s.id === id);
}

export function stationName(id: string, lang: keyof LocalizedText = "en"): string {
  return STATION_BY_ID[id]?.name[lang] ?? id;
}

/** PLACEHOLDER train layout — configurable. */
export const TRAIN_CONFIG = {
  coaches: 3,
  doors_per_side: 4,
  seats_total_per_coach: 48,
  /** People at which load_pct reaches 100% (placeholder comfort capacity). */
  coach_capacity: 72,
  /** Seconds a train takes per station (run + dwell). Kept short so demos roll over. */
  segment_seconds: 90,
} as const;

export interface MockTrain {
  train_id: string;
  direction: Direction;
  /** Position offset along the route, in stations. */
  offset: number;
  /** Baseline load % per coach — drifted over time by the simulator. */
  base_load: number[];
}

/** Two mock trains per direction. PNK-T07 is "next", PNK-T09 "following". */
export const TRAINS: MockTrain[] = [
  { train_id: "PNK-T07", direction: "towards_maan", offset: 0, base_load: [88, 64, 95] },
  { train_id: "PNK-T09", direction: "towards_maan", offset: STATIONS.length / 2, base_load: [58, 79, 41] },
  { train_id: "PNK-T08", direction: "towards_pcmc", offset: 2, base_load: [47, 72, 83] },
  { train_id: "PNK-T10", direction: "towards_pcmc", offset: 2 + STATIONS.length / 2, base_load: [91, 52, 66] },
];

export const TRAIN_BY_ID: Record<string, MockTrain> = Object.fromEntries(TRAINS.map((t) => [t.train_id, t]));

export const DEFAULT_TRAIN_ID = "PNK-T07";
export const DEMO_TICKET_ID = "DEMO-TICKET-001";

export function levelFor(loadPct: number): Level {
  if (loadPct < 40) return "low";
  if (loadPct < 70) return "medium";
  if (loadPct < 90) return "high";
  return "crush";
}

/** ISO-8601 timestamp in IST (+05:30). */
export function istIso(ms: number = Date.now()): string {
  const d = new Date(ms + 5.5 * 3600_000);
  return d.toISOString().replace(/\.\d{3}Z$/, "+05:30");
}

export function directionFor(stationId: string, destinationId: string): Direction {
  return stationIndex(destinationId) < stationIndex(stationId) ? "towards_pcmc" : "towards_maan";
}

export function platformFor(direction: Direction): string {
  return direction === "towards_maan" ? "2" : "1";
}

/** Small deterministic PRNG (mulberry32) so every serverless instance agrees. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
