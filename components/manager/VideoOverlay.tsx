"use client";
import { useEffect, useRef, useState } from "react";
import type { AnalysisResult, Frame } from "@/lib/schemas";
import { ZONE_FILL, ZONE_STROKE, nearestFrameIndex, timelineDuration, zoneStatusAt } from "./shared";

interface Props {
  analysis: AnalysisResult | null;
  /** Object URL of the uploaded clip; null → draw a simulated coach interior instead. */
  videoUrl: string | null;
  /** Jump request — applied whenever `nonce` changes. */
  seek?: { ms: number; nonce: number } | null;
  onFrame?: (index: number) => void;
  label?: string;
  /**
   * Live looping-video cascade: the video is kept at (server clock mod duration) so it shows what the
   * server sampled; no controls / seeking; only person boxes are drawn (zones are fitted per scene).
   */
  live?: { clockOffsetMs: number; durationMs: number; caption?: string } | null;
}

/** Re-seek a live video only when it drifts this far from the server clock (seeks stall playback). */
const LIVE_MAX_DRIFT_S = 0.35;

/**
 * <video> + <canvas> overlay. On every animation frame we pick the analysis frame
 * whose t_ms is nearest to video.currentTime and redraw boxes, seat zones, door tags
 * and anomalies. All coordinates are normalized 0–1 and scaled to the rendered size.
 */
export function VideoOverlay({ analysis, videoUrl, seek, onFrame, label, live }: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [aspect, setAspect] = useState(16 / 9);
  const [videoError, setVideoError] = useState(false);
  // A still frame the analysis was computed from (e.g. a sample CCTV image), shown under the overlay.
  const imageUrl = !videoUrl && analysis?.media?.kind === "image" ? analysis.media.url : null;
  const [imageFailed, setImageFailed] = useState(false);
  const showImageRef = useRef(false);
  showImageRef.current = !!imageUrl && !imageFailed;

  const analysisRef = useRef(analysis);
  const onFrameRef = useRef(onFrame);
  const videoUrlRef = useRef(videoUrl);
  const labelRef = useRef(label);
  const clockStart = useRef(0);
  const lastIdx = useRef(-1);
  const liveRef = useRef(live);
  const lastLiveSeek = useRef(0);
  analysisRef.current = analysis;
  onFrameRef.current = onFrame;
  // A live clip the browser can't play falls back to the simulated interior (e.g. the static demo).
  videoUrlRef.current = live && videoError ? null : videoUrl;
  labelRef.current = label;
  liveRef.current = live;

  useEffect(() => {
    if ((!videoUrl || (live && videoError)) && analysis) setAspect(analysis.video.width / analysis.video.height || 16 / 9);
  }, [analysis, videoUrl, live, videoError]);

  // Keep the canvas backing store matched to the rendered size (and DPR).
  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    if (!wrap || !canvas) return;
    const resize = () => {
      const r = wrap.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.max(1, Math.round(r.width * dpr));
      canvas.height = Math.max(1, Math.round(r.height * dpr));
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(wrap);
    return () => ro.disconnect();
  }, []);

  // Draw loop.
  useEffect(() => {
    clockStart.current = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext("2d");
      if (!canvas || !ctx) return;
      const W = canvas.width;
      const H = canvas.height;
      const px = window.devicePixelRatio || 1;
      ctx.clearRect(0, 0, W, H);

      const a = analysisRef.current;
      const hasVideo = !!videoUrlRef.current;
      const lv = liveRef.current;
      const v = videoRef.current;
      if (lv && hasVideo && v && v.readyState >= 1 && lv.durationMs > 0) {
        const dur = lv.durationMs / 1000;
        const target = (((Date.now() + lv.clockOffsetMs) % lv.durationMs) + lv.durationMs) % lv.durationMs / 1000;
        let drift = v.currentTime - target;
        if (drift > dur / 2) drift -= dur;
        else if (drift < -dur / 2) drift += dur;
        if (Math.abs(drift) > LIVE_MAX_DRIFT_S && now - lastLiveSeek.current > 1000) {
          lastLiveSeek.current = now;
          v.currentTime = target;
        }
        if (v.paused) void v.play().catch(() => undefined);
      }
      if (!a || a.frames.length === 0) {
        if (!hasVideo) drawEmpty(ctx, W, H, px);
        else if (lv) drawLiveChrome(ctx, W, H, px, now, `${labelRef.current ?? "camera"} · warming up the cascade…`);
        return;
      }
      const t = hasVideo ? (v ? v.currentTime * 1000 : 0) : (now - clockStart.current) % timelineDuration(a);
      const i = nearestFrameIndex(a.frames, t);
      if (i !== lastIdx.current) {
        lastIdx.current = i;
        onFrameRef.current?.(i);
      }
      const frame = a.frames[i];
      if (showImageRef.current) drawStillChrome(ctx, W, H, px, now, labelRef.current ?? a.camera_id);
      else if (!hasVideo) drawScene(ctx, W, H, px, a, frame, now, labelRef.current);
      drawOverlay(ctx, W, H, px, a, i, now, !lv);
      if (lv && hasVideo) drawLiveChrome(ctx, W, H, px, now, `${labelRef.current ?? a.camera_id}${lv.caption ? ` · ${lv.caption}` : ""}`);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  // Seek requests (alert click → jump to t_ms).
  const seekNonce = seek?.nonce;
  useEffect(() => {
    if (!seek || liveRef.current) return;
    const v = videoRef.current;
    if (videoUrlRef.current && v) {
      const apply = () => {
        v.currentTime = Math.min(seek.ms / 1000, Math.max(0, (v.duration || Infinity) - 0.05));
        void v.play().catch(() => undefined);
      };
      if (v.readyState >= 1) apply();
      else v.addEventListener("loadedmetadata", apply, { once: true });
    } else {
      clockStart.current = performance.now() - seek.ms;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seekNonce]);

  return (
    <div
      ref={wrapRef}
      className="relative mx-auto overflow-hidden rounded-2xl bg-[#0b0a10] ring-1 ring-black/10"
      // Portrait stills (ceiling cameras) would otherwise grow taller than the screen.
      style={{ aspectRatio: aspect, width: `min(100%, calc(68vh * ${aspect.toFixed(4)}))` }}
    >
      {videoUrl && (
        <video
          ref={videoRef}
          src={videoUrl}
          className="absolute inset-0 h-full w-full object-fill"
          autoPlay
          muted
          loop
          playsInline
          controls={!live}
          onLoadedMetadata={(e) => {
            const v = e.currentTarget;
            if (v.videoWidth && v.videoHeight) setAspect(v.videoWidth / v.videoHeight);
            setVideoError(false);
          }}
          onError={() => setVideoError(true)}
        />
      )}
      {imageUrl && !imageFailed && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={imageUrl}
          alt={`CCTV still from ${label ?? "this coach"}`}
          className="absolute inset-0 h-full w-full object-fill"
          onLoad={(e) => {
            const im = e.currentTarget;
            if (im.naturalWidth && im.naturalHeight) setAspect(im.naturalWidth / im.naturalHeight);
          }}
          onError={() => setImageFailed(true)}
        />
      )}
      <canvas ref={canvasRef} className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden />
      {videoError && !live && (
        <div className="absolute inset-0 flex items-center justify-center bg-black/70 p-6 text-center text-sm text-zinc-200">
          This browser can’t play the selected clip. Try an MP4 (H.264) or WebM file.
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* drawing helpers                                                     */
/* ------------------------------------------------------------------ */

function rrect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  if (typeof ctx.roundRect === "function") ctx.roundRect(x, y, w, h, r);
  else ctx.rect(x, y, w, h);
}

function tag(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  px: number,
  W: number,
  H: number,
  bg: string,
  fg = "#fff",
  size = 11,
) {
  ctx.font = `600 ${size * px}px ui-sans-serif, system-ui, sans-serif`;
  const padX = 4 * px;
  const h = (size + 5) * px;
  const w = ctx.measureText(text).width + padX * 2;
  const tx = Math.max(0, Math.min(W - w, x));
  const ty = Math.max(0, Math.min(H - h, y));
  ctx.fillStyle = bg;
  rrect(ctx, tx, ty, w, h, 3 * px);
  ctx.fill();
  ctx.fillStyle = fg;
  ctx.textBaseline = "middle";
  ctx.fillText(text, tx + padX, ty + h / 2 + 0.5 * px);
}

function drawEmpty(ctx: CanvasRenderingContext2D, W: number, H: number, px: number) {
  ctx.fillStyle = "#0b0a10";
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = "#6f6a78";
  ctx.font = `${13 * px}px ui-sans-serif, system-ui, sans-serif`;
  ctx.textAlign = "center";
  ctx.fillText("Waiting for analysis…", W / 2, H / 2);
  ctx.textAlign = "start";
}

/** CCTV chrome over a real still: REC tag + faint scanlines. */
function drawStillChrome(ctx: CanvasRenderingContext2D, W: number, H: number, px: number, now: number, label: string) {
  const blink = Math.floor(now / 600) % 2 === 0;
  tag(ctx, `${blink ? "●" : "○"} REC  ${label} · CCTV still`, 8 * px, 8 * px, px, W, H, "rgba(0,0,0,0.6)", "#fca5a5", 11);
  ctx.fillStyle = "rgba(255,255,255,0.03)";
  for (let y = 0; y < H; y += 3 * px) ctx.fillRect(0, y, W, px);
}

/** Live CCTV chrome: pulsing LIVE tag (no scanlines, the video is real). */
function drawLiveChrome(ctx: CanvasRenderingContext2D, W: number, H: number, px: number, now: number, label: string) {
  const blink = Math.floor(now / 600) % 2 === 0;
  tag(ctx, `${blink ? "●" : "○"} LIVE  ${label}`, 8 * px, 8 * px, px, W, H, "rgba(0,0,0,0.6)", "#fca5a5", 11);
}

/** Simulated coach interior, used when there is no clip or still to show. */
function drawScene(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  px: number,
  a: AnalysisResult,
  frame: Frame,
  now: number,
  label?: string,
) {
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, "#232128");
  g.addColorStop(1, "#0b0a10");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);

  // ceiling lights
  ctx.fillStyle = "rgba(226,232,240,0.16)";
  ctx.fillRect(W * 0.03, H * 0.03, W * 0.94, H * 0.025);

  // windows with passing scenery
  const doors = a.doors;
  const winY = H * 0.13;
  const winH = H * 0.26;
  for (let x = 0.02; x < 0.97; x += 0.085) {
    const overlapsDoor = doors.some((d) => x + 0.07 > d.bbox[0] - 0.005 && x < d.bbox[0] + d.bbox[2] + 0.005);
    if (overlapsDoor) continue;
    const wg = ctx.createLinearGradient(0, winY, 0, winY + winH);
    wg.addColorStop(0, "#2b2340");
    wg.addColorStop(1, "#1b1626");
    ctx.fillStyle = wg;
    rrect(ctx, x * W, winY, 0.07 * W, winH, 6 * px);
    ctx.fill();
    // streaks
    ctx.save();
    ctx.clip();
    ctx.fillStyle = "rgba(255,255,255,0.08)";
    for (let k = 0; k < 3; k++) {
      const sx = ((now / 6 + k * 97 + x * 1000) % (0.12 * W)) - 0.02 * W + x * W;
      ctx.fillRect(sx, winY, 0.008 * W, winH);
    }
    ctx.restore();
  }

  // floor
  ctx.fillStyle = "#1f2937";
  ctx.fillRect(0, H * 0.88, W, H * 0.12);

  // doors
  for (const d of doors) {
    const [x, y, w, h] = d.bbox;
    ctx.fillStyle = "#3a3741";
    ctx.strokeStyle = "#6f6a78";
    ctx.lineWidth = 1.5 * px;
    rrect(ctx, x * W, y * H, w * W, h * H, 3 * px);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo((x + w / 2) * W, y * H);
    ctx.lineTo((x + w / 2) * W, (y + h) * H);
    ctx.stroke();
    ctx.fillStyle = "#1b1626";
    ctx.fillRect((x + w * 0.15) * W, (y + h * 0.1) * H, w * 0.25 * W, h * 0.3 * H);
    ctx.fillRect((x + w * 0.6) * W, (y + h * 0.1) * H, w * 0.25 * W, h * 0.3 * H);
  }

  // benches
  for (const z of a.seat_zones) {
    const [x, y, w, h] = z.bbox;
    ctx.fillStyle = "#231a35";
    ctx.fillRect(x * W, y * H, w * W, h * 0.55 * H);
    ctx.fillStyle = "#2f2347";
    ctx.fillRect(x * W, (y + h * 0.55) * H, w * W, h * 0.28 * H);
  }

  // silhouettes under each detection box
  for (const d of frame.detections) {
    const [x, y, w, h] = d.bbox;
    const hue = (d.id * 47) % 360;
    const cx = (x + w / 2) * W;
    const r = Math.min(w * W * 0.3, h * H * 0.11);
    ctx.fillStyle = `hsl(${hue} 25% 62%)`;
    ctx.beginPath();
    ctx.arc(cx, (y + h * 0.1) * H, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = `hsl(${hue} 35% 38%)`;
    rrect(ctx, (x + w * 0.12) * W, (y + h * 0.2) * H, w * 0.76 * W, h * (d.posture === "seated" ? 0.5 : 0.78) * H, 6 * px);
    ctx.fill();
  }

  // CCTV chrome
  const blink = Math.floor(now / 600) % 2 === 0;
  tag(ctx, `${blink ? "●" : "○"} REC  ${label ?? a.camera_id} · simulated feed`, 8 * px, 8 * px, px, W, H, "rgba(0,0,0,0.6)", "#fca5a5", 11);
  ctx.fillStyle = "rgba(255,255,255,0.025)";
  for (let y = 0; y < H; y += 3 * px) ctx.fillRect(0, y, W, px);
}

function drawOverlay(ctx: CanvasRenderingContext2D, W: number, H: number, px: number, a: AnalysisResult, i: number, now: number, layout = true) {
  const frame = a.frames[i];
  const zs = new Map(zoneStatusAt(a.frames, i).map((z) => [z.zone_id, z]));

  // Seat zones — translucent fill by status.
  for (const z of layout ? a.seat_zones : []) {
    const s = zs.get(z.zone_id);
    const status = s?.status ?? "partial";
    const [x, y, w, h] = z.bbox;
    ctx.fillStyle = ZONE_FILL[status];
    ctx.strokeStyle = ZONE_STROKE[status];
    ctx.lineWidth = 1.5 * px;
    ctx.fillRect(x * W, y * H, w * W, h * H);
    ctx.strokeRect(x * W, y * H, w * W, h * H);
    const short = z.zone_id.split("-").pop() ?? z.zone_id;
    tag(ctx, `${short} · ${s ? `${s.free} free` : "—"}`, x * W + 3 * px, (y + h) * H - 19 * px, px, W, H, ZONE_STROKE[status], status === "partial" ? "#111" : "#fff", 10);
  }

  // Person detections — thin white box with dark outline + label.
  for (const d of frame.detections) {
    const [x, y, w, h] = d.bbox;
    ctx.lineWidth = 3 * px;
    ctx.strokeStyle = "rgba(0,0,0,0.85)";
    ctx.strokeRect(x * W, y * H, w * W, h * H);
    ctx.lineWidth = 1.25 * px;
    ctx.strokeStyle = "#fff";
    ctx.strokeRect(x * W, y * H, w * W, h * H);
    const txt = `${d.class} ${d.confidence.toFixed(2)}${d.posture ? ` · ${d.posture}` : ""}`;
    tag(ctx, txt, x * W, y * H - 15 * px, px, W, H, "rgba(0,0,0,0.7)", "#fff", 9);
  }

  // Door tags.
  for (const d of layout ? a.doors : []) {
    const [x, y, w] = d.bbox;
    tag(ctx, `D${d.index}`, (x + w / 2) * W - 10 * px, y * H - 18 * px, px, W, H, "#7e5fb5", "#fff", 11);
  }

  // Anomalies — pulsing red box.
  const pulse = 0.5 + 0.5 * Math.sin(now / 220);
  for (const an of frame.anomalies) {
    const [x, y, w, h] = an.bbox;
    ctx.fillStyle = `rgba(239,68,68,${0.08 + 0.14 * pulse})`;
    ctx.fillRect(x * W, y * H, w * W, h * H);
    ctx.lineWidth = (2 + 2 * pulse) * px;
    ctx.strokeStyle = `rgba(239,68,68,${0.55 + 0.45 * pulse})`;
    ctx.strokeRect(x * W, y * H, w * W, h * H);
    tag(ctx, `⚠ ${an.message}`, x * W, (y + h) * H + 3 * px, px, W, H, "#dc2626", "#fff", 11);
  }
}
