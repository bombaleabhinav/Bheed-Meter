"""BheedMeter inference API: the YOLO11-Pose + Gemini cascade behind the web app's contract.

Endpoints (see README → "Connecting the real inference server"):
  GET  /health   → model / Gemini status
  POST /analyze  → AnalysisResult for one camera. Without `video_url` it analyses the coach's
                   sample CCTV still (backend/images/img{coach}.jpeg); results are cached.
  GET  /live     → live cascade over the looping coach videos (demo_videos/): latest per-coach
                   AnalysisResult timeline + cascade record, refreshed every LIVE_INTERVAL_S.
  POST /upload   → multipart `file` (image or video) + camera_id, train_id, coach_no,
                   optional seat_zones / doors (JSON strings) → AnalysisResult.

Privacy: uploads are processed in memory (videos via a temp file that is deleted right after
decoding) and never stored. Only JSON goes back. Faces are blurred before any crop goes to Gemini.

Run locally:  uvicorn server:app --port 8000   (from this folder)
"""

from __future__ import annotations

import json
import os
import tempfile
import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Literal

os.environ.setdefault("YOLO_CONFIG_DIR", str(Path(tempfile.gettempdir()) / "Ultralytics"))

import cv2
import numpy as np
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from cascade_pipeline import (
    ImageResult,
    fallback_posture_heuristic,
    load_dotenv,
    make_gemini_client,
    process_image,
)

HERE = Path(__file__).resolve().parent
load_dotenv(HERE / ".env")

# ---------------------------------------------------------------------------
# Config (env)
# ---------------------------------------------------------------------------
YOLO_WEIGHTS = os.environ.get("YOLO_WEIGHTS", str(HERE / "yolo11n-pose.pt"))
IMGSZ = int(os.environ.get("IMGSZ", "1280"))
VIDEO_IMGSZ = int(os.environ.get("VIDEO_IMGSZ", "640"))
VIDEO_FPS = float(os.environ.get("VIDEO_FPS", "1"))
VIDEO_MAX_FRAMES = int(os.environ.get("VIDEO_MAX_FRAMES", "20"))
MAX_UPLOAD_MB = int(os.environ.get("MAX_UPLOAD_MB", "200"))
SEAT_CAPACITY = int(os.environ.get("SEAT_CAPACITY", "24"))  # seats one camera view covers (half a 48-seat coach)
STANDING_CAPACITY = int(os.environ.get("STANDING_CAPACITY", "60"))
# load_pct = people / comfort capacity. Same ratio as the web app (72 people for 48 seats).
COMFORT_RATIO = float(os.environ.get("COMFORT_RATIO", "1.5"))
GEMINI_MODEL = os.environ.get("CASCADE_GEMINI_MODEL", "gemini-3-flash-preview")
SAMPLE_CACHE_TTL_S = int(os.environ.get("SAMPLE_CACHE_TTL_S", "900"))
SAMPLE_MEDIA_BASE = os.environ.get("SAMPLE_MEDIA_BASE", "/coaches").rstrip("/")
SAMPLES = {1: HERE / "images" / "img1.jpeg", 2: HERE / "images" / "img2.jpeg", 3: HERE / "images" / "img3.jpeg"}
CORS_ORIGINS = [o.strip() for o in os.environ.get("CORS_ORIGINS", "").split(",") if o.strip()]

PIPELINE_LABEL = "yolo11n-pose + gemini cascade"

# ---------------------------------------------------------------------------
# Wire schemas (mirror lib/schemas.ts)
# ---------------------------------------------------------------------------
BBox = list[float]


class SeatZoneIn(BaseModel):
    zone_id: str
    bbox: BBox
    capacity: int = Field(ge=0)
    nearest_door_id: str


class DoorIn(BaseModel):
    door_id: str
    index: int = Field(ge=1)
    side: Literal["left", "right"]
    bbox: BBox


class AnalyzeIn(BaseModel):
    camera_id: str
    train_id: str
    coach_no: int = Field(ge=1)
    video_url: str | None = None
    seat_zones: list[SeatZoneIn] | None = None
    doors: list[DoorIn] | None = None
    duration_ms: int | None = None
    width: int | None = None
    height: int | None = None


def default_layout(coach_no: int) -> tuple[list[dict], list[dict]]:
    """Layout for a ceiling camera looking down the aisle (like the sample stills).

    Benches run along both walls; doors 1–2 are the near pair, 3–4 the far pair.
    """
    p = f"C{coach_no}"
    half = max(1, SEAT_CAPACITY // 2)
    zones = [
        {"zone_id": f"{p}-Z1", "bbox": [0.0, 0.45, 0.40, 0.55], "capacity": half, "nearest_door_id": f"{p}-D1"},
        {"zone_id": f"{p}-Z2", "bbox": [0.60, 0.45, 0.40, 0.55], "capacity": SEAT_CAPACITY - half, "nearest_door_id": f"{p}-D2"},
    ]
    doors = [
        {"door_id": f"{p}-D1", "index": 1, "side": "left", "bbox": [0.0, 0.30, 0.07, 0.50]},
        {"door_id": f"{p}-D2", "index": 2, "side": "right", "bbox": [0.93, 0.30, 0.07, 0.50]},
        {"door_id": f"{p}-D3", "index": 3, "side": "left", "bbox": [0.30, 0.38, 0.04, 0.20]},
        {"door_id": f"{p}-D4", "index": 4, "side": "right", "bbox": [0.66, 0.38, 0.04, 0.20]},
    ]
    return zones, doors


OCCLUDED = 0.35  # share of a seat zone covered by standing people above which it is treated as hidden


def occlusion(zone_bbox: list[float], boxes: list[list[float]], grid: int = 40) -> float:
    """Fraction of the zone covered by the union of `boxes` (all normalized xywh)."""
    zx, zy, zw, zh = zone_bbox
    if zw <= 0 or zh <= 0 or not boxes:
        return 0.0
    xs = zx + (np.arange(grid) + 0.5) * zw / grid
    ys = zy + (np.arange(grid) + 0.5) * zh / grid
    gx, gy = np.meshgrid(xs, ys)
    covered = np.zeros_like(gx, dtype=bool)
    for x, y, w, h in boxes:
        covered |= (gx >= x) & (gx <= x + w) & (gy >= y) & (gy <= y + h)
    return float(covered.mean())


def level_for(load_pct: float) -> str:
    if load_pct < 40:
        return "low"
    if load_pct < 70:
        return "medium"
    if load_pct < 90:
        return "high"
    return "crush"


def r3(v: float) -> float:
    return round(float(v), 3)


def clamp01(v: float) -> float:
    return max(0.0, min(1.0, float(v)))


# ---------------------------------------------------------------------------
# Cascade result → AnalysisResult frame
# ---------------------------------------------------------------------------
def frame_from_result(
    res: ImageResult, t_ms: int, zones: list[dict], doors: list[dict], content: tuple[float, float, float, float] | None = None
) -> dict[str, Any]:
    """`content` = normalized xywh of the picture inside the frame (letterboxed video); positions are relative to it."""
    W, H = res.width, res.height
    cx0, cy0, cw, ch = content or (0.0, 0.0, 1.0, 1.0)

    # Per-detection posture that agrees with the cascade's counts: inside each Gemini crop cluster
    # the most "seated-looking" boxes (wide, low) become seated, then standing; extras are dropped
    # as false positives (Gemini said there were fewer people than boxes).
    posture: dict[int, str | None] = {}
    member_of: dict[int, int] = {}
    for cl in res.clusters:
        for did in cl.member_det_ids:
            member_of[did] = cl.crop_id
    by_id = {d.det_id: d for d in res.detections}
    for cl in res.clusters:
        sit, stand = res.cluster_counts.get(cl.crop_id, (cl.fallback_sitting, cl.fallback_standing))
        members = [by_id[i] for i in cl.member_det_ids if i in by_id]

        def seatedness(d):  # higher = more likely seated
            bw = max(1, d.box[2] - d.box[0])
            bh = max(1, d.box[3] - d.box[1])
            bonus = 1.0 if d.posture == "SITTING" else (-1.0 if d.posture == "STANDING" else 0.0)
            return bonus + bw / bh

        members.sort(key=seatedness, reverse=True)
        for k, d in enumerate(members):
            posture[d.det_id] = "seated" if k < sit else ("standing" if k < sit + stand else None)
    for d in res.detections:
        if d.det_id in member_of:
            continue
        if d.posture == "SITTING":
            posture[d.det_id] = "seated"
        elif d.posture == "STANDING":
            posture[d.det_id] = "standing"
        else:
            posture[d.det_id] = "seated" if fallback_posture_heuristic(d.box, W) == "SITTING" else "standing"

    dets: list[dict] = []
    for d in res.detections:
        p = posture.get(d.det_id)
        if p is None and d.det_id in member_of:
            continue  # rejected by Gemini
        x1, y1, x2, y2 = d.box
        dets.append(
            {
                "id": d.det_id,
                "class": "person",
                "confidence": r3(min(1.0, d.det_conf)),
                "bbox": [r3(x1 / W), r3(y1 / H), r3((x2 - x1) / W), r3((y2 - y1) / H)],
                "posture": p,
                "zone_id": None,
            }
        )

    # Seat zones: a seated person belongs to the zone containing the bottom-centre of their box.
    occupied = {z["zone_id"]: 0 for z in zones}
    for det in dets:
        if det["posture"] != "seated":
            continue
        x, y, w, h = det["bbox"]
        px, py = x + w / 2, y + h * 0.9
        for z in zones:
            zx, zy, zw, zh = z["bbox"]
            if zx <= px <= zx + zw and zy <= py <= zy + zh:
                det["zone_id"] = z["zone_id"]
                occupied[z["zone_id"]] += 1
                break

    # Scale zone occupancy so the zone totals match the cascade's seated count (Gemini may count
    # people it could not box individually).
    seated_total = res.record["seats_occupied"]
    boxed_seated = sum(occupied.values())
    zone_status = []
    for z in zones:
        occ = occupied[z["zone_id"]]
        if boxed_seated and seated_total != boxed_seated:
            occ = round(occ * seated_total / boxed_seated)
        occ = min(z["capacity"], occ)
        free = max(0, z["capacity"] - occ)
        status = "full" if free <= 0 else ("free" if free >= z["capacity"] / 2 else "partial")
        zone_status.append({"zone_id": z["zone_id"], "occupied": occ, "free": free, "status": status})

    # A bench hidden behind a standing crowd can't be seen to be free: assume it is as occupied as
    # the benches the camera can see (or full if none are visible).
    standing_boxes = [d["bbox"] for d in dets if d["posture"] == "standing"]
    visible = [zs for zs, z in zip(zone_status, zones) if occlusion(z["bbox"], standing_boxes) < OCCLUDED]
    ratio = (sum(v["occupied"] for v in visible) / max(1, sum(z["capacity"] for z, zs in zip(zones, zone_status) if zs in visible))) if visible else 1.0
    for zs, z in zip(zone_status, zones):
        if zs in visible:
            continue
        occ = max(zs["occupied"], round(z["capacity"] * ratio))
        free = max(0, z["capacity"] - occ)
        zs.update(occupied=occ, free=free, status="full" if free <= 0 else ("free" if free >= z["capacity"] / 2 else "partial"), occluded=True)

    free_by_zone = {zs["zone_id"]: zs["free"] for zs in zone_status}
    standing = [d for d in dets if d["posture"] == "standing"]
    door_status = []
    for door in doors:
        dx, dy, dw, dh = door["bbox"]
        cx, cy = dx + dw / 2, dy + dh / 2
        near = 0
        for d in standing:
            x, y, w, h = d["bbox"]
            if ((x + w / 2 - cx) ** 2 + ((y + h / 2 - cy) * 0.6) ** 2) ** 0.5 < 0.25:
                near += 1
        door_status.append(
            {
                "door_id": door["door_id"],
                "standing_near": near,
                "free_seats_near": sum(free_by_zone.get(z["zone_id"], 0) for z in zones if z["nearest_door_id"] == door["door_id"]),
            }
        )

    # Top-down coach map: x = along the coach (depth from the camera), y = across.
    positions = []
    for d in dets:
        x, y, w, h = d["bbox"]
        foot = (y + h - cy0) / max(ch, 1e-6)
        along = clamp01(0.06 + (1.0 - foot) / 0.55 * 0.86)
        cx = (x + w / 2 - cx0) / max(cw, 1e-6)
        across = (0.1 if cx < 0.5 else 0.9) if d["posture"] == "seated" else min(0.75, max(0.25, cx))
        positions.append({"id": d["id"], "x": r3(along), "y": r3(across)})

    seats_total = sum(z["capacity"] for z in zones) or SEAT_CAPACITY
    people = res.record["total_people"]
    seated = min(seats_total, seated_total)
    seats_free = min(max(0, seats_total - seated), sum(free_by_zone.values()))
    load_pct = min(100, round(people / max(1.0, seats_total * COMFORT_RATIO) * 100))
    for zs in zone_status:
        zs.pop("occluded", None)
    return {
        "t_ms": t_ms,
        "detections": dets,
        "zone_status": zone_status,
        "door_status": door_status,
        "positions": positions,
        "occupancy": {
            "people": people,
            "seated": seated,
            "standing": res.record["standing_people"],
            "seats_total": seats_total,
            "seats_free": seats_free,
            "load_pct": load_pct,
            "level": level_for(load_pct),
        },
        "anomalies": [],
    }


# ---------------------------------------------------------------------------
# Engine (model loaded once; inference serialised — CPU-bound)
# ---------------------------------------------------------------------------
class Engine:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._model = None
        self.device = "cpu"
        api_key = os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY")
        self.gemini = make_gemini_client(api_key)
        self.gemini_model = GEMINI_MODEL
        self.vertex = os.environ.get("GOOGLE_GENAI_USE_VERTEXAI", "").lower() in ("1", "true", "yes")
        self._cache: dict[str, tuple[float, dict]] = {}

    @property
    def model(self):
        if self._model is None:
            import torch
            from ultralytics import YOLO

            self.device = "cuda:0" if torch.cuda.is_available() else "cpu"
            self._model = YOLO(YOLO_WEIGHTS)
        return self._model

    def run(self, image: np.ndarray, coach_no: int, *, imgsz: int, use_gemini: bool) -> ImageResult:
        with self._lock:
            res, _ = process_image(
                image,
                self.model,
                coach_id=f"Coach {coach_no}",
                gemini_client=self.gemini if use_gemini else None,
                gemini_model=self.gemini_model,
                device=self.device,
                imgsz=imgsz,
                seat_capacity=SEAT_CAPACITY,
                standing_capacity=STANDING_CAPACITY,
            )
        if res.gemini_model and res.gemini_model != self.gemini_model:
            print(f"[engine] switched Gemini model to {res.gemini_model}")
            self.gemini_model = res.gemini_model
        return res

    # -- AnalysisResult builders -------------------------------------------
    def analyze_image(self, image: np.ndarray, req: AnalyzeIn, media: dict | None) -> dict:
        zones, doors = layout_for(req)
        t0 = time.perf_counter()
        res = self.run(image, req.coach_no, imgsz=IMGSZ, use_gemini=True)
        frame = frame_from_result(res, 0, zones, doors)
        return self._wrap(req, zones, doors, [frame], res.width, res.height, 0, 1, [res], time.perf_counter() - t0, media)

    def analyze_video(self, path: str, req: AnalyzeIn) -> dict:
        cap = cv2.VideoCapture(path)
        if not cap.isOpened():
            raise HTTPException(415, "Could not decode the video (try MP4/H.264 or WebM).")
        try:
            fps = cap.get(cv2.CAP_PROP_FPS) or 25.0
            n = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
            duration_ms = int(n / fps * 1000) if n > 0 else (req.duration_ms or 0)
            step_ms = 1000.0 / VIDEO_FPS
            times = [int(k * step_ms) for k in range(max(1, int(duration_ms // step_ms) + 1))]
            if len(times) > VIDEO_MAX_FRAMES:  # spread the budget evenly over the clip
                times = [int(i * duration_ms / VIDEO_MAX_FRAMES) for i in range(VIDEO_MAX_FRAMES)]
            images: list[tuple[int, np.ndarray]] = []
            for t in times:
                cap.set(cv2.CAP_PROP_POS_MSEC, t)
                ok, img = cap.read()
                if ok and img is not None:
                    images.append((t, img))
        finally:
            cap.release()
        if not images:
            raise HTTPException(415, "No frames could be read from the video.")

        zones, doors = layout_for(req)
        key_idx = len(images) // 2  # one Gemini call per clip, on the middle frame
        t0 = time.perf_counter()
        frames, results = [], []
        for i, (t, img) in enumerate(images):
            res = self.run(img, req.coach_no, imgsz=VIDEO_IMGSZ, use_gemini=(i == key_idx))
            results.append(res)
            frames.append(frame_from_result(res, t, zones, doors))
        h, w = images[0][1].shape[:2]
        return self._wrap(req, zones, doors, frames, w, h, duration_ms, VIDEO_FPS, results, time.perf_counter() - t0, None)

    def analyze_sample(self, req: AnalyzeIn) -> dict:
        n = ((req.coach_no - 1) % len(SAMPLES)) + 1
        key = json.dumps([n, req.seat_zones and [z.model_dump() for z in req.seat_zones], req.doors and [d.model_dump() for d in req.doors]], sort_keys=True)
        hit = self._cache.get(key)
        if hit and time.time() - hit[0] < SAMPLE_CACHE_TTL_S:
            base = hit[1]
        else:
            image = cv2.imread(str(SAMPLES[n]))
            if image is None:
                raise HTTPException(500, f"Sample image for coach {n} is missing.")
            base = self.analyze_image(image, req, {"kind": "image", "url": f"{SAMPLE_MEDIA_BASE}/coach-{n}.jpg"})
            self._cache[key] = (time.time(), base)
        return {**base, "camera_id": req.camera_id, "train_id": req.train_id, "coach_no": req.coach_no}

    def _wrap(self, req, zones, doors, frames, w, h, duration_ms, fps, results: list[ImageResult], secs, media) -> dict:
        gem = next((r for r in results if r.record["cascade_stats"]["gemini_used"]), None)
        rec = (gem or results[len(results) // 2]).record
        out = {
            "schema_version": "1.0",
            "camera_id": req.camera_id,
            "train_id": req.train_id,
            "coach_no": req.coach_no,
            "video": {"duration_ms": duration_ms, "width": int(w), "height": int(h), "fps_analyzed": fps},
            "processing": {"model": PIPELINE_LABEL, "device": self.device, "avg_latency_ms": round(secs * 1000 / max(1, len(frames)), 1)},
            "seat_zones": zones,
            "doors": doors,
            "frames": frames,
            "summary": {
                "pipeline": "confidence-gated-yolo11-pose-gemini-cascade",
                "gemini_used": gem is not None,
                "gemini_model": gem.gemini_model if gem else None,
                "recommendation_en": rec["recommendation_en"],
                "recommendation_mr": rec["recommendation_mr"],
                "edge_resolved_people": rec["cascade_stats"]["edge_resolved_people"],
                "escalated_crops": rec["cascade_stats"]["escalated_crops_count"],
            },
        }
        if media:
            out["media"] = media
        return out


def layout_for(req: AnalyzeIn) -> tuple[list[dict], list[dict]]:
    dz, dd = default_layout(req.coach_no)
    zones = [z.model_dump() for z in req.seat_zones] if req.seat_zones else dz
    doors = [d.model_dump() for d in req.doors] if req.doors else dd
    return zones, doors


engine = Engine()


# ---------------------------------------------------------------------------
# Live looping-video cascade (backend/live_video_cascade.py, run inside this server)
# ---------------------------------------------------------------------------
# Each coach has a looping demo CCTV video. On wall-clock-aligned ticks every LIVE_INTERVAL_S the
# frame at `now mod duration` is analysed (YOLO11-Pose + Gemini on uncertain crops; repeated scenes
# come from a thumbnail cache), so the browser can play the same video in step using only the
# clock. Ticks sit mid-slot (1.25 s, 3.75 s, ...) so they never land on a scene cut. The loop starts
# on the first GET /live and pauses after LIVE_IDLE_S without polls.
LIVE_ENABLED = os.environ.get("LIVE_ENABLED", "true").lower() not in ("0", "false", "no")
LIVE_VIDEOS = [
    HERE / p.strip()
    for p in os.environ.get(
        "LIVE_VIDEOS",
        "demo_videos/video1_img1_img2.mp4,demo_videos/video2_img2_img3.mp4,demo_videos/video3_img3_img1.mp4",
    ).split(",")
    if p.strip()
]
LIVE_INTERVAL_MS = int(float(os.environ.get("LIVE_INTERVAL_S", "2.5")) * 1000)
LIVE_IDLE_S = float(os.environ.get("LIVE_IDLE_S", "60"))
LIVE_MEDIA_BASE = os.environ.get("LIVE_MEDIA_BASE", "/live").rstrip("/")
LIVE_GEMINI_RETRY_S = 60.0  # an edge-only result (Gemini failed) is re-tried after this long
LIVE_PIPELINE = "live-looping-video-yolo11-pose-gemini-cascade"
IST = timezone(timedelta(hours=5, minutes=30))


def ist_iso(ms: float) -> str:
    return datetime.fromtimestamp(ms / 1000, IST).isoformat(timespec="seconds")


def content_rect(img: np.ndarray, thresh: float = 12.0) -> tuple[float, float, float, float]:
    """Normalized xywh of the picture inside black letterbox bars."""
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    H, W = gray.shape
    rows = np.where(gray.mean(axis=1) > thresh)[0]
    cols = np.where(gray.mean(axis=0) > thresh)[0]
    if len(rows) < H * 0.2 or len(cols) < W * 0.2:
        return (0.0, 0.0, 1.0, 1.0)
    return (cols[0] / W, rows[0] / H, (cols[-1] + 1 - cols[0]) / W, (rows[-1] + 1 - rows[0]) / H)


def fit_layout(zones: list[dict], doors: list[dict], rect: tuple[float, float, float, float]) -> tuple[list[dict], list[dict]]:
    x0, y0, w, h = rect
    fit = lambda b: [r3(x0 + b[0] * w), r3(y0 + b[1] * h), r3(b[2] * w), r3(b[3] * h)]  # noqa: E731
    return [{**z, "bbox": fit(z["bbox"])} for z in zones], [{**d, "bbox": fit(d["bbox"])} for d in doors]


class LiveCoach:
    def __init__(self, coach_no: int, path: Path) -> None:
        from live_video_cascade import LoopingVideoReader

        self.coach_no = coach_no
        self.reader = LoopingVideoReader(f"Coach {coach_no}", path)
        self.duration_ms = int(round(self.reader.duration_sec * 1000))
        self.width = int(self.reader.cap.get(cv2.CAP_PROP_FRAME_WIDTH))
        self.height = int(self.reader.cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
        # (thumb, entry, None): the shape live_video_cascade.find_cached_scene expects
        self.cache: list[tuple[np.ndarray, dict, None]] = []
        self.frames: dict[int, dict] = {}  # t_ms in the loop -> latest frame sampled there
        self.latest: dict | None = None

    def tick(self, slot_ms: int) -> None:
        from live_video_cascade import find_cached_scene, frame_thumb

        t_ms = int(slot_ms % self.duration_ms)
        img, _, _ = self.reader.sample_at(t_ms / 1000)
        thumb = frame_thumb(img)
        now = time.time()
        self.cache = [c for c in self.cache if c[1].get("expires", float("inf")) > now]
        hit = find_cached_scene(self.cache, thumb)
        if hit:
            entry = hit[0]
        else:
            t0 = time.perf_counter()
            res = engine.run(img, self.coach_no, imgsz=IMGSZ, use_gemini=True)
            rect = content_rect(img)
            zones, doors = fit_layout(*default_layout(self.coach_no), rect)
            entry = {
                "frame": frame_from_result(res, 0, zones, doors, content=rect),
                "zones": zones,
                "doors": doors,
                "record": res.record,
                "gemini_model": res.gemini_model,
                "latency_ms": round((time.perf_counter() - t0) * 1000, 1),
            }
            if engine.gemini is not None and not res.record["cascade_stats"]["gemini_used"]:
                entry["expires"] = now + LIVE_GEMINI_RETRY_S
            self.cache.append((thumb, entry, None))
        # Copy-on-write so GET /live (another thread) never iterates a dict being mutated. Positions that
        # are no longer sampled (interval not dividing the duration) age out after a loop.
        horizon = slot_ms - self.duration_ms - 2 * LIVE_INTERVAL_MS
        frames = {k: v for k, v in self.frames.items() if v["_sampled_at"] >= horizon}
        frames[t_ms] = {**entry["frame"], "t_ms": t_ms, "_sampled_at": slot_ms}
        self.frames = frames
        self.latest = {"t_ms": t_ms, "sampled_at_ms": slot_ms, "cache_hit": bool(hit), "entry": entry}

    def to_json(self) -> dict:
        video = {"url": f"{LIVE_MEDIA_BASE}/coach-{self.coach_no}.mp4", "duration_ms": self.duration_ms, "width": self.width, "height": self.height}
        base = {"coach_no": self.coach_no, "coach_id": f"Coach {self.coach_no}", "source_video": self.reader.video_path.name, "video": video}
        if not self.latest:
            return {**base, "latest": None, "record": None, "analysis": None}
        entry = self.latest["entry"]
        rec = entry["record"]
        stats = {**rec["cascade_stats"], "cache_hit": self.latest["cache_hit"]}
        frames = [{k: v for k, v in f.items() if k != "_sampled_at"} for _, f in sorted(self.frames.items())]
        analysis = {
            "schema_version": "1.0",
            "camera_id": f"LIVE-C{self.coach_no}",
            "train_id": "live",
            "coach_no": self.coach_no,
            "video": {"duration_ms": self.duration_ms, "width": self.width, "height": self.height, "fps_analyzed": round(1000 / LIVE_INTERVAL_MS, 3)},
            "processing": {"model": PIPELINE_LABEL, "device": engine.device, "avg_latency_ms": entry["latency_ms"]},
            "seat_zones": entry["zones"],
            "doors": entry["doors"],
            "frames": frames,
            "media": {"kind": "video", "url": video["url"]},
            "summary": {
                "pipeline": LIVE_PIPELINE,
                "gemini_used": stats["gemini_used"],
                "gemini_model": entry["gemini_model"] if stats["gemini_used"] else None,
                "recommendation_en": rec["recommendation_en"],
                "recommendation_mr": rec["recommendation_mr"],
                "edge_resolved_people": stats["edge_resolved_people"],
                "escalated_crops": stats["escalated_crops_count"],
            },
        }
        return {
            **base,
            "latest": {k: v for k, v in self.latest.items() if k != "entry"},
            "record": {**rec, "cascade_stats": stats},
            "analysis": analysis,
        }


class LiveLoop:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._thread: threading.Thread | None = None
        self.coaches: list[LiveCoach] = []
        self.error: str | None = None
        self.cycle = 0
        self.last_slot = -1
        self.updated_ms: float | None = None
        self.last_poll = 0.0

    def _open(self) -> None:
        if self.coaches or self.error:
            return
        try:
            self.coaches = [LiveCoach(i, p) for i, p in enumerate(LIVE_VIDEOS, start=1)]
        except Exception as exc:
            self.error = str(exc)
            print(f"[live] disabled: {exc}")

    def poll(self) -> None:
        """Called on every GET /live: (re)start the loop if it is not running."""
        self.last_poll = time.time()
        with self._lock:
            self._open()
            if self.coaches and (self._thread is None or not self._thread.is_alive()):
                self._thread = threading.Thread(target=self._run, name="live-loop", daemon=True)
                self._thread.start()

    def running(self) -> bool:
        return self._thread is not None and self._thread.is_alive()

    def _run(self) -> None:
        half = LIVE_INTERVAL_MS // 2
        print(f"[live] started: {len(self.coaches)} coach video(s), every {LIVE_INTERVAL_MS} ms")
        while time.time() - self.last_poll < LIVE_IDLE_S:
            now_ms = time.time() * 1000
            k = int((now_ms - half) // LIVE_INTERVAL_MS)
            if k <= self.last_slot:
                time.sleep(max(0.02, ((k + 1) * LIVE_INTERVAL_MS + half - now_ms) / 1000))
                continue
            self.last_slot = k  # if a tick overran, the missed slots are skipped
            slot_ms = k * LIVE_INTERVAL_MS + half
            for c in self.coaches:
                try:
                    c.tick(slot_ms)
                except Exception as exc:  # one bad frame must not stop the loop
                    print(f"[live] coach {c.coach_no} tick failed: {exc}")
            self.cycle += 1
            self.updated_ms = time.time() * 1000
        print("[live] paused (no viewers)")

    def to_json(self) -> dict:
        coaches = [c.to_json() for c in self.coaches]
        ready = [c for c in coaches if c["record"]]
        best = max(ready, key=lambda c: (c["record"]["seats_unoccupied"], c["record"]["available_standing_spots"]), default=None)
        return {
            "pipeline": LIVE_PIPELINE,
            "status": "error" if self.error else ("running" if ready and self.running() else ("warming" if self.running() else "idle")),
            "error": self.error,
            "cycle": self.cycle,
            "sample_interval_ms": LIVE_INTERVAL_MS,
            "server_time_ms": int(time.time() * 1000),
            "updated_at": ist_iso(self.updated_ms) if self.updated_ms else None,
            "pose_model": Path(YOLO_WEIGHTS).name,
            "gemini_model": engine.gemini_model if engine.gemini else None,
            "best_coach_no": best["coach_no"] if best else None,
            "coaches": coaches,
        }


live = LiveLoop()
app = FastAPI(title="BheedMeter inference", version="1.0")
if CORS_ORIGINS:
    app.add_middleware(CORSMiddleware, allow_origins=CORS_ORIGINS, allow_methods=["GET", "POST"], allow_headers=["*"])


@app.on_event("startup")
def warm() -> None:
    """Load the model and pre-analyse the three sample stills so the dashboard opens instantly."""

    def _go() -> None:
        try:
            for n in SAMPLES:
                engine.analyze_sample(AnalyzeIn(camera_id=f"warm-{n}", train_id="warm", coach_no=n))
            print("[warm] sample analyses ready")
        except Exception as exc:  # never block startup
            print(f"[warm] skipped: {exc}")

    threading.Thread(target=_go, daemon=True).start()


@app.get("/health")
def health() -> dict:
    return {
        "ok": True,
        "model": Path(YOLO_WEIGHTS).name,
        "device": engine.device,
        "gemini": engine.gemini_model if engine.gemini else None,
        "gemini_backend": ("vertex" if engine.vertex else "developer") if engine.gemini else None,
        "samples_cached": len(engine._cache),
        "live": ("error" if live.error else ("running" if live.running() else "idle")) if LIVE_ENABLED else "disabled",
    }


@app.get("/live")
def live_state() -> dict:
    """Latest live-cascade state for the looping coach videos (JSON only; updates every tick)."""
    if not LIVE_ENABLED:
        raise HTTPException(404, "live cascade disabled (LIVE_ENABLED=false)")
    live.poll()
    return live.to_json()


@app.post("/analyze")
def analyze(req: AnalyzeIn) -> dict:
    if not req.video_url:
        return engine.analyze_sample(req)
    import urllib.request

    if not req.video_url.startswith(("http://", "https://")):
        raise HTTPException(400, "video_url must be http(s)")
    with tempfile.NamedTemporaryFile(suffix=".bin", delete=False) as tmp:
        path = tmp.name
    try:
        with urllib.request.urlopen(req.video_url, timeout=60) as r, open(path, "wb") as f:  # noqa: S310 (scheme checked)
            read = 0
            while chunk := r.read(1 << 20):
                read += len(chunk)
                if read > MAX_UPLOAD_MB << 20:
                    raise HTTPException(413, f"Video larger than {MAX_UPLOAD_MB} MB")
                f.write(chunk)
        return analyze_file(path, req, None)
    finally:
        Path(path).unlink(missing_ok=True)


def analyze_file(path: str, req: AnalyzeIn, content_type: str | None) -> dict:
    img = cv2.imread(path) if (content_type or "").startswith("image/") or content_type is None else None
    if img is not None:
        return engine.analyze_image(img, req, {"kind": "image", "url": None})
    return engine.analyze_video(path, req)


@app.post("/upload")
def upload(
    file: UploadFile = File(...),
    camera_id: str = Form(...),
    train_id: str = Form(...),
    coach_no: int = Form(...),
    seat_zones: str | None = Form(None),
    doors: str | None = Form(None),
) -> dict:
    try:
        req = AnalyzeIn(
            camera_id=camera_id,
            train_id=train_id,
            coach_no=coach_no,
            seat_zones=json.loads(seat_zones) if seat_zones else None,
            doors=json.loads(doors) if doors else None,
        )
    except Exception as exc:
        raise HTTPException(400, f"invalid form fields: {exc}") from exc

    suffix = Path(file.filename or "upload").suffix or ".bin"
    with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as tmp:
        path = tmp.name
    try:
        size = 0
        with open(path, "wb") as f:
            while chunk := file.file.read(1 << 20):
                size += len(chunk)
                if size > MAX_UPLOAD_MB << 20:
                    raise HTTPException(413, f"File larger than {MAX_UPLOAD_MB} MB")
                f.write(chunk)
        return analyze_file(path, req, file.content_type)
    finally:
        Path(path).unlink(missing_ok=True)  # never stored
