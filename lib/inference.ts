import "server-only";
import { AnalysisResult, type AnalyzeRequest } from "@/lib/schemas";
import { mockAnalysis } from "@/lib/mock/analysis";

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
