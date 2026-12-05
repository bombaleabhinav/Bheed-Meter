import type { AnalysisResult, Door, Frame, LiveCoach, LiveState, SeatZone } from "@/lib/schemas";
import { istIso } from "./config";
import liveAnalyses from "./live-analyses.json";

/**
 * Mock of GET {INFERENCE_URL}/live: replays one loop of real cascade output (YOLO11-Pose on the
 * looping coach videos, pre-computed by backend/export_samples.py) on the wall clock, with the same
 * tick timing as backend/server.py (mid-slot ticks every `interval_ms`), so the JSON keeps
 * updating and stays in step with public/live/coach-{n}.mp4.
 */

interface Position {
  t_ms: number;
  frame: Frame;
  seat_zones: SeatZone[];
  doors: Door[];
  record: Record<string, unknown> & { cascade_stats: Record<string, unknown> & { gemini_used: boolean; edge_resolved_people: number; escalated_crops_count: number }; recommendation_en: string; recommendation_mr: string; seats_unoccupied: number; available_standing_spots: number };
  gemini_model: string | null;
  latency_ms: number;
}
interface MockCoach {
  coach_no: number;
  coach_id: string;
  source_video: string;
  video: LiveCoach["video"];
  positions: Position[];
}
const DATA = liveAnalyses as unknown as { interval_ms: number; device: string; coaches: MockCoach[] };

export const LIVE_INTERVAL_MS = DATA.interval_ms;
const IST_OFFSET_MS = 5.5 * 3600_000;

function nearest(positions: Position[], t: number): Position {
  return positions.reduce((best, p) => (Math.abs(p.t_ms - t) < Math.abs(best.t_ms - t) ? p : best));
}

export function mockLive(now: number = Date.now()): LiveState {
  const interval = DATA.interval_ms;
  const half = Math.floor(interval / 2);
  const k = Math.floor((now - half) / interval);
  const slot = k * interval + half;

  const coaches: LiveCoach[] = DATA.coaches.map((c) => {
    const t = slot % c.video.duration_ms;
    const pos = nearest(c.positions, t);
    const rec = pos.record;
    const analysis: AnalysisResult = {
      schema_version: "1.0",
      camera_id: `LIVE-C${c.coach_no}`,
      train_id: "live",
      coach_no: c.coach_no,
      video: { duration_ms: c.video.duration_ms, width: c.video.width, height: c.video.height, fps_analyzed: Math.round((1000 / interval) * 1000) / 1000 },
      processing: { model: "yolo11n-pose + gemini cascade (replayed)", device: DATA.device, avg_latency_ms: pos.latency_ms },
      seat_zones: pos.seat_zones,
      doors: pos.doors,
      frames: c.positions.map((p) => ({ ...p.frame, t_ms: p.t_ms })),
      media: { kind: "video", url: c.video.url },
      summary: {
        pipeline: "live-looping-video-yolo11-pose-gemini-cascade",
        gemini_used: rec.cascade_stats.gemini_used,
        gemini_model: rec.cascade_stats.gemini_used ? pos.gemini_model : null,
        recommendation_en: rec.recommendation_en,
        recommendation_mr: rec.recommendation_mr,
        edge_resolved_people: rec.cascade_stats.edge_resolved_people,
        escalated_crops: rec.cascade_stats.escalated_crops_count,
      },
    };
    return {
      coach_no: c.coach_no,
      coach_id: c.coach_id,
      source_video: c.source_video,
      video: c.video,
      latest: { t_ms: pos.t_ms, sampled_at_ms: slot, cache_hit: true },
      record: { ...rec, cascade_stats: { ...rec.cascade_stats, cache_hit: true } },
      analysis,
    };
  });

  const best = coaches.reduce<LiveCoach | null>((b, c) => {
    const r = c.record as Position["record"];
    const br = b?.record as Position["record"] | undefined;
    if (!br) return c;
    return r.seats_unoccupied > br.seats_unoccupied || (r.seats_unoccupied === br.seats_unoccupied && r.available_standing_spots > br.available_standing_spots) ? c : b;
  }, null);

  return {
    pipeline: "live-looping-video-yolo11-pose-gemini-cascade",
    status: "running",
    error: null,
    cycle: Math.floor(((slot + IST_OFFSET_MS) % 86_400_000) / interval),
    sample_interval_ms: interval,
    server_time_ms: now,
    updated_at: istIso(slot),
    pose_model: "yolo11n-pose.pt",
    gemini_model: null,
    best_coach_no: best?.coach_no ?? null,
    coaches,
  };
}
