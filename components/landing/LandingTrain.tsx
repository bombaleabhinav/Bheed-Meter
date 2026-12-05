"use client";
import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import useSWR from "swr";
import { DoorOpen } from "lucide-react";
import { RiderView, TrainSnapshot, type Level } from "@/lib/schemas";
import { DEMO_TICKET_ID, STATIONS, stationIndex, stationName } from "@/lib/mock/config";
import { cn } from "@/lib/utils";

const Train3D = dynamic(() => import("@/components/train3d/Train3D").then((m) => m.Train3D), { ssr: false });

// Tuple keys ("landing", url): the rider page caches the same URL with a different data shape.
const getJson =
  <T,>(schema: { parse: (v: unknown) => T }) =>
  async ([, url]: readonly [string, string]) => {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return schema.parse(await res.json());
  };

const LEVEL_CHIP: Record<Level, string> = {
  low: "bg-emerald-50 text-emerald-700",
  medium: "bg-amber-50 text-amber-700",
  high: "bg-orange-50 text-orange-700",
  crush: "bg-red-50 text-red-700",
};

/** Landing hero scene: the demo rider's next train, docked at their platform, plus a "Your train" card. */
export function LandingTrain() {
  const view = useSWR(["landing", `/api/track/${DEMO_TICKET_ID}`] as const, getJson(RiderView), { refreshInterval: 5000, keepPreviousData: true });
  const trainId = view.data?.next_train?.train_id;
  const snap = useSWR(trainId ? (["landing", `/api/trains/${trainId}`] as const) : null, getJson(TrainSnapshot), { refreshInterval: 5000, keepPreviousData: true });
  const [now, setNow] = useState(() => Date.now());
  const [fetchedAt, setFetchedAt] = useState(() => Date.now());
  useEffect(() => setFetchedAt(Date.now()), [view.data]);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const v = view.data;
  const train = v?.next_train;
  const etaS = train ? Math.max(0, train.eta_seconds - Math.floor((now - fetchedAt) / 1000)) : null;
  const dir = v?.ticket.direction;
  const idx = v ? stationIndex(v.station.id) : -1;
  const step = dir === "towards_pcmc" ? -1 : 1;
  const prev = idx >= 0 ? STATIONS[idx - step] : undefined;
  const next = idx >= 0 ? STATIONS[idx + step] : undefined;
  const rec = v?.recommendation;

  return (
    <div className="relative">
      <div className="relative h-[300px] sm:h-[380px] lg:h-[460px]">
        <div className="pointer-events-none absolute inset-x-0 top-10 mx-auto h-[70%] max-w-4xl rounded-full bg-white blur-3xl" aria-hidden />
        <Train3D
          className="absolute inset-0"
          coaches={snap.data?.coaches}
          destination={dir === "towards_pcmc" ? "PCMC" : "MAAN"}
          stationName={v?.station.name.en}
          framing="hero"
          interactive
        />
      </div>

      {/* Floating "Your train" card (like the reference's ride card) */}
      <aside
        aria-label="Your train"
        className="relative mx-auto mt-2 w-full max-w-[340px] animate-rise rounded-3xl border border-black/[0.06] bg-white/90 p-5 shadow-float backdrop-blur lg:absolute lg:bottom-[-96px] lg:right-[4%] lg:mt-0"
        style={{ animationDelay: "350ms" }}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">Your train</p>
            <p className="mt-0.5 font-semibold text-zinc-900">{v ? `${v.station.name.en} · Platform ${v.ticket.platform}` : "—"}</p>
          </div>
          {train && <span className={cn("rounded-full px-2.5 py-1 text-[11px] font-semibold capitalize", LEVEL_CHIP[train.level])}>{train.level}</span>}
        </div>

        <div className="mt-3 flex items-end gap-3">
          <p className="text-4xl font-semibold leading-none tracking-tight tabular text-zinc-950">
            {etaS === null ? "—" : etaS < 60 ? `${etaS}s` : Math.ceil(etaS / 60)}
            {etaS !== null && etaS >= 60 && <span className="ml-1 text-base font-medium text-zinc-400">min</span>}
          </p>
          <p className="pb-0.5 text-sm text-zinc-500">{train ? `${train.train_id} → ${dir === "towards_pcmc" ? "PCMC" : "Maan"}` : ""}</p>
        </div>

        {/* 3-step progress */}
        <div className="mt-4">
          <div className="relative flex items-center justify-between">
            <span className="absolute inset-x-1 top-1/2 h-[3px] -translate-y-1/2 rounded-full bg-zinc-200" aria-hidden />
            <span className="absolute left-1 top-1/2 h-[3px] w-1/2 -translate-y-1/2 rounded-full bg-zinc-900" aria-hidden />
            <span className="relative h-3 w-3 rounded-full bg-zinc-900" />
            <span className="relative h-4 w-4 rounded-full border-[3px] border-zinc-900 bg-white" />
            <span className="relative h-3 w-3 rounded-full border-2 border-zinc-300 bg-white" />
          </div>
          <div className="mt-1.5 flex justify-between text-[11px] text-zinc-500">
            <span className="w-1/3 truncate">{prev ? stationName(prev.id) : "—"}</span>
            <span className="w-1/3 truncate text-center font-semibold text-zinc-900">{v ? v.station.name.en : "—"}</span>
            <span className="w-1/3 truncate text-right">{next ? stationName(next.id) : "—"}</span>
          </div>
        </div>

        {rec && (
          <div className="mt-4 flex items-center gap-3 rounded-2xl bg-emerald-50 p-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-500 text-white">
              <DoorOpen className="h-5 w-5" aria-hidden />
            </span>
            <p className="text-sm leading-snug text-emerald-900">
              Board <strong>Coach {rec.coach_no}, Door {rec.door_index}</strong>
              <br />
              <span className="text-emerald-700">{rec.free_seats_near > 0 ? `${rec.free_seats_near} free seat${rec.free_seats_near === 1 ? "" : "s"} nearby` : "most room to stand"}</span>
            </p>
          </div>
        )}
      </aside>
    </div>
  );
}
