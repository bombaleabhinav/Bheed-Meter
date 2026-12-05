import { z } from "zod";
import { AnalysisResult } from "@/lib/schemas";
import { istIso } from "@/lib/mock/config";
import { saveReading } from "@/lib/store";
import { coachFromFrame } from "@/lib/live";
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
    ...coachFromFrame(analysis, frame),
    train_id: analysis.train_id,
    camera_id: analysis.camera_id,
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
