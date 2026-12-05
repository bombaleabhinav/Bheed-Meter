import { describe, expect, it } from "vitest";
import { LiveState } from "@/lib/schemas";
import { mockLive, LIVE_INTERVAL_MS } from "@/lib/mock/live";
import { coachFromFrame, latestFrame, liveCoachValues, liveTrainId, readingOverridesLive } from "@/lib/live";
import { upcomingTrains } from "@/lib/mock/snapshot";
import { DEMO_TICKET } from "@/lib/mock/tickets";

const T0 = Date.parse("2026-12-05T16:14:00+05:30");

describe("live looping-video cascade (mock replay)", () => {
  it("follows the LiveState contract with a video + timeline per coach", () => {
    const s = mockLive(T0);
    expect(() => LiveState.parse(s)).not.toThrow();
    expect(s.coaches.map((c) => c.coach_no)).toEqual([1, 2, 3]);
    for (const c of s.coaches) {
      expect(c.video.url).toBe(`/live/coach-${c.coach_no}.mp4`);
      expect(c.analysis?.media).toEqual({ kind: "video", url: c.video.url });
      // one frame per mid-slot tick position in the loop, sorted
      const ts = c.analysis!.frames.map((f) => f.t_ms);
      expect(ts).toEqual([...ts].sort((a, b) => a - b));
      expect(ts.every((t) => t % LIVE_INTERVAL_MS === LIVE_INTERVAL_MS / 2)).toBe(true);
    }
  });

  it("ticks on the wall clock: the JSON updates every interval and stays put in between", () => {
    const a = mockLive(T0);
    const same = mockLive(T0 + 100);
    const next = mockLive(T0 + LIVE_INTERVAL_MS);
    expect(same.cycle).toBe(a.cycle);
    expect(same.updated_at).toBe(a.updated_at);
    expect(next.cycle).toBe(a.cycle + 1);
    expect(next.updated_at).not.toBe(a.updated_at);
    for (const c of a.coaches) {
      expect(c.latest!.t_ms).toBe(c.latest!.sampled_at_ms % c.video.duration_ms);
      expect(next.coaches[c.coach_no - 1].latest!.t_ms).toBe((c.latest!.t_ms + LIVE_INTERVAL_MS) % c.video.duration_ms);
    }
  });

  it("each coach's numbers change when its video cuts to the second scene", () => {
    const half = mockLive(T0).coaches[0].video.duration_ms / 2;
    const counts = (now: number) => mockLive(now).coaches.map((c) => latestFrame(c)!.occupancy.people);
    expect(counts(T0)).not.toEqual(counts(T0 + half));
    expect(counts(T0)).toEqual(counts(T0 + 2 * half)); // looping
  });

  it("maps the latest tick to snapshot values for every coach", () => {
    const s = mockLive(T0);
    const v = liveCoachValues(s);
    expect([...v.keys()]).toEqual([1, 2, 3]);
    for (const c of s.coaches) {
      const f = latestFrame(c)!;
      expect(f.t_ms).toBe(c.latest!.t_ms);
      expect(v.get(c.coach_no)).toEqual(coachFromFrame(c.analysis!, f));
      expect(v.get(c.coach_no)!.doors.map((d) => d.index)).toEqual(c.analysis!.doors.map((d) => d.index));
    }
  });
});

describe("live train + priority", () => {
  it("is attached to the train the demo rider is waiting for", () => {
    const next = upcomingTrains(DEMO_TICKET.station_id, DEMO_TICKET.direction, T0).find((u) => u.eta_seconds > 5);
    expect(liveTrainId(T0)).toBe(next?.train.train_id);
  });

  it("only a manager's own clip / camera beats the live loop", () => {
    expect(readingOverridesLive({ camera_id: "T07-C2-CAM1", coach_no: 2 }, "PNK-T07")).toBe(false); // demo still feed
    expect(readingOverridesLive({ camera_id: "LIVE-C2", coach_no: 2 }, "PNK-T07")).toBe(false);
    expect(readingOverridesLive({ camera_id: "T07-C2-MB3XK2", coach_no: 2 }, "PNK-T07")).toBe(true); // uploaded clip
  });
});
