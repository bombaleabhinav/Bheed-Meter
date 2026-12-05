import { describe, expect, it } from "vitest";
import { nearestFrameIndex } from "@/components/manager/shared";
import { buildLayout, defaultRects } from "@/components/manager/SeatZoneEditor";

describe("nearestFrameIndex", () => {
  const frames = [0, 500, 1000, 1500].map((t_ms) => ({ t_ms }));
  it("picks the nearest t_ms", () => {
    expect(nearestFrameIndex(frames, 0)).toBe(0);
    expect(nearestFrameIndex(frames, 740)).toBe(1);
    expect(nearestFrameIndex(frames, 760)).toBe(2);
    expect(nearestFrameIndex(frames, 99_999)).toBe(3);
    expect(nearestFrameIndex(frames, -5)).toBe(0);
  });
  it("returns -1 for an empty timeline", () => {
    expect(nearestFrameIndex([], 100)).toBe(-1);
  });
});

describe("buildLayout (seat-zone editor)", () => {
  it("orders zones/doors left→right and links each zone to its nearest door", () => {
    const out = buildLayout(defaultRects().reverse(), 2);
    expect(out.doors?.map((d) => d.door_id)).toEqual(["C2-D1", "C2-D2", "C2-D3", "C2-D4"]);
    expect(out.seat_zones?.map((z) => z.zone_id)).toEqual(["C2-Z1", "C2-Z2", "C2-Z3", "C2-Z4"]);
    expect(out.seat_zones?.map((z) => z.nearest_door_id)).toEqual(["C2-D1", "C2-D2", "C2-D3", "C2-D4"]);
  });
  it("returns nothing when no boxes were drawn (server defaults apply)", () => {
    expect(buildLayout([], 1)).toEqual({});
  });
});
