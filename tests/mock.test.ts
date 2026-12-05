import { describe, expect, it } from "vitest";
import { AnalysisResult, TrainSnapshot } from "@/lib/schemas";
import { mockAnalysis, simulatedAnalysis } from "@/lib/mock/analysis";
import { simulateSnapshot, upcomingTrains } from "@/lib/mock/snapshot";
import { mockAlerts, mockInsights } from "@/lib/mock/insights";
import { Insights } from "@/lib/schemas";

describe("mock data follows the JSON contracts", () => {
  it("demo feeds use the real sample-still analysis (image + YOLO/Gemini cascade)", () => {
    for (const c of [1, 2, 3]) {
      const a = mockAnalysis({ camera_id: `T07-C${c}-CAM1`, train_id: "PNK-T07", coach_no: c });
      expect(() => AnalysisResult.parse(a)).not.toThrow();
      expect(a.camera_id).toBe(`T07-C${c}-CAM1`);
      expect(a.media).toEqual({ kind: "image", url: `/coaches/coach-${c}.jpg` });
      expect(a.summary?.recommendation_en.length).toBeGreaterThan(0);
      const f = a.frames[0];
      expect(f.occupancy.people).toBeGreaterThan(0);
      expect(f.door_status.reduce((s, d) => s + d.free_seats_near, 0)).toBe(f.occupancy.seats_free);
    }
  });

  it("uploaded clips get a ~60-frame simulated timeline that validates", () => {
    for (const c of [1, 2, 3]) {
      const a = mockAnalysis({ camera_id: `T07-C${c}-CAM1`, train_id: "PNK-T07", coach_no: c, duration_ms: 30_000 });
      expect(a).toEqual(simulatedAnalysis({ camera_id: `T07-C${c}-CAM1`, train_id: "PNK-T07", coach_no: c, duration_ms: 30_000 }));
      expect(() => AnalysisResult.parse(a)).not.toThrow();
      expect(a.frames.length).toBe(60);
      expect(a.frames[10].detections.length).toBeGreaterThan(0);
      for (const f of a.frames) {
        for (const d of f.detections) for (const v of d.bbox) expect(v).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it("TrainSnapshot has 3 coaches × 4 doors and validates", () => {
    const s = simulateSnapshot("PNK-T07", Date.parse("2026-12-05T05:50:05Z"))!;
    expect(() => TrainSnapshot.parse(s)).not.toThrow();
    expect(s.coaches).toHaveLength(3);
    for (const c of s.coaches) {
      expect(c.doors).toHaveLength(4);
      expect(c.doors.reduce((a, d) => a + d.free_seats_near, 0)).toBe(c.seats_free);
    }
  });

  it("is deterministic across instances", () => {
    const now = 1_765_000_000_000;
    expect(simulateSnapshot("PNK-T09", now)).toEqual(simulateSnapshot("PNK-T09", now));
  });

  it("drops scripted alerts for coaches that have real camera readings", () => {
    const all = mockAlerts("PNK-T07", 0);
    expect(new Set(all.map((a) => a.coach_no))).toEqual(new Set([1, 2, 3]));
    const some = mockAlerts("PNK-T07", 0, [1, 2]);
    expect(some.length).toBeGreaterThan(0);
    expect(some.every((a) => a.coach_no === 3)).toBe(true);
    expect(mockAlerts("PNK-T07", 0, [1, 2, 3])).toEqual([]);
  });

  it("orders upcoming trains by ETA", () => {
    const u = upcomingTrains("CIVIL_COURT", "towards_maan", Date.now());
    expect(u).toHaveLength(2);
    expect(u[0].eta_seconds).toBeLessThanOrEqual(u[1].eta_seconds);
  });

  it("Insights mock validates", () => {
    const s = simulateSnapshot("PNK-T07")!;
    expect(() => Insights.parse(mockInsights(s))).not.toThrow();
  });
});
