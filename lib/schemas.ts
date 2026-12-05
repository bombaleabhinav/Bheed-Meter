import { z } from "zod";

/** Normalized [x, y, w, h] box, top-left origin, all values 0–1. */
export const BBox = z.tuple([z.number(), z.number(), z.number(), z.number()]);
export type BBox = z.infer<typeof BBox>;

export const Level = z.enum(["low", "medium", "high", "crush"]);
export type Level = z.infer<typeof Level>;

export const Lang = z.enum(["en", "mr", "hi"]);
export type Lang = z.infer<typeof Lang>;

export const Severity = z.enum(["low", "medium", "high"]);
export type Severity = z.infer<typeof Severity>;

export const Direction = z.enum(["towards_maan", "towards_pcmc"]);
export type Direction = z.infer<typeof Direction>;

export const ZoneStatusValue = z.enum(["free", "partial", "full"]);
export type ZoneStatusValue = z.infer<typeof ZoneStatusValue>;

/* ------------------------------------------------------------------ */
/* 6.1 AnalysisResult                                                  */
/* ------------------------------------------------------------------ */

export const SeatZone = z.object({
  zone_id: z.string(),
  bbox: BBox,
  capacity: z.number().int().nonnegative(),
  nearest_door_id: z.string(),
});
export type SeatZone = z.infer<typeof SeatZone>;

export const Door = z.object({
  door_id: z.string(),
  index: z.number().int().min(1),
  side: z.enum(["left", "right"]),
  bbox: BBox,
});
export type Door = z.infer<typeof Door>;

export const Detection = z.object({
  id: z.number().int(),
  class: z.string(),
  confidence: z.number().min(0).max(1),
  bbox: BBox,
  posture: z.enum(["seated", "standing"]).nullable().optional(),
  zone_id: z.string().nullable().optional(),
});
export type Detection = z.infer<typeof Detection>;

export const ZoneStatus = z.object({
  zone_id: z.string(),
  occupied: z.number().int().nonnegative(),
  free: z.number().int().nonnegative(),
  status: ZoneStatusValue,
});
export type ZoneStatus = z.infer<typeof ZoneStatus>;

export const DoorStatus = z.object({
  door_id: z.string(),
  standing_near: z.number().int().nonnegative(),
  free_seats_near: z.number().int().nonnegative(),
});
export type DoorStatus = z.infer<typeof DoorStatus>;

export const Position = z.object({ id: z.number().int(), x: z.number(), y: z.number() });
export type Position = z.infer<typeof Position>;

export const Occupancy = z.object({
  people: z.number().int().nonnegative(),
  seated: z.number().int().nonnegative(),
  standing: z.number().int().nonnegative(),
  seats_total: z.number().int().positive(),
  seats_free: z.number().int().nonnegative(),
  load_pct: z.number().min(0),
  level: Level,
});
export type Occupancy = z.infer<typeof Occupancy>;

export const Anomaly = z.object({
  id: z.string(),
  type: z.string(),
  severity: Severity,
  bbox: BBox,
  message: z.string(),
});
export type Anomaly = z.infer<typeof Anomaly>;

export const Frame = z.object({
  t_ms: z.number().nonnegative(),
  detections: z.array(Detection),
  zone_status: z.array(ZoneStatus),
  door_status: z.array(DoorStatus),
  positions: z.array(Position),
  occupancy: Occupancy,
  anomalies: z.array(Anomaly),
});
export type Frame = z.infer<typeof Frame>;

export const AnalysisResult = z.object({
  schema_version: z.literal("1.0"),
  camera_id: z.string(),
  train_id: z.string(),
  coach_no: z.number().int().min(1),
  video: z.object({
    duration_ms: z.number().nonnegative(),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    fps_analyzed: z.number().positive(),
  }),
  processing: z.object({
    model: z.string(),
    device: z.string(),
    avg_latency_ms: z.number().nonnegative(),
  }),
  seat_zones: z.array(SeatZone),
  doors: z.array(Door),
  frames: z.array(Frame),
  /** What the frames were computed from, when the dashboard can show it (e.g. a sample CCTV still). */
  media: z.object({ kind: z.enum(["image", "video"]), url: z.string().nullable() }).optional(),
  /** Cascade summary from the inference server (YOLO11-Pose on the edge + Gemini on uncertain crops). */
  summary: z
    .object({
      pipeline: z.string(),
      gemini_used: z.boolean(),
      gemini_model: z.string().nullable(),
      recommendation_en: z.string(),
      recommendation_mr: z.string(),
      edge_resolved_people: z.number().int().nonnegative(),
      escalated_crops: z.number().int().nonnegative(),
    })
    .optional(),
});
export type AnalysisResult = z.infer<typeof AnalysisResult>;

/* ------------------------------------------------------------------ */
/* Live cascade (GET {INFERENCE_URL}/live → GET /api/live)              */
/* ------------------------------------------------------------------ */

/** One coach of the live looping-video cascade. `analysis.frames` holds the latest result per sampled
 *  position in the loop, so a player at video time t shows the nearest frame. */
export const LiveCoach = z.object({
  coach_no: z.number().int().min(1),
  coach_id: z.string(),
  source_video: z.string(),
  video: z.object({ url: z.string(), duration_ms: z.number().positive(), width: z.number().int().positive(), height: z.number().int().positive() }),
  latest: z.object({ t_ms: z.number().nonnegative(), sampled_at_ms: z.number(), cache_hit: z.boolean() }).nullable(),
  /** The cascade's own per-coach record (live_video_cascade.py format), passed through. */
  record: z.record(z.unknown()).nullable(),
  analysis: AnalysisResult.nullable(),
});
export type LiveCoach = z.infer<typeof LiveCoach>;

export const LiveState = z.object({
  pipeline: z.string(),
  status: z.enum(["running", "warming", "idle", "error"]),
  error: z.string().nullable().optional(),
  cycle: z.number().int().nonnegative(),
  sample_interval_ms: z.number().positive(),
  /** Server clock when the response was built: the player keeps video time = clock mod duration. */
  server_time_ms: z.number(),
  updated_at: z.string().nullable(),
  pose_model: z.string(),
  gemini_model: z.string().nullable(),
  best_coach_no: z.number().int().nullable(),
  coaches: z.array(LiveCoach),
});
export type LiveState = z.infer<typeof LiveState>;

/** /api/live response: the live state plus the train it is attached to. */
export const LiveFeed = LiveState.extend({ train_id: z.string() });
export type LiveFeed = z.infer<typeof LiveFeed>;

export const AnalyzeRequest = z.object({
  camera_id: z.string().min(1),
  train_id: z.string().min(1),
  coach_no: z.coerce.number().int().min(1).max(3),
  video_url: z.string().url().optional(),
  seat_zones: z.array(SeatZone).optional(),
  doors: z.array(Door).optional(),
});
export type AnalyzeRequest = z.infer<typeof AnalyzeRequest>;

/* ------------------------------------------------------------------ */
/* 6.2 TrainSnapshot                                                   */
/* ------------------------------------------------------------------ */

export const SnapshotDoor = z.object({
  door_id: z.string(),
  index: z.number().int().min(1),
  standing_near: z.number().int().nonnegative(),
  free_seats_near: z.number().int().nonnegative(),
});
export type SnapshotDoor = z.infer<typeof SnapshotDoor>;

export const SnapshotCoach = z.object({
  coach_no: z.number().int().min(1),
  people: z.number().int().nonnegative(),
  seats_total: z.number().int().positive(),
  seats_free: z.number().int().nonnegative(),
  load_pct: z.number().min(0),
  level: Level,
  doors: z.array(SnapshotDoor),
});
export type SnapshotCoach = z.infer<typeof SnapshotCoach>;

export const TrainSnapshot = z.object({
  schema_version: z.literal("1.0"),
  train_id: z.string(),
  line: z.literal("pink"),
  direction: Direction,
  current_station_id: z.string(),
  next_station_id: z.string(),
  updated_at: z.string(),
  coaches: z.array(SnapshotCoach),
});
export type TrainSnapshot = z.infer<typeof TrainSnapshot>;

/* ------------------------------------------------------------------ */
/* 6.3 Insights                                                        */
/* ------------------------------------------------------------------ */

export const CoachSummary = z.object({ coach_no: z.number().int().min(1), text: z.string() });

export const Alert = z.object({
  id: z.string(),
  coach_no: z.number().int().min(1),
  camera_id: z.string(),
  t_ms: z.number().nonnegative(),
  type: z.string(),
  severity: Severity,
  message: z.string(),
  at: z.string(),
});
export type Alert = z.infer<typeof Alert>;

export const ForecastPoint = z.object({
  station_id: z.string(),
  eta: z.string(),
  coach_load_pct: z.array(z.number()),
});
export type ForecastPoint = z.infer<typeof ForecastPoint>;

export const Insights = z.object({
  train_id: z.string(),
  generated_at: z.string(),
  summaries: z.array(CoachSummary),
  alerts: z.array(Alert),
  forecast: z.array(ForecastPoint),
  source: z.enum(["gemini", "mock"]).optional(),
});
export type Insights = z.infer<typeof Insights>;

/* ------------------------------------------------------------------ */
/* 6.4 Ticket                                                          */
/* ------------------------------------------------------------------ */

export const Ticket = z.object({
  ticket_id: z.string(),
  station_id: z.string(),
  destination_id: z.string(),
  direction: Direction,
  platform: z.string(),
  language: Lang,
  phone: z.string().nullable(),
  created_at: z.string(),
  track_url: z.string(),
});
export type Ticket = z.infer<typeof Ticket>;

export const CreateTicketRequest = z.object({
  station_id: z.string().min(1),
  destination_id: z.string().min(1),
  language: Lang.default("en"),
  phone: z.string().min(5).max(20).nullable().optional(),
});
export type CreateTicketRequest = z.infer<typeof CreateTicketRequest>;

/* ------------------------------------------------------------------ */
/* 6.5 RiderView                                                       */
/* ------------------------------------------------------------------ */

export const LocalizedText = z.object({ en: z.string(), mr: z.string(), hi: z.string() });
export type LocalizedText = z.infer<typeof LocalizedText>;

/** Traffic-light door guidance: green = board here, yellow = room to stand, red = crowded. */
export const DoorState = z.enum(["recommended", "standing", "crowded"]);
export type DoorState = z.infer<typeof DoorState>;

export const RiderCoach = z.object({
  coach_no: z.number().int().min(1),
  load_pct: z.number(),
  level: Level,
  seats_free: z.number().int().nonnegative(),
  doors: z.array(z.object({ door_id: z.string(), index: z.number().int(), status: DoorState })),
});
export type RiderCoach = z.infer<typeof RiderCoach>;

export const Recommendation = z.object({
  coach_no: z.number().int(),
  door_id: z.string(),
  door_index: z.number().int(),
  free_seats_near: z.number().int().nonnegative(),
  reason: LocalizedText,
});
export type Recommendation = z.infer<typeof Recommendation>;

export const RiderView = z.object({
  ticket: Ticket.pick({ ticket_id: true, station_id: true, platform: true, direction: true, language: true }),
  station: z.object({ id: z.string(), name: LocalizedText, platform_side: z.enum(["left", "right"]) }),
  next_train: z
    .object({
      train_id: z.string(),
      eta_seconds: z.number().int(),
      level: Level,
      coaches: z.array(RiderCoach),
    })
    .nullable(),
  following_train: z.object({ train_id: z.string(), eta_seconds: z.number().int() }).nullable().optional(),
  recommendation: Recommendation.nullable(),
  updated_at: z.string(),
});
export type RiderView = z.infer<typeof RiderView>;

/* ------------------------------------------------------------------ */
/* Chat + cameras                                                      */
/* ------------------------------------------------------------------ */

export const ChatRequest = z.object({
  train_id: z.string().min(1),
  question: z.string().min(1).max(500),
  history: z
    .array(z.object({ role: z.enum(["user", "assistant"]), text: z.string().max(2000) }))
    .max(20)
    .optional(),
});
export const ChatResponse = z.object({ answer: z.string(), source: z.enum(["gemini", "mock"]) });
export type ChatResponse = z.infer<typeof ChatResponse>;

export const Camera = z.object({
  camera_id: z.string(),
  name: z.string().min(1),
  train_id: z.string().min(1),
  coach_no: z.number().int().min(1).max(3),
  source_type: z.enum(["upload", "rtsp"]),
  rtsp_url: z.string().nullable(),
  seat_zones: z.array(SeatZone).nullable(),
  doors: z.array(Door).nullable(),
  created_at: z.string(),
});
export type Camera = z.infer<typeof Camera>;

export const CreateCameraRequest = Camera.omit({ camera_id: true, created_at: true }).extend({
  camera_id: z.string().optional(),
});
export type CreateCameraRequest = z.infer<typeof CreateCameraRequest>;
