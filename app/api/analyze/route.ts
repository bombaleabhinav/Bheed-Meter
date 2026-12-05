import { z } from "zod";
import { AnalyzeRequest } from "@/lib/schemas";
import { analyze } from "@/lib/inference";
import { badRequest, json, readJson } from "@/lib/http";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const Body = AnalyzeRequest.extend({
  duration_ms: z.number().int().positive().max(600_000).optional(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
});

/** POST { camera_id, train_id, coach_no, video_url? } → AnalysisResult */
export async function POST(req: Request) {
  const parsed = Body.safeParse(await readJson(req));
  if (!parsed.success) return badRequest(parsed.error);
  const { result, source, error } = await analyze(parsed.data);
  return json(result, { headers: { "x-bm-source": source, ...(error ? { "x-bm-fallback-reason": error.slice(0, 200) } : {}) } });
}
