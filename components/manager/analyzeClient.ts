import { z } from "zod";
import { AnalysisResult, type Camera, type Door, type SeatZone } from "@/lib/schemas";
import { postJson } from "./shared";

/**
 * Browser-side analysis flow.
 * Video files never go through Next.js / Vercel functions (body-size limits, and we never store video):
 *  - NEXT_PUBLIC_INFERENCE_URL set → multipart upload straight to `${url}/upload`; the server replies with
 *    either a full AnalysisResult or `{ video_url }`, which we then pass to /api/analyze.
 *  - Otherwise (mock mode) → skip the upload, simulate 1.5 s of work, and ask /api/analyze for the mock timeline.
 */

const INFER = (process.env.NEXT_PUBLIC_INFERENCE_URL ?? "").trim().replace(/\/$/, "");
export const directUploadUrl = (): string | null => (INFER ? `${INFER}/upload` : null);

export interface VideoMeta {
  duration_ms: number;
  width: number;
  height: number;
}

/** Read duration / size of a local clip without uploading it. */
export function probeVideo(url: string): Promise<VideoMeta | null> {
  return new Promise((resolve) => {
    const v = document.createElement("video");
    v.preload = "metadata";
    v.muted = true;
    let settled = false;
    const done = (m: VideoMeta | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      v.removeAttribute("src");
      v.load();
      resolve(m);
    };
    const timer = setTimeout(() => done(null), 8000);
    v.onloadedmetadata = () =>
      done({
        duration_ms: Number.isFinite(v.duration) && v.duration > 0 ? Math.round(v.duration * 1000) : 30_000,
        width: v.videoWidth || 1280,
        height: v.videoHeight || 720,
      });
    v.onerror = () => done(null);
    v.src = url;
  });
}

function uploadXhr(url: string, form: FormData, onProgress: (f: number) => void, signal?: AbortSignal): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open("POST", url);
    x.responseType = "json";
    x.timeout = 10 * 60_000;
    x.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    x.onload = () => (x.status >= 200 && x.status < 300 ? resolve(x.response) : reject(new Error(`upload failed (HTTP ${x.status})`)));
    x.onerror = () => reject(new Error("upload failed (network or CORS)"));
    x.ontimeout = () => reject(new Error("upload timed out"));
    signal?.addEventListener("abort", () => {
      x.abort();
      reject(new DOMException("aborted", "AbortError"));
    });
    x.send(form);
  });
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(t);
      reject(new DOMException("aborted", "AbortError"));
    });
  });

export interface RunAnalysisResult {
  analysis: AnalysisResult;
  source: "inference" | "mock";
  /** Why we fell back to mock, if we did. */
  note?: string;
}

export async function runAnalysis(opts: {
  file: File;
  camera: Camera;
  meta: VideoMeta | null;
  seat_zones?: SeatZone[];
  doors?: Door[];
  onProgress: (pct: number, stage: string) => void;
  signal?: AbortSignal;
}): Promise<RunAnalysisResult> {
  const { file, camera, meta, onProgress, signal } = opts;
  const body = {
    camera_id: camera.camera_id,
    train_id: camera.train_id,
    coach_no: camera.coach_no,
    ...(meta ?? {}),
    ...(opts.seat_zones?.length ? { seat_zones: opts.seat_zones } : {}),
    ...(opts.doors?.length ? { doors: opts.doors } : {}),
  };
  const sourceOf = (res: Response): "inference" | "mock" => (res.headers.get("x-bm-source") === "inference" ? "inference" : "mock");

  let note: string | undefined;
  const uploadUrl = directUploadUrl();
  if (uploadUrl) {
    try {
      const form = new FormData();
      form.append("file", file, file.name);
      form.append("camera_id", camera.camera_id);
      form.append("train_id", camera.train_id);
      form.append("coach_no", String(camera.coach_no));
      if (body.seat_zones) form.append("seat_zones", JSON.stringify(body.seat_zones));
      if (body.doors) form.append("doors", JSON.stringify(body.doors));
      onProgress(0, "Uploading to inference server…");
      const resp = await uploadXhr(uploadUrl, form, (f) => onProgress(Math.round(f * 70), "Uploading to inference server…"), signal);

      const direct = AnalysisResult.safeParse(resp);
      if (direct.success) {
        onProgress(100, "Done");
        return { analysis: direct.data, source: "inference" };
      }
      const ref = z.object({ video_url: z.string().url() }).safeParse(resp);
      if (!ref.success) throw new Error("inference server returned neither an AnalysisResult nor { video_url }");
      onProgress(80, "Analyzing…");
      const { data, res } = await postJson("/api/analyze", { ...body, video_url: ref.data.video_url }, AnalysisResult);
      onProgress(100, "Done");
      const fallback = res.headers.get("x-bm-fallback-reason") ?? undefined;
      return { analysis: data, source: sourceOf(res), note: fallback };
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") throw e;
      note = e instanceof Error ? e.message : String(e);
      console.warn("[analyze] direct upload failed, using mock:", note);
    }
  }

  // Mock mode: no upload, 1.5 s simulated processing.
  const start = performance.now();
  onProgress(5, "Analyzing (mock inference)…");
  while (performance.now() - start < 1500) {
    await sleep(100, signal);
    onProgress(Math.min(95, 5 + Math.round(((performance.now() - start) / 1500) * 90)), "Analyzing (mock inference)…");
  }
  const { data, res } = await postJson("/api/analyze", body, AnalysisResult);
  onProgress(100, "Done");
  return { analysis: data, source: sourceOf(res), note };
}

/**
 * Push the counts of ONE frame (the one on screen while a clip plays), so the train snapshot and the
 * riders' ticket pages follow the video in near real time. Only that frame's JSON is sent.
 */
export async function ingestFrame(analysis: AnalysisResult, index: number): Promise<void> {
  const frame = analysis.frames[Math.max(0, Math.min(index, analysis.frames.length - 1))];
  if (!frame) return;
  try {
    await postJson("/api/ingest", { analysis: { ...analysis, frames: [frame] } }, z.unknown());
  } catch (e) {
    console.warn("[ingest] live frame failed:", e);
  }
}

/** Push the JSON summary (never video) so the snapshot and rider pages reflect this coach. */
export async function ingest(analysis: AnalysisResult): Promise<void> {
  try {
    await postJson("/api/ingest", { analysis }, z.unknown());
  } catch (e) {
    console.warn("[ingest] failed:", e);
  }
}
