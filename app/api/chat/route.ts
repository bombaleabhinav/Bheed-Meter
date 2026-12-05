import { ChatRequest, ChatResponse } from "@/lib/schemas";
import { getSnapshot } from "@/lib/train";
import { chat } from "@/lib/gemini";
import { mockAlerts } from "@/lib/mock/insights";
import { badRequest, json, notFound, readJson } from "@/lib/http";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** POST { train_id, question } → { answer, source } */
export async function POST(req: Request) {
  const parsed = ChatRequest.safeParse(await readJson(req));
  if (!parsed.success) return badRequest(parsed.error);
  const snap = await getSnapshot(parsed.data.train_id);
  if (!snap) return notFound(`unknown train ${parsed.data.train_id}`);
  const alerts = [...snap.liveAlerts, ...mockAlerts(parsed.data.train_id, Date.now(), snap.liveCoaches)];
  const out = await chat(snap.snapshot, alerts, parsed.data.question, parsed.data.history);
  return json(ChatResponse.parse(out));
}
