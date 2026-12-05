import "server-only";
import { AnalysisResult, LiveState, type AnalyzeRequest } from "@/lib/schemas";
import { mockAnalysis } from "@/lib/mock/analysis";
import { mockLive } from "@/lib/mock/live";

export type LiveResult = { state: LiveState; source: "inference" | "mock"; error?: string };

const LIVE_CACHE_MS = 1000;
let liveCache: { at: number; value: Promise<LiveResult> } | null = null;

/**
 * Live looping-video cascade state. Proxies `${INFERENCE_URL}/live` (which also keeps the backend loop
 * running while anyone is watching); otherwise / on any failure, the wall-clock replay in lib/mock/live.ts.
 * Cached for 1 s per instance so the snapshot, rider and dashboard polls share one upstream request.
 */
export function getLive(now: number = Date.now()): Promise<LiveResult> {
  if (liveCache && now - liveCache.at < LIVE_CACHE_MS) return liveCache.value;
  const value = fetchLive(now);
  liveCache = { at: now, value };
  return value;
}

async function fetchLive(now: number): Promise<LiveResult> {
  const base = inferenceUrl();
  if (!base) return { state: mockLive(now), source: "mock" };
  try {
    const res = await fetch(`${base}/live`, { signal: AbortSignal.timeout(3000), cache: "no-store" });
    if (!res.ok) throw new Error(`inference server responded ${res.status}`);
    const parsed = LiveState.safeParse(await res.json());
    if (!parsed.success) throw new Error(`invalid live state: ${parsed.error.issues[0]?.path.join(".")} ${parsed.error.issues[0]?.message}`);
    return { state: parsed.data, source: "inference" };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.warn("[live] falling back to replay:", msg);
    return { state: mockLive(now), source: "mock", error: msg };
  }
}

export function inferenceUrl(): string | null {
  const u = (process.env.INFERENCE_URL || "").trim();
  return u ? u.replace(/\/$/, "") : null;
}

/**
 * Run analysis for one camera. Proxies to `${INFERENCE_URL}/analyze` when set,
 * validating the response with zod; falls back to the deterministic mock on any failure.
 */
export async function analyze(
  req: AnalyzeRequest & { duration_ms?: number; width?: number; height?: number },
): Promise<{ result: AnalysisResult; source: "inference" | "mock"; error?: string }> {
  const base = inferenceUrl();
  if (base) {
    try {
      const res = await fetch(`${base}/analyze`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(req),
        signal: AbortSignal.timeout(55_000),
        cache: "no-store",
      });
      if (!res.ok) throw new Error(`inference server responded ${res.status}`);
      const parsed = AnalysisResult.safeParse(await res.json());
      if (!parsed.success) throw new Error(`invalid AnalysisResult: ${parsed.error.issues[0]?.message}`);
      return { result: parsed.data, source: "inference" };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.warn("[inference] falling back to mock:", msg);
      return { result: mockAnalysis(req), source: "mock", error: msg };
    }
  }
  return { result: mockAnalysis(req), source: "mock" };
}
