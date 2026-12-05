import { json } from "@/lib/http";
import { inferenceUrl } from "@/lib/inference";
import { geminiEnabled, geminiModel } from "@/lib/gemini";
import { storageMode } from "@/lib/store";

export const dynamic = "force-dynamic";

export function GET() {
  return json({
    ok: true,
    inference: inferenceUrl() ? "remote" : "mock",
    gemini: geminiEnabled() ? geminiModel() : "mock",
    storage: storageMode(),
  });
}
