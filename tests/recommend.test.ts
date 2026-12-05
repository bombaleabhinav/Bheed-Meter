import { describe, expect, it } from "vitest";
import { doorStates, isDoorCrowded, recommend } from "@/lib/recommend";
import type { SnapshotCoach } from "@/lib/schemas";

const coach = (coach_no: number, seats_free: number, load_pct: number, level: SnapshotCoach["level"], doors: Array<[number, number]>): SnapshotCoach => ({
  coach_no,
  people: 0,
  seats_total: 48,
  seats_free,
  load_pct,
  level,
  doors: doors.map(([standing_near, free_seats_near], i) => ({
    door_id: `C${coach_no}-D${i + 1}`,
    index: i + 1,
    standing_near,
    free_seats_near,
  })),
});

describe("recommend", () => {
  it("picks the coach with most free seats and its best door (spec sample)", () => {
    const coaches = [
      coach(1, 2, 88, "high", [[8, 0], [5, 1], [4, 1], [3, 0]]),
      coach(2, 12, 64, "medium", [[3, 1], [7, 0], [1, 5], [2, 2]]),
      coach(3, 0, 95, "crush", [[9, 0], [8, 0], [7, 0], [9, 0]]),
    ];
    const r = recommend(coaches)!;
    expect(r.coach_no).toBe(2);
    expect(r.door_id).toBe("C2-D3");
    expect(r.door_index).toBe(3);
    expect(r.free_seats_near).toBe(5);
    expect(r.reason.en).toContain("Coach 2");
  });

  it("the control room's coach overrides the automatic pick (best door inside it, pinned reason)", () => {
    const coaches = [
      coach(1, 2, 88, "high", [[8, 0], [5, 1], [4, 1], [3, 0]]),
      coach(2, 12, 64, "medium", [[3, 1], [7, 0], [1, 5], [2, 2]]),
      coach(3, 0, 95, "crush", [[9, 0], [8, 0], [7, 0], [9, 0]]),
    ];
    const r = recommend(coaches, { coachNo: 1 })!;
    expect(r.coach_no).toBe(1);
    expect(r.door_id).toBe("C1-D3"); // 1 free seat, fewer standing than D2
    expect(r.pinned).toBe(true);
    expect(r.reason.en).toContain("control room");
    expect(doorStates(coaches[0], r).find((d) => d.door_id === "C1-D3")?.status).toBe("recommended");
    expect(doorStates(coaches[1], r).every((d) => d.status !== "recommended")).toBe(true);
    // picking the automatic best is not "pinned"; unknown / null coach → automatic
    expect(recommend(coaches, { coachNo: 2 })).toEqual(recommend(coaches));
    expect(recommend(coaches, { coachNo: 9 })).toEqual(recommend(coaches));
    expect(recommend(coaches, { coachNo: null })).toEqual(recommend(coaches));
  });

  it("tie-breaks coaches on lowest load and doors on lowest standing", () => {
    const coaches = [
      coach(1, 6, 70, "high", [[1, 3], [1, 3], [0, 0], [0, 0]]),
      coach(2, 6, 55, "medium", [[4, 3], [2, 3], [0, 0], [0, 0]]),
    ];
    const r = recommend(coaches)!;
    expect(r.coach_no).toBe(2);
    expect(r.door_index).toBe(2);
  });

  it("returns null with no coaches", () => {
    expect(recommend([])).toBeNull();
  });
});

describe("crowded doors", () => {
  it("marks doors crowded on standing ≥ 6 or high/crush level", () => {
    expect(isDoorCrowded({ level: "medium" }, 6)).toBe(true);
    expect(isDoorCrowded({ level: "medium" }, 5)).toBe(false);
    expect(isDoorCrowded({ level: "crush" }, 0)).toBe(true);
    expect(isDoorCrowded({ level: "high" }, 0)).toBe(true);
  });

  it("labels recommended / crowded / normal", () => {
    const c = coach(2, 12, 64, "medium", [[3, 1], [7, 0], [1, 5], [2, 2]]);
    const states = doorStates(c, { door_id: "C2-D3" }).map((d) => d.status);
    expect(states).toEqual(["standing", "crowded", "recommended", "standing"]);
  });
});
