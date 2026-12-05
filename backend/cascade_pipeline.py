"""Confidence-gated Edge CV (YOLO11-Pose) + Batched Gemini API Metro Occupancy Pipeline.

How it works:
1. Runs YOLO11-Pose locally on each metro coach image.
2. High-confidence detections with clear posture keypoints are classified on-edge
   as SITTING or STANDING (zero Gemini tokens, millisecond latency).
3. Low-confidence or posture-ambiguous detections are merged into non-overlapping
   cluster crops, face-blurred locally using head keypoints for privacy, and
   stitched into ONE small labeled collage grid sent to Gemini in a single call.
4. Merges Edge + Gemini counts to calculate:
   - total_people
   - seats_occupied & seats_unoccupied
   - standing_people & available_standing_spots
   - occupancy_pct, status bucket, and commuter recommendation (EN/MR)
   and writes structured JSON ready for the Cloud Run web app.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal

import cv2
import numpy as np
import torch
from google import genai
from google.genai import types
from pydantic import BaseModel, Field

# Ensure Ultralytics settings stay writable even in restricted shells
if "YOLO_CONFIG_DIR" not in os.environ:
    _default_yolo_cfg = Path.home() / "AppData" / "Roaming" / "Ultralytics" / "settings.json"
    try:
        if _default_yolo_cfg.exists():
            _default_yolo_cfg.read_text(encoding="utf-8")
    except OSError:
        os.environ["YOLO_CONFIG_DIR"] = str(Path(os.environ.get("TEMP", ".")) / "Ultralytics")

from ultralytics import YOLO

IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".bmp", ".webp", ".tif", ".tiff"}

# COCO 17-keypoint indices
KP_NOSE = 0
KP_LEFT_EYE = 1
KP_RIGHT_EYE = 2
KP_LEFT_EAR = 3
KP_RIGHT_EAR = 4
KP_LEFT_SHOULDER = 5
KP_RIGHT_SHOULDER = 6
KP_LEFT_WRIST = 9
KP_RIGHT_WRIST = 10
KP_LEFT_HIP = 11
KP_RIGHT_HIP = 12
KP_LEFT_KNEE = 13
KP_RIGHT_KNEE = 14
KP_LEFT_ANKLE = 15
KP_RIGHT_ANKLE = 16


# ---------------------------------------------------------------------------
# Pydantic schemas for Gemini Structured Outputs
# ---------------------------------------------------------------------------
class CropResolution(BaseModel):
    crop_id: int = Field(description="Numeric crop ID matching '#1', '#2', etc. in the grid.")
    is_valid_person: bool = Field(
        description="True if at least one real person is inside the yellow target box."
    )
    sitting_count: int = Field(
        ge=0,
        description="Number of people SITTING on metro benches inside the yellow target box.",
    )
    standing_count: int = Field(
        ge=0,
        description="Number of people STANDING in the aisle/doorway inside the yellow target box.",
    )
    reason: str = Field(description="Short 1-sentence justification.")


class GeminiCoachResponse(BaseModel):
    crop_resolutions: list[CropResolution] = Field(
        default_factory=list,
        description="Resolution for every numbered crop in the grid image (empty if no grid was sent).",
    )
    recommendation_en: str = Field(
        description="Concise 1-sentence commuter boarding recommendation in English."
    )
    recommendation_mr: str = Field(
        description="Concise 1-sentence commuter boarding recommendation in Marathi."
    )


# ---------------------------------------------------------------------------
# Internal detection & crop data structures
# ---------------------------------------------------------------------------
@dataclass
class Detection:
    det_id: int
    box: tuple[int, int, int, int]  # x1, y1, x2, y2
    det_conf: float
    keypoints: np.ndarray  # shape (17, 3) -> x, y, conf
    posture: Literal["SITTING", "STANDING", "UNCERTAIN"]
    posture_conf: float
    posture_reason: str
    escalated: bool = False
    crop_id: int | None = None


@dataclass
class CropCluster:
    crop_id: int
    merged_box: tuple[int, int, int, int]  # tight union of uncertain boxes
    padded_box: tuple[int, int, int, int]  # context-padded crop region
    member_det_ids: list[int] = field(default_factory=list)
    avg_conf: float = 0.0
    zone_hint: str = "center"
    fallback_sitting: int = 0
    fallback_standing: int = 0


# ---------------------------------------------------------------------------
# Geometry & posture helpers
# ---------------------------------------------------------------------------
def angle_deg(a: np.ndarray, b: np.ndarray, c: np.ndarray) -> float:
    """Compute angle ABC in degrees."""
    ba = a - b
    bc = c - b
    denom = float(np.linalg.norm(ba) * np.linalg.norm(bc))
    if denom < 1e-6:
        return 180.0
    cos_val = float(np.clip(np.dot(ba, bc) / denom, -1.0, 1.0))
    return math.degrees(math.acos(cos_val))


def box_iou(a: tuple[int, int, int, int], b: tuple[int, int, int, int]) -> float:
    """Compute IoU between two xyxy boxes."""
    x1 = max(a[0], b[0])
    y1 = max(a[1], b[1])
    x2 = min(a[2], b[2])
    y2 = min(a[3], b[3])
    inter = max(0, x2 - x1) * max(0, y2 - y1)
    if inter == 0:
        return 0.0
    area_a = max(1, (a[2] - a[0]) * (a[3] - a[1]))
    area_b = max(1, (b[2] - b[0]) * (b[3] - b[1]))
    return inter / float(area_a + area_b - inter)


def zone_from_box(box: tuple[int, int, int, int], img_w: int) -> str:
    cx_norm = ((box[0] + box[2]) / 2.0) / max(img_w, 1)
    if cx_norm < 0.35:
        return "left"
    if cx_norm > 0.65:
        return "right"
    return "center"


def classify_posture_from_pose(
    box: tuple[int, int, int, int],
    kps: np.ndarray,
    img_w: int,
    kp_conf_thresh: float = 0.35,
) -> tuple[Literal["SITTING", "STANDING", "UNCERTAIN"], float, str]:
    """Classify SITTING vs STANDING from YOLO11-Pose keypoints.

    Returns (label, posture_confidence, reason).
    Returns UNCERTAIN whenever leg keypoints are missing/ambiguous so the
    confidence gate can escalate only those hard cases to Gemini.
    """
    x1, y1, x2, y2 = box
    bw = max(1, x2 - x1)
    bh = max(1, y2 - y1)
    aspect = bh / float(bw)

    def kp_ok(idx: int) -> bool:
        return float(kps[idx, 2]) >= kp_conf_thresh and (kps[idx, 0] > 0 or kps[idx, 1] > 0)

    def mid_point(i: int, j: int) -> tuple[np.ndarray | None, float]:
        ok_i, ok_j = kp_ok(i), kp_ok(j)
        if ok_i and ok_j:
            return (kps[i, :2] + kps[j, :2]) / 2.0, float(min(kps[i, 2], kps[j, 2]))
        if ok_i:
            return kps[i, :2].copy(), float(kps[i, 2]) * 0.85
        if ok_j:
            return kps[j, :2].copy(), float(kps[j, 2]) * 0.85
        return None, 0.0

    shoulder, sh_c = mid_point(KP_LEFT_SHOULDER, KP_RIGHT_SHOULDER)
    hip, hip_c = mid_point(KP_LEFT_HIP, KP_RIGHT_HIP)
    knee, knee_c = mid_point(KP_LEFT_KNEE, KP_RIGHT_KNEE)
    ankle, ank_c = mid_point(KP_LEFT_ANKLE, KP_RIGHT_ANKLE)

    torso_h = abs(float(hip[1] - shoulder[1])) if (shoulder is not None and hip is not None) else bh * 0.35
    torso_h = max(torso_h, 12.0)

    # Rule 1: Overhead metro grab-handle signal -> clearly standing
    if shoulder is not None:
        for wrist_idx in (KP_LEFT_WRIST, KP_RIGHT_WRIST):
            if kp_ok(wrist_idx):
                wrist_y = float(kps[wrist_idx, 1])
                if wrist_y < float(shoulder[1]) - 0.25 * torso_h:
                    conf = min(0.95, float(kps[wrist_idx, 2]))
                    return "STANDING", conf, "arm raised holding grab handle"

    # Rule 2: Full leg geometry (hip + knee + ankle)
    leg_angles: list[float] = []
    for h_i, k_i, a_i in ((KP_LEFT_HIP, KP_LEFT_KNEE, KP_LEFT_ANKLE), (KP_RIGHT_HIP, KP_RIGHT_KNEE, KP_RIGHT_ANKLE)):
        if kp_ok(h_i) and kp_ok(k_i) and kp_ok(a_i):
            leg_angles.append(angle_deg(kps[h_i, :2], kps[k_i, :2], kps[a_i, :2]))

    if hip is not None and knee is not None:
        thigh_dy = abs(float(knee[1] - hip[1]))
        thigh_dx = abs(float(knee[0] - hip[0]))
        leg_ratio = thigh_dy / torso_h
        base_conf = min(hip_c, knee_c, sh_c if sh_c > 0 else 0.7)

        if leg_angles:
            min_angle = min(leg_angles)
            if min_angle < 135.0 or leg_ratio < 0.52 or thigh_dx > thigh_dy * 0.95:
                return "SITTING", min(0.95, max(base_conf, ank_c)), f"bent knee ({min_angle:.0f} deg, ratio={leg_ratio:.2f})"
            if min_angle >= 152.0 and leg_ratio >= 0.65:
                return "STANDING", min(0.95, max(base_conf, ank_c)), f"straight leg ({min_angle:.0f} deg, ratio={leg_ratio:.2f})"

        # Rule 3: Hip + knee visible without clear ankles
        if leg_ratio < 0.48 or thigh_dx > thigh_dy * 1.0:
            return "SITTING", min(0.85, base_conf), f"horizontal thigh (ratio={leg_ratio:.2f})"
        if leg_ratio > 0.72 and aspect >= 1.55:
            return "STANDING", min(0.85, base_conf), f"vertical leg + tall box (ratio={leg_ratio:.2f})"

    # Rule 4: Ambiguous / occluded legs -> let Gemini resolve via micro-crop
    zone = zone_from_box(box, img_w)
    return "UNCERTAIN", 0.30, f"occluded leg keypoints (zone={zone}, aspect={aspect:.2f})"


def fallback_posture_heuristic(box: tuple[int, int, int, int], img_w: int) -> Literal["SITTING", "STANDING"]:
    """Offline fallback when Gemini is skipped or unavailable."""
    bw = max(1, box[2] - box[0])
    bh = max(1, box[3] - box[1])
    aspect = bh / float(bw)
    zone = zone_from_box(box, img_w)
    if zone in ("left", "right") and aspect < 1.55:
        return "SITTING"
    return "STANDING"


# ---------------------------------------------------------------------------
# Privacy face blur + uncertain-crop clustering & collage builder
# ---------------------------------------------------------------------------
def blur_faces_on_image(
    image: np.ndarray, detections: list[Detection], kp_conf_thresh: float = 0.25
) -> np.ndarray:
    """Apply local Gaussian blur over detected face keypoints before sending crops to Gemini."""
    blurred = image.copy()
    h, w = blurred.shape[:2]

    for det in detections:
        face_pts = [
            det.keypoints[idx, :2]
            for idx in (KP_NOSE, KP_LEFT_EYE, KP_RIGHT_EYE, KP_LEFT_EAR, KP_RIGHT_EAR)
            if float(det.keypoints[idx, 2]) >= kp_conf_thresh
            and (det.keypoints[idx, 0] > 0 or det.keypoints[idx, 1] > 0)
        ]
        x1, y1, x2, y2 = det.box
        bw = max(1, x2 - x1)
        bh = max(1, y2 - y1)

        if face_pts:
            pts = np.array(face_pts)
            cx = int(np.mean(pts[:, 0]))
            cy = int(np.mean(pts[:, 1]))
            span = max(float(np.ptp(pts[:, 0])), float(np.ptp(pts[:, 1])), bw * 0.18)
            r = max(10, min(int(span * 0.80), int(min(bw, bh) * 0.32)))
            fx1, fy1 = max(0, cx - r), max(0, cy - r)
            fx2, fy2 = min(w, cx + r), min(h, cy + r)
        else:
            # Conservative fallback: blur top 22% of box where head typically sits
            fx1, fy1 = x1, y1
            fx2, fy2 = x2, min(h, y1 + max(16, int(bh * 0.22)))

        roi = blurred[fy1:fy2, fx1:fx2]
        if roi.size > 0:
            ksize = max(15, (min(roi.shape[0], roi.shape[1]) // 2) | 1)
            blurred[fy1:fy2, fx1:fx2] = cv2.GaussianBlur(roi, (ksize, ksize), 0)

    return blurred


def boxes_overlap(a: tuple[int, int, int, int], b: tuple[int, int, int, int]) -> bool:
    """Return True if two xyxy boxes intersect with positive area."""
    return min(a[2], b[2]) > max(a[0], b[0]) and min(a[3], b[3]) > max(a[1], b[1])


def box_union(a: tuple[int, int, int, int], b: tuple[int, int, int, int]) -> tuple[int, int, int, int]:
    """Return the tight bounding-box union of two xyxy boxes."""
    return (min(a[0], b[0]), min(a[1], b[1]), max(a[2], b[2]), max(a[3], b[3]))


def build_uncertain_clusters(
    uncertain_dets: list[Detection],
    edge_dets: list[Detection],
    img_w: int,
    img_h: int,
    pad_ratio: float = 0.25,
    max_crops: int = 9,
) -> tuple[list[CropCluster], list[Detection]]:
    """Iteratively take the bounding-box union of any overlapping uncertain detections.

    Also folds any high-confidence edge detection that overlaps a yellow union box
    into that union cluster so edge counts and Gemini crop counts are strictly disjoint
    (zero double-counting).
    """
    # Start with each uncertain detection as its own (union_box, members) group
    groups: list[tuple[tuple[int, int, int, int], list[Detection]]] = [
        (det.box, [det]) for det in uncertain_dets
    ]

    def merge_overlapping_groups() -> None:
        changed = True
        while changed:
            changed = False
            i = 0
            while i < len(groups):
                j = i + 1
                while j < len(groups):
                    if boxes_overlap(groups[i][0], groups[j][0]):
                        merged_box = box_union(groups[i][0], groups[j][0])
                        merged_dets = groups[i][1] + groups[j][1]
                        groups[i] = (merged_box, merged_dets)
                        groups.pop(j)
                        changed = True
                    else:
                        j += 1
                i += 1

    merge_overlapping_groups()

    # Fold any edge detection that overlaps an uncertain union box so regions stay disjoint
    remaining_edge: list[Detection] = []
    absorbed_any = True
    current_edge = list(edge_dets)
    while absorbed_any and groups:
        absorbed_any = False
        next_edge: list[Detection] = []
        for det in current_edge:
            hit_idx = next(
                (idx for idx, (ubox, _) in enumerate(groups) if boxes_overlap(det.box, ubox)),
                None,
            )
            if hit_idx is not None:
                ubox, members = groups[hit_idx]
                groups[hit_idx] = (box_union(ubox, det.box), members + [det])
                absorbed_any = True
            else:
                next_edge.append(det)
        current_edge = next_edge
        if absorbed_any:
            merge_overlapping_groups()
    remaining_edge = current_edge

    # Prioritize largest / lowest-confidence union clusters if there are more than max_crops
    groups.sort(
        key=lambda g: (
            min(d.det_conf for d in g[1]),
            -((g[0][2] - g[0][0]) * (g[0][3] - g[0][1])),
        )
    )

    clusters: list[CropCluster] = []
    for idx, (union_box, grp) in enumerate(groups[:max_crops], start=1):
        ux1, uy1, ux2, uy2 = union_box

        pad_x = max(16, int((ux2 - ux1) * pad_ratio))
        pad_y = max(16, int((uy2 - uy1) * pad_ratio))
        px1 = max(0, ux1 - pad_x)
        py1 = max(0, uy1 - pad_y)
        px2 = min(img_w, ux2 + pad_x)
        py2 = min(img_h, uy2 + pad_y)

        fb_sit = 0
        fb_stand = 0
        for d in grp:
            d.escalated = True
            d.crop_id = idx
            guess = d.posture if d.posture in ("SITTING", "STANDING") else fallback_posture_heuristic(d.box, img_w)
            if guess == "SITTING":
                fb_sit += 1
            else:
                fb_stand += 1

        clusters.append(
            CropCluster(
                crop_id=idx,
                merged_box=(ux1, uy1, ux2, uy2),
                padded_box=(px1, py1, px2, py2),
                member_det_ids=[d.det_id for d in grp],
                avg_conf=round(sum(d.det_conf for d in grp) / len(grp), 3),
                zone_hint=zone_from_box((ux1, uy1, ux2, uy2), img_w),
                fallback_sitting=fb_sit,
                fallback_standing=fb_stand,
            )
        )

    return clusters, remaining_edge


def build_crop_collage(
    base_image: np.ndarray, clusters: list[CropCluster], tile_size: int = 240
) -> np.ndarray | None:
    """Stitch all uncertain crops into ONE compact labeled grid image for a single Gemini call."""
    if not clusters:
        return None

    n = len(clusters)
    cols = min(3, n)
    rows = math.ceil(n / cols)
    header_h = 28
    cell_h = tile_size + header_h
    canvas = np.full((rows * cell_h, cols * tile_size, 3), 24, dtype=np.uint8)

    for idx, cluster in enumerate(clusters):
        r = idx // cols
        c = idx % cols
        px1, py1, px2, py2 = cluster.padded_box
        ux1, uy1, ux2, uy2 = cluster.merged_box

        crop = base_image[py1:py2, px1:px2].copy()
        # Draw yellow target box inside padded context so Gemini knows exact target region
        tx1, ty1 = ux1 - px1, uy1 - py1
        tx2, ty2 = ux2 - px1, uy2 - py1
        cv2.rectangle(crop, (tx1, ty1), (tx2, ty2), (0, 230, 255), 2)

        # Aspect-preserving letterbox resize into tile_size x tile_size
        ch, cw = crop.shape[:2]
        scale = min(tile_size / max(cw, 1), tile_size / max(ch, 1))
        nw, nh = max(1, int(cw * scale)), max(1, int(ch * scale))
        resized = cv2.resize(crop, (nw, nh), interpolation=cv2.INTER_AREA)

        tile = np.full((tile_size, tile_size, 3), 18, dtype=np.uint8)
        ox = (tile_size - nw) // 2
        oy = (tile_size - nh) // 2
        tile[oy : oy + nh, ox : ox + nw] = resized

        y_top = r * cell_h
        x_left = c * tile_size
        # Header label
        cv2.rectangle(canvas, (x_left, y_top), (x_left + tile_size, y_top + header_h), (40, 40, 40), -1)
        label = f"Crop #{cluster.crop_id} ({cluster.zone_hint}, conf={cluster.avg_conf:.2f})"
        cv2.putText(
            canvas,
            label,
            (x_left + 8, y_top + 19),
            cv2.FONT_HERSHEY_SIMPLEX,
            0.48,
            (0, 230, 255),
            1,
            cv2.LINE_AA,
        )
        canvas[y_top + header_h : y_top + cell_h, x_left : x_left + tile_size] = tile
        cv2.rectangle(canvas, (x_left, y_top), (x_left + tile_size - 1, y_top + cell_h - 1), (80, 80, 80), 1)

    return canvas


FALLBACK_GEMINI_MODELS = [
    "gemini-3-flash-preview",
    "gemini-3.5-flash-lite",
    "gemini-3.8-flash",
    "gemini-3.1-flash-lite",
    "gemini-2.5-flash-lite",
    "gemini-2.5-flash",
]


# ---------------------------------------------------------------------------
# Gemini single-call batched resolver + advisor
# ---------------------------------------------------------------------------
def call_gemini_cascade(
    client: genai.Client,
    model_name: str,
    coach_id: str,
    edge_sitting: int,
    edge_standing: int,
    clusters: list[CropCluster],
    collage_image: np.ndarray | None,
    seat_capacity: int,
    standing_capacity: int,
) -> tuple[GeminiCoachResponse, float, str]:
    """Run ONE batched Gemini call for all uncertain crops + multilingual coach recommendation."""
    t0 = time.perf_counter()

    crop_meta = [
        {
            "crop_id": c.crop_id,
            "zone_hint": c.zone_hint,
            "yolo_avg_conf": c.avg_conf,
            "merged_yolo_boxes": len(c.member_det_ids),
        }
        for c in clusters
    ]

    if collage_image is not None and clusters:
        ok, enc = cv2.imencode(".jpg", collage_image, [int(cv2.IMWRITE_JPEG_QUALITY), 85])
        if not ok:
            raise RuntimeError("Failed to encode uncertain-crops collage image.")
        img_bytes = enc.tobytes()

        prompt = f"""You are a Pune Metro occupancy analyzer working in a confidence-gated hybrid CV cascade.
Edge YOLO11-Pose ALREADY resolved high-confidence riders for {coach_id}:
- Edge high-confidence sitting: {edge_sitting}
- Edge high-confidence standing: {edge_standing}
- Coach capacity reference: {seat_capacity} seats, {standing_capacity} standing spots.

The attached grid image shows ONLY the {len(clusters)} low-confidence/ambiguous regions (faces are blurred for privacy).
Each tile is labeled "Crop #id" and has a YELLOW box around the target detection(s) with surrounding bench/aisle context.

Tasks:
1. For EVERY crop_id in {json.dumps(crop_meta)}:
   - Count ONLY real people inside (or centered in) the YELLOW box.
   - Split them into `sitting_count` (sitting on metro benches) and `standing_count` (standing/holding grab handles).
   - If the yellow box is a false positive (bag, pole, empty seat, reflection), set `is_valid_person=false`, `sitting_count=0`, `standing_count=0`.
   - If 2+ people were merged inside one yellow box, report the true count inside that box.
2. Combine the edge counts + your crop counts to write short, practical 1-sentence boarding advice for {coach_id} in English (`recommendation_en`) and Marathi (`recommendation_mr`)."""

        contents = [
            types.Part.from_bytes(data=img_bytes, mime_type="image/jpeg"),
            prompt,
        ]
    else:
        total_edge = edge_sitting + edge_standing
        seats_left = max(0, seat_capacity - edge_sitting)
        stand_left = max(0, standing_capacity - edge_standing)
        prompt = f"""You are a Pune Metro commuter advisor.
Edge YOLO11-Pose resolved all detections in {coach_id} with high confidence (zero uncertain crops needed):
- Total people: {total_edge}
- Seats occupied: {edge_sitting} / {seat_capacity} ({seats_left} seats free)
- Standing people: {edge_standing} / {standing_capacity} ({stand_left} standing spots free)

Return `crop_resolutions` as an empty list `[]`, and write a short, practical 1-sentence boarding recommendation for {coach_id} in English (`recommendation_en`) and Marathi (`recommendation_mr`)."""
        contents = [prompt]

    candidates = [model_name] + [m for m in FALLBACK_GEMINI_MODELS if m != model_name]
    last_exc: Exception | None = None
    for candidate in candidates:
        for attempt in range(2):
            try:
                response = client.models.generate_content(
                    model=candidate,
                    contents=contents,
                    config=types.GenerateContentConfig(
                        response_mime_type="application/json",
                        response_schema=GeminiCoachResponse,
                        temperature=0.1,
                    ),
                )
                elapsed_ms = (time.perf_counter() - t0) * 1000.0
                parsed = GeminiCoachResponse.model_validate_json(response.text)
                return parsed, elapsed_ms, candidate
            except Exception as exc:
                last_exc = exc
                msg = str(exc)
                if "404" in msg or "NOT_FOUND" in msg or "not supported" in msg:
                    break  # try next model candidate
                transient = any(
                    t in msg for t in ("10054", "Connection", "RemoteProtocolError", "503", "UNAVAILABLE", "429", "RESOURCE_EXHAUSTED")
                )
                if transient and attempt == 0:
                    time.sleep(0.8)
                    continue
                if transient:
                    break  # still overloaded: try the next model
                raise
    assert last_exc is not None
    raise last_exc


# ---------------------------------------------------------------------------
# Status bucket & annotated visualization
# ---------------------------------------------------------------------------
def occupancy_status(occupancy_pct: int) -> str:
    if occupancy_pct <= 35:
        return "SEATS_AVAILABLE"
    if occupancy_pct <= 70:
        return "STANDING_ROOM"
    if occupancy_pct <= 90:
        return "ALMOST_FULL"
    return "COMPLETELY_FULL"


def default_advice(
    coach_id: str, seats_unoccupied: int, available_standing: int, status: str
) -> tuple[str, str]:
    if seats_unoccupied > 0:
        en = f"{coach_id} has ~{seats_unoccupied} seats available and room for ~{available_standing} standing riders."
        mr = f"{coach_id} मध्ये सुमारे {seats_unoccupied} जागा रिकाम्या आहेत आणि उभे राहण्यासाठी भरपूर जागा आहे."
    elif status == "STANDING_ROOM":
        en = f"{coach_id} seats are full, with standing space for ~{available_standing} more riders."
        mr = f"{coach_id} मधील सर्व बसण्याच्या जागा भरल्या आहेत, पण उभे राहण्यासाठी जागा उपलब्ध आहे."
    else:
        en = f"{coach_id} is crowded ({status.replace('_', ' ').lower()}); consider boarding a less crowded coach."
        mr = f"{coach_id} मध्ये जास्त गर्दी आहे; कृपया कमी गर्दीच्या कोचमध्ये चढा."
    return en, mr


def draw_annotated_coach(
    image: np.ndarray,
    detections: list[Detection],
    clusters: list[CropCluster],
    summary: dict,
) -> np.ndarray:
    """Draw color-coded boxes (Green=Sitting, Cyan=Standing, Yellow=Gemini Union Crops) + HUD."""
    vis = image.copy()
    h, w = vis.shape[:2]
    font = cv2.FONT_HERSHEY_SIMPLEX
    thick = max(2, int(round(min(w, h) / 480.0)))
    scale = max(0.45, min(w, h) / 1450.0)
    t_thick = max(1, int(round(scale * 2)))

    # 1. Draw high-confidence edge detections
    for det in detections:
        if det.escalated:
            continue
        x1, y1, x2, y2 = det.box
        if det.posture == "SITTING":
            color = (60, 210, 60)  # Green -> edge sitting
            tag = f"SIT {det.det_conf:.2f}"
        else:
            color = (255, 160, 0)  # Blue/Cyan -> edge standing
            tag = f"STAND {det.det_conf:.2f}"

        cv2.rectangle(vis, (x1, y1), (x2, y2), color, thick)
        (tw, th), base = cv2.getTextSize(tag, font, scale, t_thick)
        top = max(0, y1 - th - base - 4)
        cv2.rectangle(vis, (x1, top), (x1 + tw + 6, top + th + base + 4), color, -1)
        cv2.putText(
            vis,
            tag,
            (x1 + 3, top + th + 2),
            font,
            scale,
            (255, 255, 255),
            t_thick,
            cv2.LINE_AA,
        )

    # 2. Draw clean non-overlapping Yellow union boxes for escalated clusters
    for cl in clusters:
        x1, y1, x2, y2 = cl.merged_box
        color = (0, 220, 255)
        n_mem = len(cl.member_det_ids)
        tag = f"CROP#{cl.crop_id} ({n_mem}x) {cl.avg_conf:.2f}" if n_mem > 1 else f"CROP#{cl.crop_id} {cl.avg_conf:.2f}"

        cv2.rectangle(vis, (x1, y1), (x2, y2), color, thick)
        (tw, th), base = cv2.getTextSize(tag, font, scale, t_thick)
        top = max(0, y1 - th - base - 4)
        cv2.rectangle(vis, (x1, top), (x1 + tw + 6, top + th + base + 4), color, -1)
        cv2.putText(
            vis,
            tag,
            (x1 + 3, top + th + 2),
            font,
            scale,
            (0, 0, 0),
            t_thick,
            cv2.LINE_AA,
        )

    # Top-left HUD banner
    hud_lines = [
        f"{summary['coach_id']} | People: {summary['total_people']} ({summary['occupancy_pct']}% - {summary['status']})",
        f"Seats: {summary['seats_occupied']} occ / {summary['seats_unoccupied']} free  |  Standing: {summary['standing_people']} ({summary['available_standing_spots']} space)",
        f"Edge: {summary['edge_resolved_people']} | Gemini Crops: {summary['escalated_crops_count']} (used={summary['gemini_used']})",
    ]
    hud_scale = max(0.5, min(w, h) / 1150.0)
    hud_thick = max(1, int(round(hud_scale * 2)))
    line_sizes = [cv2.getTextSize(ln, font, hud_scale, hud_thick) for ln in hud_lines]
    max_w = max(sz[0][0] for sz in line_sizes)
    line_h = max(sz[0][1] + sz[1] for sz in line_sizes) + 8
    pad = 12
    box_h = pad * 2 + line_h * len(hud_lines)

    overlay = vis.copy()
    cv2.rectangle(overlay, (10, 10), (10 + max_w + pad * 2, 10 + box_h), (15, 15, 15), -1)
    cv2.addWeighted(overlay, 0.78, vis, 0.22, 0, vis)

    y_cursor = 10 + pad + line_sizes[0][0][1]
    colors = [(0, 255, 120), (240, 240, 240), (0, 220, 255)]
    for ln, col in zip(hud_lines, colors):
        cv2.putText(vis, ln, (10 + pad, y_cursor), font, hud_scale, col, hud_thick, cv2.LINE_AA)
        y_cursor += line_h

    return vis


# ---------------------------------------------------------------------------
# Minimal .env loader (no external dependency needed)
# ---------------------------------------------------------------------------
def load_dotenv(env_path: Path = Path(".env")) -> None:
    """Load KEY=VALUE pairs from a local .env file without overriding existing env vars."""
    if not env_path.is_file():
        return
    for raw_line in env_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        if key and value and not os.environ.get(key):
            os.environ[key] = value


# ---------------------------------------------------------------------------
# Gemini client + single-image cascade (shared by the CLI and the HTTP API)
# ---------------------------------------------------------------------------
def make_gemini_client(api_key: str | None) -> genai.Client | None:
    """Gemini Developer API by default; GOOGLE_GENAI_USE_VERTEXAI=true → Vertex AI Express Mode.

    The mode is explicit because an "AQ." key can belong to either service.
    """
    if not api_key:
        return None
    if os.environ.get("GOOGLE_GENAI_USE_VERTEXAI", "").lower() in ("1", "true", "yes"):
        return genai.Client(vertexai=True, api_key=api_key)
    return genai.Client(api_key=api_key)


@dataclass
class ImageResult:
    """Everything one cascade pass produced for a single image (or video frame)."""

    width: int
    height: int
    detections: list[Detection]
    clusters: list[CropCluster]
    # crop_id -> (sitting, standing) as finally counted (Gemini, or edge fallback)
    cluster_counts: dict[int, tuple[int, int]]
    record: dict
    gemini_model: str | None


def process_image(
    image: np.ndarray,
    pose_model: YOLO,
    *,
    coach_id: str,
    gemini_client: genai.Client | None = None,
    gemini_model: str = "gemini-3-flash-preview",
    device: str = "cpu",
    imgsz: int = 1280,
    low_conf: float = 0.20,
    high_conf: float = 0.65,
    max_crops: int = 9,
    seat_capacity: int = 24,
    standing_capacity: int = 60,
    blur_faces: bool = True,
) -> tuple[ImageResult, np.ndarray | None]:
    """Run the confidence-gated cascade on one BGR image. Returns (result, uncertain-crop collage)."""
    img_h, img_w = image.shape[:2]
    t_edge = time.perf_counter()

    res = pose_model.predict(source=image, imgsz=imgsz, conf=low_conf, device=device, verbose=False)[0]

    detections: list[Detection] = []
    edge_dets: list[Detection] = []
    uncertain_dets: list[Detection] = []

    if res.boxes is not None and len(res.boxes) > 0:
        xyxy_arr = res.boxes.xyxy.cpu().numpy()
        conf_arr = res.boxes.conf.cpu().numpy()
        kp_data = (
            res.keypoints.data.cpu().numpy()
            if res.keypoints is not None and res.keypoints.data is not None
            else np.zeros((len(xyxy_arr), 17, 3), dtype=np.float32)
        )
        for d_i, (box_f, det_c, kps) in enumerate(zip(xyxy_arr, conf_arr, kp_data), start=1):
            x1, y1, x2, y2 = (
                max(0, int(round(box_f[0]))),
                max(0, int(round(box_f[1]))),
                min(img_w, int(round(box_f[2]))),
                min(img_h, int(round(box_f[3]))),
            )
            posture, p_conf, p_reason = classify_posture_from_pose((x1, y1, x2, y2), kps, img_w)
            det = Detection(
                det_id=d_i,
                box=(x1, y1, x2, y2),
                det_conf=round(float(det_c), 3),
                keypoints=kps,
                posture=posture,
                posture_conf=round(float(p_conf), 3),
                posture_reason=p_reason,
            )
            detections.append(det)
            # Confidence gate: resolve locally ONLY if both detector and posture are confident
            if det.det_conf >= high_conf and det.posture in ("SITTING", "STANDING") and det.posture_conf >= 0.55:
                edge_dets.append(det)
            else:
                uncertain_dets.append(det)

    clusters, remaining_edge_dets = build_uncertain_clusters(uncertain_dets, edge_dets, img_w, img_h, max_crops=max_crops)
    edge_sitting = sum(1 for d in remaining_edge_dets if d.posture == "SITTING")
    edge_standing = sum(1 for d in remaining_edge_dets if d.posture == "STANDING")
    crop_source_img = blur_faces_on_image(image, detections) if blur_faces else image
    collage = build_crop_collage(crop_source_img, clusters)
    edge_ms = round((time.perf_counter() - t_edge) * 1000.0, 1)

    # Stage 2: single batched Gemini call (uncertain crops + advice)
    gemini_used = False
    gemini_ms = 0.0
    resolved_model: str | None = None
    cluster_counts: dict[int, tuple[int, int]] = {}
    crop_resolutions_out: list[dict] = []
    rec_en = ""
    rec_mr = ""

    if gemini_client is not None:
        try:
            g_resp, g_ms, resolved_model = call_gemini_cascade(
                client=gemini_client,
                model_name=gemini_model,
                coach_id=coach_id,
                edge_sitting=edge_sitting,
                edge_standing=edge_standing,
                clusters=clusters,
                collage_image=collage,
                seat_capacity=seat_capacity,
                standing_capacity=standing_capacity,
            )
            gemini_used = True
            gemini_ms = round(g_ms, 1)
            by_id = {r.crop_id: r for r in g_resp.crop_resolutions}
            for cl in clusters:
                r = by_id.get(cl.crop_id)
                if r is not None:
                    s_cnt = r.sitting_count if r.is_valid_person else 0
                    st_cnt = r.standing_count if r.is_valid_person else 0
                    cluster_counts[cl.crop_id] = (s_cnt, st_cnt)
                    crop_resolutions_out.append(r.model_dump())
                else:
                    cluster_counts[cl.crop_id] = (cl.fallback_sitting, cl.fallback_standing)
                    crop_resolutions_out.append(
                        {
                            "crop_id": cl.crop_id,
                            "is_valid_person": True,
                            "sitting_count": cl.fallback_sitting,
                            "standing_count": cl.fallback_standing,
                            "reason": "Missing in Gemini response; used edge fallback.",
                        }
                    )
            rec_en = g_resp.recommendation_en
            rec_mr = g_resp.recommendation_mr
        except Exception as exc:
            print(f"  [WARN] Gemini call failed for {coach_id}: {exc}. Falling back to edge heuristic.")
            cluster_counts = {}
            crop_resolutions_out = []

    if not gemini_used:
        for cl in clusters:
            cluster_counts[cl.crop_id] = (cl.fallback_sitting, cl.fallback_standing)
            crop_resolutions_out.append(
                {
                    "crop_id": cl.crop_id,
                    "is_valid_person": True,
                    "sitting_count": cl.fallback_sitting,
                    "standing_count": cl.fallback_standing,
                    "reason": "Edge heuristic fallback (Gemini not called).",
                }
            )

    gemini_sitting = sum(c[0] for c in cluster_counts.values())
    gemini_standing = sum(c[1] for c in cluster_counts.values())

    # Stage 3: deterministic capacity math
    seats_occupied = edge_sitting + gemini_sitting
    standing_people = edge_standing + gemini_standing
    total_people = seats_occupied + standing_people
    seats_unoccupied = max(0, seat_capacity - seats_occupied)
    available_standing_spots = max(0, standing_capacity - standing_people)
    occupancy_pct = min(100, round((total_people / max(seat_capacity + standing_capacity, 1)) * 100))
    status = occupancy_status(occupancy_pct)
    if not rec_en:
        rec_en, rec_mr = default_advice(coach_id, seats_unoccupied, available_standing_spots, status)

    record = {
        "coach_id": coach_id,
        "seat_capacity": seat_capacity,
        "standing_capacity": standing_capacity,
        "total_people": total_people,
        "seats_occupied": seats_occupied,
        "seats_unoccupied": seats_unoccupied,
        "standing_people": standing_people,
        "available_standing_spots": available_standing_spots,
        "occupancy_pct": occupancy_pct,
        "status": status,
        "can_sit": seats_unoccupied > 0,
        "cascade_stats": {
            "edge_high_conf_sitting": edge_sitting,
            "edge_high_conf_standing": edge_standing,
            "edge_resolved_people": edge_sitting + edge_standing,
            "escalated_detections": len(uncertain_dets),
            "escalated_crops_count": len(clusters),
            "gemini_resolved_sitting": gemini_sitting,
            "gemini_resolved_standing": gemini_standing,
            "gemini_used": gemini_used,
            "faces_blurred": blur_faces,
            "edge_ms": edge_ms,
            "gemini_ms": gemini_ms,
        },
        "crop_resolutions": crop_resolutions_out,
        "recommendation_en": rec_en,
        "recommendation_mr": rec_mr,
    }
    result = ImageResult(
        width=img_w,
        height=img_h,
        detections=detections,
        clusters=clusters,
        cluster_counts=cluster_counts,
        record=record,
        gemini_model=resolved_model,
    )
    return result, collage


# ---------------------------------------------------------------------------
# CLI entrypoint (batch over a folder of images)
# ---------------------------------------------------------------------------
def main() -> None:
    load_dotenv(Path(__file__).resolve().parent / ".env")
    load_dotenv(Path(".env"))
    parser = argparse.ArgumentParser(
        description="Confidence-gated YOLO11-Pose + Batched Gemini Metro Coach Occupancy Pipeline."
    )
    parser.add_argument("--input", type=Path, default=Path("images"), help="Input folder of coach images.")
    parser.add_argument(
        "--output", type=Path, default=Path("output_cascade"), help="Output folder for annotated images & crop grids."
    )
    parser.add_argument(
        "--json-output",
        type=Path,
        default=None,
        help="Path for final coach JSON (default: <output>/coach_occupancy.json).",
    )
    parser.add_argument("--model", type=str, default="yolo11n-pose.pt", help="Ultralytics YOLO11 pose weights.")
    parser.add_argument("--imgsz", type=int, default=1280, help="Inference resolution for YOLO11-Pose (default: 1280).")
    parser.add_argument("--low-conf", type=float, default=0.20, help="Minimum YOLO confidence kept for Gemini escalation.")
    parser.add_argument("--high-conf", type=float, default=0.65, help="YOLO confidence to resolve purely on-edge.")
    parser.add_argument("--max-crops", type=int, default=9, help="Max uncertain crop clusters per Gemini grid.")
    parser.add_argument("--seat-capacity", type=int, default=24, help="Seat capacity per camera view (48 = full coach).")
    parser.add_argument("--standing-capacity", type=int, default=60, help="Standing capacity per camera view.")
    parser.add_argument(
        "--gemini-model",
        type=str,
        default=os.environ.get("CASCADE_GEMINI_MODEL", "gemini-3-flash-preview"),
        help="Gemini model for low-confidence crop verification (falls back through FALLBACK_GEMINI_MODELS).",
    )
    parser.add_argument("--skip-gemini", action="store_true", help="Run edge-only without calling Gemini.")
    parser.add_argument("--no-blur-faces", action="store_true", help="Disable local face blurring on uncertain crops.")
    args = parser.parse_args()

    if not args.input.is_dir():
        raise FileNotFoundError(f"Input directory not found: {args.input.resolve()}")
    image_paths = sorted(p for p in args.input.iterdir() if p.is_file() and p.suffix.lower() in IMAGE_EXTENSIONS)
    if not image_paths:
        print(f"No images found in {args.input.resolve()}.")
        return

    args.output.mkdir(parents=True, exist_ok=True)
    json_path = args.json_output or (args.output / "coach_occupancy.json")
    json_path.parent.mkdir(parents=True, exist_ok=True)

    api_key = os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY")
    gemini_client = None if args.skip_gemini else make_gemini_client(api_key)
    active_gemini_model = args.gemini_model
    if gemini_client is not None:
        print(f"Gemini escalation ENABLED (model={active_gemini_model}).")
    elif args.skip_gemini:
        print("Gemini escalation SKIPPED (--skip-gemini). Using edge fallback for uncertain crops.")
    else:
        print("GEMINI_API_KEY not found in environment. Running in edge-only fallback mode.")

    device = "cuda:0" if torch.cuda.is_available() else "cpu"
    print(f"Loading {args.model} on {device} (imgsz={args.imgsz}, low_conf={args.low_conf}, high_conf={args.high_conf})...")
    pose_model = YOLO(args.model)

    coaches_out: list[dict] = []
    for idx, img_path in enumerate(image_paths, start=1):
        coach_id = f"Coach {idx}"
        image = cv2.imread(str(img_path))
        if image is None:
            print(f"Skipping unreadable image: {img_path.name}")
            continue

        result, collage = process_image(
            image,
            pose_model,
            coach_id=coach_id,
            gemini_client=gemini_client,
            gemini_model=active_gemini_model,
            device=device,
            imgsz=args.imgsz,
            low_conf=args.low_conf,
            high_conf=args.high_conf,
            max_crops=args.max_crops,
            seat_capacity=args.seat_capacity,
            standing_capacity=args.standing_capacity,
            blur_faces=not args.no_blur_faces,
        )
        if result.gemini_model and result.gemini_model != active_gemini_model:
            print(f"  [INFO] Auto-selected active Gemini model: {result.gemini_model}")
            active_gemini_model = result.gemini_model

        grid_path: Path | None = None
        if collage is not None:
            grid_path = args.output / f"{img_path.stem}_uncertain_grid.jpg"
            cv2.imwrite(str(grid_path), collage)
        out_img_path = args.output / img_path.name

        rec = result.record
        coach_record = {
            "coach_id": coach_id,
            "source_image": str(img_path),
            "annotated_image": str(out_img_path),
            "uncertain_crops_grid": str(grid_path) if grid_path else None,
            **{k: v for k, v in rec.items() if k != "coach_id"},
        }
        stats = rec["cascade_stats"]
        vis_summary = {
            **coach_record,
            "edge_resolved_people": stats["edge_resolved_people"],
            "escalated_crops_count": stats["escalated_crops_count"],
            "gemini_used": stats["gemini_used"],
        }
        cv2.imwrite(str(out_img_path), draw_annotated_coach(image, result.detections, result.clusters, vis_summary))
        coaches_out.append(coach_record)
        print(
            f"{coach_id} ({img_path.name}): total={rec['total_people']} "
            f"[seats: {rec['seats_occupied']}/{args.seat_capacity} occ, {rec['seats_unoccupied']} free | "
            f"standing: {rec['standing_people']}, {rec['available_standing_spots']} spots left] "
            f"| edge={stats['edge_resolved_people']}, escalated_crops={stats['escalated_crops_count']} "
            f"({stats['edge_ms']:.0f}ms edge, {stats['gemini_ms']:.0f}ms gemini)"
        )

    best_coach = None
    if coaches_out:
        best = max(coaches_out, key=lambda c: (c["seats_unoccupied"], c["available_standing_spots"]))
        best_coach = best["coach_id"]

    payload = {
        "pipeline": "confidence-gated-yolo11-pose-gemini-cascade",
        "pose_model": args.model,
        "gemini_model": active_gemini_model,
        "low_conf_threshold": args.low_conf,
        "high_conf_threshold": args.high_conf,
        "best_coach_to_board": best_coach,
        "coaches": coaches_out,
    }
    json_path.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"\nBest coach to board: {best_coach}")
    print(f"Saved structured JSON to: {json_path}")


if __name__ == "__main__":
    main()
