import "server-only";
import { GoogleGenAI, Type, type Schema } from "@google/genai";
import { z } from "zod";
import {
  CoachSummary,
  ForecastPoint,
  Insights,
  LocalizedText,
  type Alert,
  type TrainSnapshot,
} from "@/lib/schemas";
import { mockChatAnswer, mockInsights } from "@/lib/mock/insights";
import { STATION_BY_ID, istIso, stationName } from "@/lib/mock/config";
import { stationsInOrder } from "@/lib/mock/snapshot";
import type { RecommendationCore } from "@/lib/recommend";

let ai: GoogleGenAI | null | undefined;
function client(): GoogleGenAI | null {
  if (ai !== undefined) return ai;
  const key = process.env.GEMINI_API_KEY?.trim();
  ai = key ? new GoogleGenAI({ apiKey: key }) : null;
  return ai;
}
export const geminiModel = () => process.env.GEMINI_MODEL?.trim() || "gemini-2.5-flash";
export const geminiEnabled = () => client() !== null;

const TIMEOUT_MS = 12_000;

type GenerateParams = Parameters<GoogleGenAI["models"]["generateContent"]>[0];

/** Gemini often answers 503 "high demand" / 429 for a moment; retry briefly before falling back to mock. */
async function generateWithRetry(c: GoogleGenAI, params: GenerateParams) {
  const delays = [600, 1500];
  for (let attempt = 0; ; attempt++) {
    try {
      return await c.models.generateContent(params);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const transient = /(503|429)|UNAVAILABLE|RESOURCE_EXHAUSTED|high demand/i.test(msg);
      if (!transient || attempt >= delays.length || params.config?.abortSignal?.aborted) throw e;
      await new Promise((r) => setTimeout(r, delays[attempt]));
    }
  }
}

/** Tiny TTL cache (per instance) so polling doesn't burn Gemini quota. */
const cache = new Map<string, { at: number; value: unknown }>();
async function cached<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value as T;
  const value = await fn();
  cache.set(key, { at: Date.now(), value });
  if (cache.size > 500) cache.delete(cache.keys().next().value as string);
  return value;
}

async function generateJson<T>(prompt: string, schema: Schema, validator: z.ZodType<T>, system: string): Promise<T> {
  const c = client();
  if (!c) throw new Error("GEMINI_API_KEY not set");
  const res = await generateWithRetry(c, {
    model: geminiModel(),
    contents: prompt,
    config: {
      systemInstruction: system,
      responseMimeType: "application/json",
      responseSchema: schema,
      temperature: 0.3,
      abortSignal: AbortSignal.timeout(TIMEOUT_MS),
    },
  });
  const text = res.text;
  if (!text) throw new Error("empty Gemini response");
  return validator.parse(JSON.parse(text));
}

const SYSTEM = `You are BheedMeter, a crowd-analytics assistant for Pune Metro (Pink Line) control-room staff.
You receive JSON produced by in-coach CCTV analysis (YOLO person detection + seat zones). Be factual,
concise and only use numbers present in the data. Coaches are numbered 1 (front) to 3. Doors are numbered 1–4.`;

/* ------------------------------------------------------------------ */
/* Insights (summaries + forecast; alerts come from the CV pipeline)    */
/* ------------------------------------------------------------------ */

const InsightsGemini = z.object({
  summaries: z.array(CoachSummary).min(1),
  forecast: z.array(ForecastPoint).min(1),
});

const insightsSchema: Schema = {
  type: Type.OBJECT,
  properties: {
    summaries: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          coach_no: { type: Type.INTEGER },
          text: { type: Type.STRING, description: "One short sentence (max ~25 words) for the control room." },
        },
        required: ["coach_no", "text"],
        propertyOrdering: ["coach_no", "text"],
      },
    },
    forecast: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          station_id: { type: Type.STRING },
          eta: { type: Type.STRING, description: "ISO 8601 with +05:30" },
          coach_load_pct: { type: Type.ARRAY, items: { type: Type.NUMBER } },
        },
        required: ["station_id", "eta", "coach_load_pct"],
        propertyOrdering: ["station_id", "eta", "coach_load_pct"],
      },
    },
  },
  required: ["summaries", "forecast"],
  propertyOrdering: ["summaries", "forecast"],
};

export async function getInsights(snapshot: TrainSnapshot, extraAlerts: Alert[] = [], liveCoaches: readonly number[] = []): Promise<Insights> {
  const now = Date.now();
  const base = mockInsights(snapshot, now, liveCoaches);
  const alerts = dedupeAlerts([...extraAlerts, ...base.alerts]);
  if (!client()) return { ...base, alerts };

  const bucket = Math.floor(now / 30_000);
  try {
    // Keyed on the coaches' levels, not updated_at: the live cascade bumps updated_at every 2.5 s.
    const state = snapshot.coaches.map((c) => c.level[0]).join("");
    const g = await cached(`insights:${snapshot.train_id}:${bucket}:${state}`, 30_000, () => {
      const order = stationsInOrder(snapshot.direction);
      const i = order.findIndex((s) => s.id === snapshot.current_station_id);
      const upcoming = base.forecast.map((f) => ({ station_id: f.station_id, name: stationName(f.station_id), eta: f.eta }));
      const prompt = `Current time: ${istIso(now)}.
Train snapshot JSON:
${JSON.stringify(snapshot)}

Active safety alerts JSON:
${JSON.stringify(alerts)}

Upcoming stations (in order) with ETAs: ${JSON.stringify(upcoming)}
Route position: station ${i + 1} of ${order.length}; the line runs through office/IT areas towards ${order[order.length - 1].name.en}.
Baseline statistical forecast (coach_load_pct per coach, for reference): ${JSON.stringify(base.forecast)}

Return JSON with:
- "summaries": exactly one entry per coach (${snapshot.coaches.length} coaches) — where free seats are, where standing crowd is, and advice if crush/high.
- "forecast": one entry per upcoming station listed above (same station_id and eta), each with coach_load_pct = ${snapshot.coaches.length} integers 0–100 (coach 1..${snapshot.coaches.length}).`;
      return generateJson(prompt, insightsSchema, InsightsGemini, SYSTEM);
    });
    return Insights.parse({
      train_id: snapshot.train_id,
      generated_at: istIso(now),
      summaries: g.summaries.slice(0, snapshot.coaches.length),
      alerts,
      forecast: g.forecast.filter((f) => STATION_BY_ID[f.station_id]).slice(0, 6),
      source: "gemini",
    });
  } catch (e) {
    console.warn("[gemini] insights fallback:", e instanceof Error ? e.message : e);
    return { ...base, alerts };
  }
}

function dedupeAlerts(alerts: Alert[]): Alert[] {
  const seen = new Set<string>();
  return alerts.filter((a) => {
    const k = `${a.coach_no}:${a.type}:${a.message}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/* ------------------------------------------------------------------ */
/* Chat                                                                 */
/* ------------------------------------------------------------------ */

export async function chat(
  snapshot: TrainSnapshot,
  alerts: Alert[],
  question: string,
  history: Array<{ role: "user" | "assistant"; text: string }> = [],
): Promise<{ answer: string; source: "gemini" | "mock" }> {
  const c = client();
  if (!c) return { answer: mockChatAnswer(snapshot, question), source: "mock" };
  try {
    const context = `Latest train snapshot JSON (updated ${snapshot.updated_at}):
${JSON.stringify(snapshot)}
Station names: ${JSON.stringify({ current: stationName(snapshot.current_station_id), next: stationName(snapshot.next_station_id) })}
Active alerts JSON: ${JSON.stringify(alerts)}`;
    const res = await generateWithRetry(c, {
      model: geminiModel(),
      contents: [
        { role: "user", parts: [{ text: context }] },
        { role: "model", parts: [{ text: "Understood. I will answer using only this data." }] },
        ...history.slice(-8).map((h) => ({ role: h.role === "user" ? "user" : "model", parts: [{ text: h.text }] })),
        { role: "user", parts: [{ text: question }] },
      ],
      config: {
        systemInstruction: `${SYSTEM}\nAnswer in 1–4 short sentences or bullets. If the data cannot answer, say so.`,
        temperature: 0.2,
        abortSignal: AbortSignal.timeout(TIMEOUT_MS),
      },
    });
    const answer = res.text?.trim();
    if (!answer) throw new Error("empty answer");
    return { answer, source: "gemini" };
  } catch (e) {
    console.warn("[gemini] chat fallback:", e instanceof Error ? e.message : e);
    return { answer: mockChatAnswer(snapshot, question), source: "mock" };
  }
}

/* ------------------------------------------------------------------ */
/* Rider reason (all three languages, cached per recommendation)        */
/* ------------------------------------------------------------------ */

const reasonSchema: Schema = {
  type: Type.OBJECT,
  properties: {
    en: { type: Type.STRING },
    mr: { type: Type.STRING },
    hi: { type: Type.STRING },
  },
  required: ["en", "mr", "hi"],
  propertyOrdering: ["en", "mr", "hi"],
};

export async function riderReason(
  rec: RecommendationCore,
  snapshot: TrainSnapshot,
): Promise<{ reason: LocalizedText; source: "gemini" | "mock" }> {
  if (!client()) return { reason: rec.reason, source: "mock" };
  const coach = snapshot.coaches.find((c) => c.coach_no === rec.coach_no);
  const key = `reason:${snapshot.train_id}:${rec.coach_no}:${rec.door_index}:${rec.free_seats_near}:${coach?.level}:${rec.pinned ? "pin" : "auto"}`;
  try {
    const reason = await cached(key, 5 * 60_000, () =>
      generateJson(
        `A metro rider is about to board. Recommendation: Coach ${rec.coach_no}, Door ${rec.door_index}, about ${rec.free_seats_near} free seats near that door.${
          rec.pinned ? " The metro control room chose this coach for riders (it is not necessarily the emptiest); say so, and don't claim it has the most seats." : ""
        }
Coaches: ${JSON.stringify(snapshot.coaches.map(({ coach_no, load_pct, level, seats_free }) => ({ coach_no, load_pct, level, seats_free })))}
Write ONE friendly sentence (max 18 words) explaining why, in English ("en"), Marathi ("mr", Devanagari digits) and Hindi ("hi").`,
        reasonSchema,
        LocalizedText,
        "You write short, friendly, plain-language rider guidance for Pune Metro. No emojis.",
      ),
    );
    return { reason, source: "gemini" };
  } catch (e) {
    console.warn("[gemini] reason fallback:", e instanceof Error ? e.message : e);
    return { reason: rec.reason, source: "mock" };
  }
}
