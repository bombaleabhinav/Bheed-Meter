"use client";
import type { AnalysisResult, Frame, SnapshotCoach } from "@/lib/schemas";
import { doorStatus } from "@/lib/recommend";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { ZONE_STROKE, coachColor, positionsAt, zoneStatusAt } from "./shared";

const VB_W = 400;
const VB_H = 124;
const BODY = { x: 8, y: 12, w: 384, h: 100 };
const DEFAULT_DOOR_X = [0.13, 0.38, 0.63, 0.88];
const DOOR_W = 0.06;

interface Props {
  coachNo: number;
  coach: SnapshotCoach | undefined;
  analysis: AnalysisResult | null;
  frameIndex: number;
  recommendedDoorId: string | null;
  active: boolean;
  live: boolean;
  onSelect: () => void;
}

/** Top-down coach map: people dots, seat-zone outlines on both long edges, door gaps. */
export function CoachMap({ coachNo, coach, analysis, frameIndex, recommendedDoorId, active, live, onSelect }: Props) {
  const frames: Frame[] = analysis?.frames ?? [];
  const idx = Math.max(0, Math.min(frameIndex, frames.length - 1));
  const positions = frames.length ? positionsAt(frames, idx) : [];
  const zoneStatus = new Map((frames.length ? zoneStatusAt(frames, idx) : []).map((z) => [z.zone_id, z]));

  const X = (x: number) => BODY.x + x * BODY.w;
  const Y = (y: number) => BODY.y + y * BODY.h;

  const doors = (coach?.doors ?? []).map((d) => {
    const geo = analysis?.doors.find((g) => g.index === d.index);
    const cx = geo ? geo.bbox[0] + geo.bbox[2] / 2 : (DEFAULT_DOOR_X[d.index - 1] ?? 0.5);
    const status =
      coach ? doorStatus(coach, d, recommendedDoorId) : "standing";
    return { ...d, cx, status } as const;
  });

  const label = coach
    ? `Coach ${coachNo}: load ${coach.load_pct}%, ${coach.seats_free} free seats, level ${coach.level}, ${positions.length} people tracked`
    : `Coach ${coachNo}: no data`;

  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={active}
      className={cn(
        "group flex w-full flex-col rounded-lg border bg-card p-3 text-left transition-colors hover:border-zinc-300",
        active && "border-brand-500/70 ring-1 ring-brand-500/40",
      )}
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="flex items-center gap-2 text-sm font-semibold">
          <span className="h-2.5 w-2.5 rounded-full" style={{ background: coachColor(coachNo) }} aria-hidden />
          Coach {coachNo}
          {coachNo === 1 && <span className="text-xs font-normal text-muted-foreground">· front</span>}
        </span>
        <span className="flex items-center gap-1.5">
          <span className={cn("rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide", live ? "bg-emerald-50 text-emerald-700" : "bg-zinc-100 text-zinc-500")}>
            {live ? "camera" : "simulated"}
          </span>
          {coach && <Badge variant={coach.level}>{coach.level}</Badge>}
        </span>
      </div>

      <svg viewBox={`0 0 ${VB_W} ${VB_H}`} className="w-full" role="img" aria-label={label}>
        <defs>
          <filter id={`glow-${coachNo}`} x="-50%" y="-200%" width="200%" height="500%">
            <feGaussianBlur stdDeviation="2.5" result="b" />
            <feMerge>
              <feMergeNode in="b" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>
        {/* body */}
        <rect x={BODY.x} y={BODY.y} width={BODY.w} height={BODY.h} rx={16} fill="#fafafa" stroke="#d4d4d8" strokeWidth={1.5} />
        <line x1={BODY.x + 14} x2={BODY.x + BODY.w - 14} y1={Y(0.5)} y2={Y(0.5)} stroke="#e4e4e7" strokeDasharray="4 6" />

        {/* seat zones along both long edges */}
        {(analysis?.seat_zones ?? []).map((z) => {
          const s = zoneStatus.get(z.zone_id)?.status ?? "partial";
          const x = X(z.bbox[0]);
          const w = z.bbox[2] * BODY.w;
          return (
            <g key={z.zone_id}>
              <rect x={x} y={Y(0.03)} width={w} height={BODY.h * 0.17} rx={3} fill={ZONE_STROKE[s]} fillOpacity={0.12} stroke={ZONE_STROKE[s]} strokeWidth={1.5} />
              <rect x={x} y={Y(0.8)} width={w} height={BODY.h * 0.17} rx={3} fill={ZONE_STROKE[s]} fillOpacity={0.12} stroke={ZONE_STROKE[s]} strokeWidth={1.5} />
            </g>
          );
        })}

        {/* doors: gaps on both long edges */}
        {doors.map((d) => {
          const color = d.status === "recommended" ? "#22c55e" : d.status === "crowded" ? "#ef4444" : "#f2c14e";
          const w = (d.status === "recommended" ? DOOR_W * 1.35 : DOOR_W) * BODY.w;
          const x = X(d.cx) - w / 2;
          const filter = d.status === "recommended" ? `url(#glow-${coachNo})` : undefined;
          return (
            <g key={d.door_id}>
              <rect x={x} y={BODY.y - 3} width={w} height={6} rx={2} fill={color} filter={filter} />
              <rect x={x} y={BODY.y + BODY.h - 3} width={w} height={6} rx={2} fill={color} filter={filter} />
              <text x={X(d.cx)} y={BODY.y - 5} textAnchor="middle" fontSize={9} fill={color} fontWeight={600}>
                D{d.index}
                {d.status === "recommended" ? " ✓" : d.status === "crowded" ? " !" : ""}
              </text>
            </g>
          );
        })}

        {/* people */}
        {positions.map((p) => (
          <circle key={p.id} cx={X(p.x)} cy={Y(p.y)} r={3.4} fill="#52525b" stroke="#ffffff" strokeWidth={0.8} />
        ))}
      </svg>

      <p className="mt-2 text-xs tabular text-muted-foreground">
        {coach ? (
          <>
            Load <span className="font-semibold text-foreground">{coach.load_pct}%</span> · {coach.seats_free} free seats · level:{" "}
            {coach.level}
          </>
        ) : (
          "No data"
        )}
      </p>
    </button>
  );
}
