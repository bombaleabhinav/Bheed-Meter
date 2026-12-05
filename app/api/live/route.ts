import { json } from "@/lib/http";
import { getLive } from "@/lib/inference";
import { forTrain, liveTrainId } from "@/lib/live";
import type { LiveFeed } from "@/lib/schemas";

export const dynamic = "force-dynamic";

/**
 * GET → the live looping-video cascade (JSON only), attached to the train the demo rider is waiting
 * for. Polled by the dashboard every tick; the snapshot / rider pages read the same state server-side.
 */
export async function GET() {
  const now = Date.now();
  const { state, source, error } = await getLive(now);
  const train_id = liveTrainId(now) ?? "";
  const body: LiveFeed = {
    ...state,
    train_id,
    coaches: state.coaches.map((c) => ({ ...c, analysis: c.analysis ? forTrain(c.analysis, train_id) : null })),
  };
  return json(body, { headers: { "x-bm-source": source, ...(error ? { "x-bm-fallback-reason": error.slice(0, 200) } : {}) } });
}
