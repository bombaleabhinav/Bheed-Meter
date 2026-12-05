"""Loop demo metro videos, sample every N seconds (default 2.5s), run YOLO11-Pose + Gemini cascade,
and atomically update a live JSON file for the commuter web app.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import time
from datetime import datetime, timezone
from pathlib import Path

import cv2
import numpy as np
import torch
from google import genai

from cascade_pipeline import (
    Detection,
    blur_faces_on_image,
    build_crop_collage,
    build_uncertain_clusters,
    call_gemini_cascade,
    classify_posture_from_pose,
    default_advice,
    draw_annotated_coach,
    load_dotenv,
    occupancy_status,
)
from ultralytics import YOLO


def atomic_write_json(path: Path, payload: dict) -> None:
    """Atomically write JSON so a polling frontend never reads a half-written file."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_suffix(path.suffix + ".tmp")
    tmp_path.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp_path, path)


def frame_thumb(frame: np.ndarray) -> np.ndarray:
    """Tiny 32x32 grayscale thumbnail for robust static-frame matching across mp4v compression."""
    small = cv2.resize(frame, (32, 32), interpolation=cv2.INTER_AREA)
    return cv2.cvtColor(small, cv2.COLOR_BGR2GRAY).astype(np.float32)


def find_cached_scene(
    cache_entries: list[tuple[np.ndarray, dict, np.ndarray]],
    thumb: np.ndarray,
    mad_threshold: float = 3.0,
) -> tuple[dict, np.ndarray] | None:
    """Return cached (record, annotated_img) if mean absolute pixel diff < mad_threshold."""
    for saved_thumb, saved_rec, saved_vis in cache_entries:
        if float(np.mean(np.abs(saved_thumb - thumb))) < mad_threshold:
            return saved_rec, saved_vis
    return None


class LoopingVideoReader:
    """Samples frames at arbitrary looping timestamps from an MP4 file."""

    def __init__(self, coach_id: str, video_path: Path) -> None:
        if not video_path.is_file():
            raise FileNotFoundError(f"Video not found: {video_path.resolve()}")
        self.coach_id = coach_id
        self.video_path = video_path
        self.cap = cv2.VideoCapture(str(video_path))
        if not self.cap.isOpened():
            raise RuntimeError(f"Could not open video: {video_path}")
        self.fps = self.cap.get(cv2.CAP_PROP_FPS) or 30.0
        self.frame_count = max(1, int(self.cap.get(cv2.CAP_PROP_FRAME_COUNT)))
        self.duration_sec = self.frame_count / self.fps

    def sample_at(self, elapsed_sec: float) -> tuple[np.ndarray, float, int]:
        """Return (frame, looped_time_sec, frame_idx) for elapsed_sec."""
        loop_t = elapsed_sec % self.duration_sec
        frame_idx = min(self.frame_count - 1, int(loop_t * self.fps))
        self.cap.set(cv2.CAP_PROP_POS_FRAMES, frame_idx)
        ok, frame = self.cap.read()
        if not ok or frame is None:
            self.cap.set(cv2.CAP_PROP_POS_FRAMES, 0)
            ok, frame = self.cap.read()
            if not ok or frame is None:
                raise RuntimeError(f"Failed to read frame from {self.video_path}")
            loop_t = 0.0
            frame_idx = 0
        return frame, round(loop_t, 2), frame_idx

    def close(self) -> None:
        self.cap.release()


def analyze_frame(
    frame: np.ndarray,
    coach_id: str,
    video_name: str,
    video_time_sec: float,
    pose_model: YOLO,
    device: str,
    gemini_client: genai.Client | None,
    active_gemini_model: str,
    args: argparse.Namespace,
    out_dir: Path,
) -> tuple[dict, np.ndarray, str]:
    """Run the full confidence-gated YOLO11-Pose + Gemini cascade on a single sampled frame."""
    img_h, img_w = frame.shape[:2]
    t_edge = time.perf_counter()

    results = pose_model.predict(
        source=frame,
        imgsz=args.imgsz,
        conf=args.low_conf,
        device=device,
        verbose=False,
    )
    res = results[0]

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

            if det.det_conf >= args.high_conf and det.posture in ("SITTING", "STANDING") and det.posture_conf >= 0.55:
                edge_dets.append(det)
            else:
                uncertain_dets.append(det)

    clusters, remaining_edge_dets = build_uncertain_clusters(
        uncertain_dets, edge_dets, img_w, img_h, max_crops=args.max_crops
    )
    edge_sitting = sum(1 for d in remaining_edge_dets if d.posture == "SITTING")
    edge_standing = sum(1 for d in remaining_edge_dets if d.posture == "STANDING")

    crop_source = frame if args.no_blur_faces else blur_faces_on_image(frame, detections)
    collage = build_crop_collage(crop_source, clusters)

    safe_coach = coach_id.lower().replace(" ", "_")
    grid_path: Path | None = None
    if collage is not None:
        grid_path = out_dir / f"{safe_coach}_uncertain_grid.jpg"
        cv2.imwrite(str(grid_path), collage)

    edge_ms = round((time.perf_counter() - t_edge) * 1000.0, 1)

    gemini_used = False
    gemini_ms = 0.0
    gemini_sitting = 0
    gemini_standing = 0
    crop_resolutions_out: list[dict] = []
    rec_en = ""
    rec_mr = ""

    if gemini_client is not None:
        try:
            g_resp, g_ms, resolved_model = call_gemini_cascade(
                client=gemini_client,
                model_name=active_gemini_model,
                coach_id=coach_id,
                edge_sitting=edge_sitting,
                edge_standing=edge_standing,
                clusters=clusters,
                collage_image=collage,
                seat_capacity=args.seat_capacity,
                standing_capacity=args.standing_capacity,
            )
            active_gemini_model = resolved_model
            gemini_used = True
            gemini_ms = round(g_ms, 1)

            by_id = {r.crop_id: r for r in g_resp.crop_resolutions}
            for cl in clusters:
                r = by_id.get(cl.crop_id)
                if r is not None:
                    gemini_sitting += r.sitting_count if r.is_valid_person else 0
                    gemini_standing += r.standing_count if r.is_valid_person else 0
                    crop_resolutions_out.append(r.model_dump())
                else:
                    gemini_sitting += cl.fallback_sitting
                    gemini_standing += cl.fallback_standing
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
            print(f"  [WARN] Gemini call failed for {coach_id}: {exc}. Using edge fallback.")

    if not gemini_used:
        for cl in clusters:
            gemini_sitting += cl.fallback_sitting
            gemini_standing += cl.fallback_standing
            crop_resolutions_out.append(
                {
                    "crop_id": cl.crop_id,
                    "is_valid_person": True,
                    "sitting_count": cl.fallback_sitting,
                    "standing_count": cl.fallback_standing,
                    "reason": "Edge heuristic fallback (Gemini not called).",
                }
            )

    total_capacity = args.seat_capacity + args.standing_capacity
    seats_occupied = edge_sitting + gemini_sitting
    standing_people = edge_standing + gemini_standing
    total_people = seats_occupied + standing_people
    seats_unoccupied = max(0, args.seat_capacity - seats_occupied)
    available_standing_spots = max(0, args.standing_capacity - standing_people)
    occupancy_pct = min(100, round((total_people / max(total_capacity, 1)) * 100))
    status = occupancy_status(occupancy_pct)
    can_sit = seats_unoccupied > 0

    if not rec_en:
        rec_en, rec_mr = default_advice(coach_id, seats_unoccupied, available_standing_spots, status)

    edge_resolved_people = edge_sitting + edge_standing
    annotated_path = out_dir / f"{safe_coach}_latest.jpg"

    coach_record = {
        "coach_id": coach_id,
        "source_video": video_name,
        "video_time_sec": video_time_sec,
        "annotated_image": str(annotated_path),
        "uncertain_crops_grid": str(grid_path) if grid_path else None,
        "seat_capacity": args.seat_capacity,
        "standing_capacity": args.standing_capacity,
        "total_people": total_people,
        "seats_occupied": seats_occupied,
        "seats_unoccupied": seats_unoccupied,
        "standing_people": standing_people,
        "available_standing_spots": available_standing_spots,
        "occupancy_pct": occupancy_pct,
        "status": status,
        "can_sit": can_sit,
        "cascade_stats": {
            "edge_high_conf_sitting": edge_sitting,
            "edge_high_conf_standing": edge_standing,
            "edge_resolved_people": edge_resolved_people,
            "escalated_detections": len(uncertain_dets),
            "escalated_crops_count": len(clusters),
            "gemini_resolved_sitting": gemini_sitting,
            "gemini_resolved_standing": gemini_standing,
            "gemini_used": gemini_used,
            "faces_blurred": not args.no_blur_faces,
            "edge_ms": edge_ms,
            "gemini_ms": gemini_ms,
            "cache_hit": False,
        },
        "crop_resolutions": crop_resolutions_out,
        "recommendation_en": rec_en,
        "recommendation_mr": rec_mr,
    }

    vis_summary = {
        **coach_record,
        "edge_resolved_people": edge_resolved_people,
        "escalated_crops_count": len(clusters),
        "gemini_used": gemini_used,
    }
    annotated = draw_annotated_coach(frame, detections, clusters, vis_summary)
    cv2.imwrite(str(annotated_path), annotated)

    return coach_record, annotated, active_gemini_model


def main() -> None:
    load_dotenv(Path(__file__).resolve().parent / ".env")
    load_dotenv(Path(".env"))

    parser = argparse.ArgumentParser(
        description="Sample looping demo metro videos every 2.5s and update live coach occupancy JSON."
    )
    parser.add_argument(
        "--videos",
        type=Path,
        nargs="+",
        default=[
            Path("demo_videos/video1_img1_img2.mp4"),
            Path("demo_videos/video2_img2_img3.mp4"),
            Path("demo_videos/video3_img3_img1.mp4"),
        ],
        help="List of coach video files to loop (default: 3 videos in demo_videos/).",
    )
    parser.add_argument(
        "--interval",
        type=float,
        default=2.5,
        help="Sampling interval in seconds (default: 2.5).",
    )
    parser.add_argument(
        "--max-cycles",
        type=int,
        default=0,
        help="Stop after N sample cycles (default: 0 = loop forever until Ctrl+C).",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=Path("output_live"),
        help="Output folder for latest annotated coach frames and JSON (default: output_live).",
    )
    parser.add_argument(
        "--json-output",
        type=Path,
        default=None,
        help="Path for live JSON file (default: <output>/coach_occupancy.json).",
    )
    parser.add_argument("--model", type=str, default="yolo11n-pose.pt")
    parser.add_argument("--imgsz", type=int, default=1280)
    parser.add_argument("--low-conf", type=float, default=0.20)
    parser.add_argument("--high-conf", type=float, default=0.65)
    parser.add_argument("--max-crops", type=int, default=9)
    parser.add_argument("--seat-capacity", type=int, default=24)
    parser.add_argument("--standing-capacity", type=int, default=60)
    parser.add_argument("--gemini-model", type=str, default="gemini-3-flash-preview")
    parser.add_argument("--skip-gemini", action="store_true")
    parser.add_argument("--no-blur-faces", action="store_true")
    parser.add_argument(
        "--no-cache",
        action="store_true",
        help="Disable scene-signature caching (re-run Gemini on every 2.5s tick even if frame is identical).",
    )
    parser.add_argument(
        "--show",
        action="store_true",
        help="Show live side-by-side OpenCV preview window (press 'q' to quit).",
    )
    args = parser.parse_args()

    args.output.mkdir(parents=True, exist_ok=True)
    json_path = args.json_output or (args.output / "coach_occupancy.json")

    readers = [
        LoopingVideoReader(f"Coach {idx}", vpath)
        for idx, vpath in enumerate(args.videos, start=1)
    ]

    api_key = os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY")
    gemini_client: genai.Client | None = None
    active_gemini_model = args.gemini_model
    if not args.skip_gemini and api_key:
        use_vertex = (
            os.environ.get("GOOGLE_GENAI_USE_VERTEXAI", "").lower() in ("1", "true", "yes")
            or api_key.startswith("AQ.")
        )
        gemini_client = genai.Client(vertexai=True, api_key=api_key) if use_vertex else genai.Client(api_key=api_key)
        print(f"Live Gemini ENABLED ({'Vertex AI' if use_vertex else 'AI Studio'}, model={active_gemini_model}).")
    else:
        print("Live Gemini SKIPPED / no API key found (using edge fallback).")

    device = "cuda:0" if torch.cuda.is_available() else "cpu"
    print(f"Loading {args.model} on {device}...")
    pose_model = YOLO(args.model)

    print(
        f"Starting looping demo sampler: {len(readers)} coach video(s), "
        f"interval={args.interval}s, cache={'OFF' if args.no_cache else 'ON'}, "
        f"json={json_path} (Ctrl+C to stop)\n"
    )

    # Cache results per coach_id using 32x32 thumbnail MAD so static 5s holds & loops stay snappy
    scene_cache: dict[str, list[tuple[np.ndarray, dict, np.ndarray]]] = {
        r.coach_id: [] for r in readers
    }
    cycle = 0
    sim_time_sec = 0.0

    try:
        while True:
            cycle += 1
            tick_start = time.perf_counter()
            coaches_out: list[dict] = []
            preview_frames: list[np.ndarray] = []

            for reader in readers:
                frame, loop_t, _ = reader.sample_at(sim_time_sec)
                thumb = frame_thumb(frame)
                cached = None if args.no_cache else find_cached_scene(scene_cache[reader.coach_id], thumb)

                if cached is not None:
                    cached_rec, cached_vis = cached
                    rec = json.loads(json.dumps(cached_rec))
                    rec["video_time_sec"] = loop_t
                    rec["cascade_stats"]["cache_hit"] = True
                    # Refresh latest image file on disk for any polling UI
                    cv2.imwrite(rec["annotated_image"], cached_vis)
                    vis = cached_vis
                else:
                    rec, vis, active_gemini_model = analyze_frame(
                        frame=frame,
                        coach_id=reader.coach_id,
                        video_name=reader.video_path.name,
                        video_time_sec=loop_t,
                        pose_model=pose_model,
                        device=device,
                        gemini_client=gemini_client,
                        active_gemini_model=active_gemini_model,
                        args=args,
                        out_dir=args.output,
                    )
                    # Only cache when Gemini succeeded or when running intentionally without Gemini
                    if not args.no_cache and (rec["cascade_stats"]["gemini_used"] or gemini_client is None):
                        scene_cache[reader.coach_id].append((thumb, rec, vis))

                coaches_out.append(rec)
                preview_frames.append(vis)

            best = max(
                coaches_out,
                key=lambda c: (c["seats_unoccupied"], c["available_standing_spots"]),
            )
            payload = {
                "pipeline": "live-looping-video-yolo11-pose-gemini-cascade",
                "updated_at": datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds"),
                "cycle": cycle,
                "sample_interval_sec": args.interval,
                "video_time_sec": round(sim_time_sec % readers[0].duration_sec, 2),
                "pose_model": args.model,
                "gemini_model": active_gemini_model,
                "best_coach_to_board": best["coach_id"],
                "coaches": coaches_out,
            }
            atomic_write_json(json_path, payload)

            summary_str = " | ".join(
                f"{c['coach_id']}: {c['total_people']}p ({c['seats_occupied']}s/{c['standing_people']}st)"
                f"{' [cached]' if c['cascade_stats']['cache_hit'] else ''}"
                for c in coaches_out
            )
            print(f"[Cycle {cycle:02d} | t={payload['video_time_sec']:4.1f}s] {summary_str} -> Best: {best['coach_id']}")

            if args.show and preview_frames:
                resized = [cv2.resize(f, (360, 640), interpolation=cv2.INTER_AREA) for f in preview_frames]
                combined = np.hstack(resized)
                cv2.imshow("Pune Metro Live Demo (Press 'q' to quit)", combined)
                if (cv2.waitKey(1) & 0xFF) in (ord("q"), 27):
                    break

            if args.max_cycles > 0 and cycle >= args.max_cycles:
                break

            # Advance looping video timeline by exact interval (2.5s) and pace wall-clock sleep
            sim_time_sec += args.interval
            elapsed_tick = time.perf_counter() - tick_start
            sleep_for = max(0.0, args.interval - elapsed_tick)
            if sleep_for > 0:
                if args.show:
                    # Keep OpenCV window responsive during sleep
                    end_t = time.perf_counter() + sleep_for
                    while time.perf_counter() < end_t:
                        if (cv2.waitKey(50) & 0xFF) in (ord("q"), 27):
                            return
                else:
                    time.sleep(sleep_for)
    except KeyboardInterrupt:
        print("\nStopped live video sampler.")
    finally:
        for r in readers:
            r.close()
        if args.show:
            cv2.destroyAllWindows()


if __name__ == "__main__":
    main()
