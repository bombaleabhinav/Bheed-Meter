"""Pre-compute the cascade results the web app replays in mock mode.

Writes ../lib/mock/sample-analyses.json (the three sample stills, copied to ../public/coaches/coach-{n}.jpg)
and ../lib/mock/live-analyses.json (one loop of the live looping-video cascade). Both are used when no
inference server is configured, and by the static demo build.

    GEMINI_API_KEY=... GOOGLE_GENAI_USE_VERTEXAI=true python export_samples.py [--live-only | --samples-only]
"""

import json
import shutil
import sys
from pathlib import Path

from server import SAMPLES, AnalyzeIn, engine

ROOT = Path(__file__).resolve().parent.parent
if engine.gemini is None:
    print("WARNING: no GEMINI_API_KEY: results are YOLO-only (no Gemini resolution of uncertain crops).")

if "--live-only" not in sys.argv:
    out_dir = ROOT / "public" / "coaches"
    out_dir.mkdir(parents=True, exist_ok=True)
    samples = {}
    for n, src in SAMPLES.items():
        shutil.copyfile(src, out_dir / f"coach-{n}.jpg")
        a = engine.analyze_sample(AnalyzeIn(camera_id="sample", train_id="sample", coach_no=n))
        for k in ("camera_id", "train_id", "coach_no"):
            a.pop(k, None)
        samples[str(n)] = a
        o = a["frames"][0]["occupancy"]
        print(f"coach {n}: {o['people']} people, {o['seated']} seated, {o['standing']} standing, load {o['load_pct']}% ({o['level']}), "
              f"{len(a['frames'][0]['detections'])} boxes, gemini={a['summary']['gemini_model']}")
        print("   ", a["summary"]["recommendation_en"])

    dest = ROOT / "lib" / "mock" / "sample-analyses.json"
    dest.write_text(json.dumps(samples, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"wrote {dest} ({dest.stat().st_size // 1024} KB)")

if "--samples-only" in sys.argv:
    sys.exit(0)

# Live looping-video cascade: one loop of ticks per coach video → lib/mock/live-analyses.json, which
# lib/mock/live.ts replays on the wall clock in mock mode. (The browser plays public/live/coach-{n}.mp4,
# H.264 copies of demo_videos/: ffmpeg -i in.mp4 -an -vf scale=540:960 -c:v libx264 -crf 24 -g 15
# -pix_fmt yuv420p -movflags +faststart public/live/coach-{n}.mp4)
from server import LIVE_INTERVAL_MS, LiveCoach, LIVE_VIDEOS  # noqa: E402

live_coaches = []
for n, path in enumerate(LIVE_VIDEOS, start=1):
    c = LiveCoach(n, path)
    positions = []
    slots = range(LIVE_INTERVAL_MS // 2, c.duration_ms, LIVE_INTERVAL_MS)
    for slot in slots:
        c.tick(slot)
        e = c.latest["entry"]
        positions.append(
            {
                "t_ms": c.latest["t_ms"],
                "frame": {**e["frame"], "t_ms": c.latest["t_ms"]},
                "seat_zones": e["zones"],
                "doors": e["doors"],
                "record": e["record"],
                "gemini_model": e["gemini_model"],
                "latency_ms": e["latency_ms"],
            }
        )
    j = c.to_json()
    live_coaches.append({"coach_no": n, "coach_id": j["coach_id"], "source_video": j["source_video"], "video": j["video"], "positions": positions})
    print(f"live coach {n}: " + ", ".join(f"{p['t_ms']}ms={p['frame']['occupancy']['people']}p" for p in positions))

dest = ROOT / "lib" / "mock" / "live-analyses.json"
payload = {"interval_ms": LIVE_INTERVAL_MS, "device": engine.device, "coaches": live_coaches}
dest.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
print(f"wrote {dest} ({dest.stat().st_size // 1024} KB)")
