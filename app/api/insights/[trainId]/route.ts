import { getSnapshot } from "@/lib/train";
import { getInsights } from "@/lib/gemini";
import { json, notFound } from "@/lib/http";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** GET → Insights (Gemini structured output, validated; mock fallback) */
export async function GET(_req: Request, { params }: { params: Promise<{ trainId: string }> }) {
  const { trainId } = await params;
  const snap = await getSnapshot(decodeURIComponent(trainId));
  if (!snap) return notFound(`unknown train ${trainId}`);
  return json(await getInsights(snap.snapshot, snap.liveAlerts, snap.liveCoaches));
}
