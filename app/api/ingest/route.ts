import { z } from "zod";
import { AnalysisResult } from "@/lib/schemas";
import { istIso } from "@/lib/mock/config";
import { saveReading } from "@/lib/store";
import { badRequest, json, readJson } from "@/lib/http";

export const dynamic = "force-dynamic";

const Body = z.object({ analysis: AnalysisResult, t_ms: z.number().nonnegative().optional() });

/**
 * POST { analysis, t_ms? } — after the dashboard receives an AnalysisResult
 * (from the inference server or mock), it pushes the JSON summary here so the
 * TrainSnapshot / rider pages reflect the latest analysed coach.
 * Only aggregated JSON is stored — never video.
 */
export async function POST(req: Request) {
  const parsed = Body.safeParse(await readJson(req));
  if (!parsed.success) return badRequest(parsed.error);
  const { analysis, t_ms } = parsed.data;
  if (analysis.frames.length === 0) return badRequest("analysis has no frames");

  const frame =
    t_ms === undefined
      ? analysis.frames[analysis.frames.length - 1]
      : analysis.frames.reduce((best, f) => (Math.abs(f.t_ms - t_ms) < Math.abs(best.t_ms - t_ms) ? f : best));

  const seen = new Map<string, { t_ms: number; a: (typeof frame.anomalies)[number] }>();
  for (const f of analysis.frames) for (const a of f.anomalies) if (!seen.has(a.id)) seen.set(a.id, { t_ms: f.t_ms, a });

  const now = Date.now();
  await saveReading({
    train_id: analysis.train_id,
    coach_no: analysis.coach_no,
    camera_id: analysis.camera_id,
    people: frame.occupancy.people,
    seats_total: frame.occupancy.seats_total,
    seats_free: frame.occupancy.seats_free,
    load_pct: frame.occupancy.load_pct,
    level: frame.occupancy.level,
    doors: analysis.doors.map((d) => {
      const s = frame.door_status.find((x) => x.door_id === d.door_id);
      return { door_id: d.door_id, index: d.index, standing_near: s?.standing_near ?? 0, free_seats_near: s?.free_seats_near ?? 0 };
    }),
    alerts: [...seen.values()].map(({ t_ms: at, a }) => ({
      id: `${analysis.camera_id}-${a.id}`,
      coach_no: analysis.coach_no,
      camera_id: analysis.camera_id,
      t_ms: at,
      type: a.type,
      severity: a.severity,
      message: a.message,
      at: istIso(now),
    })),
    updated_at: istIso(now),
  });
  return json({ ok: true });
}
