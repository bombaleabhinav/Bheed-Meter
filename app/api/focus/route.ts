import { z } from "zod";
import { TRAIN_CONFIG } from "@/lib/mock/config";
import { simulateSnapshot } from "@/lib/mock/snapshot";
import { FOCUS_TTL_MS, getRiderFocus, setRiderFocus } from "@/lib/store";
import { badRequest, json, notFound, readJson } from "@/lib/http";

export const dynamic = "force-dynamic";

const Body = z.object({
  train_id: z.string().min(1),
  coach_no: z.number().int().min(1).max(TRAIN_CONFIG.coaches).nullable(),
});

/**
 * POST { train_id, coach_no | null } — the control room's selected coach for a train ("Riders follow
 * selection" on the dashboard). Riders of that train are told to board it until it is cleared or
 * expires (FOCUS_TTL_MS without a refresh). Manager only (middleware.ts).
 */
export async function POST(req: Request) {
  const parsed = Body.safeParse(await readJson(req));
  if (!parsed.success) return badRequest(parsed.error);
  const { train_id, coach_no } = parsed.data;
  if (!simulateSnapshot(train_id)) return notFound("unknown train");
  setRiderFocus(train_id, coach_no);
  return json({ train_id, coach_no: getRiderFocus(train_id), ttl_ms: FOCUS_TTL_MS });
}
