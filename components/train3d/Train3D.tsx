"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import type { SnapshotCoach } from "@/lib/schemas";
import { doorStatus, recommend } from "@/lib/recommend";
import { cn } from "@/lib/utils";
import { createTrainScene, type DoorStatus, type TrainScene, type TrainViewState } from "./scene";

export interface Train3DProps {
  coaches?: SnapshotCoach[];
  liveCoaches?: number[];
  activeCoach?: number | null;
  onSelectCoach?: (coachNo: number) => void;
  destination: string;
  stationName?: string;
  /** "Coach n" tags + "Front →" label (dashboard). */
  coachTags?: boolean;
  /** Hover tooltips and click-to-select. */
  interactive?: boolean;
  framing?: "full" | "hero";
  className?: string;
  /** Called once if WebGL isn't available, so the parent can show a 2D fallback. */
  onUnsupported?: () => void;
  /** Coach the control room sends riders to (overrides the automatic recommendation). */
  pinnedCoach?: number | null;
}

/** Static top-down line-art model of the train at the platform, with traffic-light door guidance. */
export function Train3D({
  coaches,
  liveCoaches,
  activeCoach = null,
  onSelectCoach,
  destination,
  stationName,
  coachTags = false,
  interactive = true,
  framing = "full",
  className,
  onUnsupported,
  pinnedCoach = null,
}: Train3DProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<TrainScene | null>(null);
  const selectRef = useRef(onSelectCoach);
  selectRef.current = onSelectCoach;
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    try {
      sceneRef.current = createTrainScene(host, {
        reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
        coachTags,
        interactive,
        framing,
        onSelect: (c) => selectRef.current?.(c),
      });
      setReady(true);
    } catch (e) {
      console.warn("[Train3D] WebGL unavailable:", e);
      setFailed(true);
      onUnsupported?.();
    }
    return () => {
      sceneRef.current?.dispose();
      sceneRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const state = useMemo<TrainViewState | null>(() => {
    if (!coaches?.length) return null;
    const rec = recommend(coaches, { coachNo: pinnedCoach });
    return {
      destination,
      stationName,
      activeCoach,
      recommended: rec ? { coach_no: rec.coach_no, door_index: rec.door_index, free_seats_near: rec.free_seats_near } : null,
      coaches: coaches.map((c) => ({
        coach_no: c.coach_no,
        level: c.level,
        load_pct: c.load_pct,
        seats_free: c.seats_free,
        seats_total: c.seats_total,
        people: c.people,
        live: !!liveCoaches?.includes(c.coach_no),
        doors: c.doors.map((d) => ({
          index: d.index,
          standing_near: d.standing_near,
          free_seats_near: d.free_seats_near,
          status: doorStatus(c, d, rec?.door_id) as DoorStatus,
        })),
      })),
    };
  }, [coaches, liveCoaches, activeCoach, destination, stationName, pinnedCoach]);

  useEffect(() => {
    if (state && ready) sceneRef.current?.update(state);
  }, [state, ready]);

  if (failed) return null;
  return (
    <div className={cn("relative", className)}>
      <div ref={hostRef} className={cn("absolute inset-0 transition-opacity duration-700", ready && state ? "opacity-100" : "opacity-0")} />
    </div>
  );
}
