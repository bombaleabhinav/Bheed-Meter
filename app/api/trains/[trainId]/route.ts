import { getSnapshot } from "@/lib/train";
import { json, notFound } from "@/lib/http";

export const dynamic = "force-dynamic";

/** GET → TrainSnapshot */
export async function GET(_req: Request, { params }: { params: Promise<{ trainId: string }> }) {
  const { trainId } = await params;
  const snap = await getSnapshot(decodeURIComponent(trainId));
  if (!snap) return notFound(`unknown train ${trainId}`);
  return json(snap.snapshot, { headers: { "x-bm-live-coaches": snap.liveCoaches.join(",") } });
}
