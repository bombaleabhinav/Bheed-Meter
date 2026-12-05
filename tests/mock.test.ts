import { describe, expect, it } from "vitest";
import { AnalysisResult, TrainSnapshot } from "@/lib/schemas";
import { mockAnalysis } from "@/lib/mock/analysis";
import { simulateSnapshot, upcomingTrains } from "@/lib/mock/snapshot";
import { mockInsights } from "@/lib/mock/insights";
import { Insights } from "@/lib/schemas";

describe("mock data follows the JSON contracts", () => {
  it("AnalysisResult has ~60 frames per coach and validates", () => {
    for (const c of [1, 2, 3]) {
      const a = mockAnalysis({ camera_id: `T07-C${c}-CAM1`, train_id: "PNK-T07", coach_no: c });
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
