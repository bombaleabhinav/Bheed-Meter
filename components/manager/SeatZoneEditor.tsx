"use client";
import { useRef, useState } from "react";
import { DoorOpen, Armchair, Trash2, X } from "lucide-react";
import type { BBox, Door, SeatZone } from "@/lib/schemas";
import { cn } from "@/lib/utils";

export interface DrawnRect {
  id: number;
  kind: "seat" | "door";
  bbox: BBox;
  capacity: number;
}

const DEFAULT_ZONES: BBox[] = [
  [0.05, 0.55, 0.2, 0.35],
  [0.3, 0.55, 0.2, 0.35],
  [0.55, 0.55, 0.2, 0.35],
  [0.78, 0.55, 0.18, 0.35],
];
const DEFAULT_DOORS: BBox[] = [0.1, 0.35, 0.6, 0.85].map((x) => [x, 0.2, 0.06, 0.4] as BBox);

let nextId = 1;
export function defaultRects(): DrawnRect[] {
  return [
    ...DEFAULT_ZONES.map((bbox) => ({ id: nextId++, kind: "seat" as const, bbox, capacity: 6 })),
    ...DEFAULT_DOORS.map((bbox) => ({ id: nextId++, kind: "door" as const, bbox, capacity: 0 })),
  ];
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;
const cx = (b: BBox) => b[0] + b[2] / 2;

/** Turn drawn rectangles into normalized seat zones + doors (ordered left→right). Empty → use server defaults. */
export function buildLayout(rects: DrawnRect[], coachNo: number): { seat_zones?: SeatZone[]; doors?: Door[] } {
  const seats = rects.filter((r) => r.kind === "seat").sort((a, b) => a.bbox[0] - b.bbox[0]);
  const doorRects = rects.filter((r) => r.kind === "door").sort((a, b) => a.bbox[0] - b.bbox[0]);
  if (seats.length === 0 && doorRects.length === 0) return {};
  const p = `C${coachNo}`;
  const doors: Door[] = (doorRects.length ? doorRects.map((r) => r.bbox) : DEFAULT_DOORS).map((bbox, i) => ({
    door_id: `${p}-D${i + 1}`,
    index: i + 1,
    side: "right",
    bbox: bbox.map(r3) as BBox,
  }));
  const seat_zones: SeatZone[] = seats.map((r, i) => {
    const nearest = doors.reduce((best, d) => (Math.abs(cx(d.bbox) - cx(r.bbox)) < Math.abs(cx(best.bbox) - cx(r.bbox)) ? d : best));
    return { zone_id: `${p}-Z${i + 1}`, bbox: r.bbox.map(r3) as BBox, capacity: r.capacity, nearest_door_id: nearest.door_id };
  });
  return { doors, ...(seat_zones.length ? { seat_zones } : {}) };
}

interface Props {
  videoUrl: string | null;
  rects: DrawnRect[];
  onChange: (rects: DrawnRect[]) => void;
}

/** Shows the clip's first frame; drag to draw seat zones / doors as normalized boxes. */
export function SeatZoneEditor({ videoUrl, rects, onChange }: Props) {
  const areaRef = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState<"seat" | "door">("seat");
  const [aspect, setAspect] = useState(16 / 9);
  const [draft, setDraft] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);

  const norm = (e: React.PointerEvent) => {
    const r = areaRef.current!.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)),
      y: Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)),
    };
  };

  const finish = () => {
    if (!draft) return;
    const x = Math.min(draft.x0, draft.x1);
    const y = Math.min(draft.y0, draft.y1);
    const w = Math.abs(draft.x1 - draft.x0);
    const h = Math.abs(draft.y1 - draft.y0);
    setDraft(null);
    if (w < 0.02 || h < 0.02) return;
    onChange([...rects, { id: nextId++, kind: mode, bbox: [x, y, w, h], capacity: mode === "seat" ? 6 : 0 }]);
  };

  const ordered = (kind: "seat" | "door") => rects.filter((r) => r.kind === kind).sort((a, b) => a.bbox[0] - b.bbox[0]);
  const labelOf = (r: DrawnRect) => `${r.kind === "seat" ? "Z" : "D"}${ordered(r.kind).findIndex((o) => o.id === r.id) + 1}`;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted-foreground">Draw:</span>
        {(["seat", "door"] as const).map((m) => (
          <button
            key={m}
            type="button"
            onClick={() => setMode(m)}
            aria-pressed={mode === m}
            className={cn(
              "inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium",
              mode === m ? (m === "seat" ? "border-emerald-500 bg-emerald-50 text-emerald-700" : "border-brand-500 bg-brand-50 text-brand-700") : "border-zinc-200 text-zinc-600",
            )}
          >
            {m === "seat" ? <Armchair className="h-3.5 w-3.5" /> : <DoorOpen className="h-3.5 w-3.5" />}
            {m === "seat" ? "Seat zone" : "Door"}
          </button>
        ))}
        <span className="ml-auto flex gap-2">
          <button type="button" className="h-8 rounded-md border border-zinc-200 px-2.5 text-xs text-zinc-600 hover:bg-muted" onClick={() => onChange(defaultRects())}>
            Load defaults
          </button>
          <button type="button" className="inline-flex h-8 items-center gap-1 rounded-md border border-zinc-200 px-2.5 text-xs text-zinc-600 hover:bg-muted" onClick={() => onChange([])}>
            <Trash2 className="h-3.5 w-3.5" /> Clear
          </button>
        </span>
      </div>

      <div
        ref={areaRef}
        className="relative w-full cursor-crosshair touch-none select-none overflow-hidden rounded-md bg-black"
        style={{ aspectRatio: aspect }}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          const p = norm(e);
          setDraft({ x0: p.x, y0: p.y, x1: p.x, y1: p.y });
        }}
        onPointerMove={(e) => {
          if (!draft) return;
          const p = norm(e);
          setDraft((d) => (d ? { ...d, x1: p.x, y1: p.y } : d));
        }}
        onPointerUp={finish}
        onPointerCancel={() => setDraft(null)}
      >
        {videoUrl ? (
          <video
            src={videoUrl}
            muted
            playsInline
            preload="auto"
            className="pointer-events-none absolute inset-0 h-full w-full object-fill"
            onLoadedMetadata={(e) => {
              const v = e.currentTarget;
              if (v.videoWidth && v.videoHeight) setAspect(v.videoWidth / v.videoHeight);
              v.currentTime = Math.min(0.1, v.duration || 0);
            }}
          />
        ) : (
          <div className="absolute inset-0 flex items-center justify-center text-sm text-zinc-500">No video selected</div>
        )}

        {rects.map((r) => {
          const [x, y, w, h] = r.bbox;
          const seat = r.kind === "seat";
          return (
            <div
              key={r.id}
              className={cn("absolute border-2", seat ? "border-emerald-400 bg-emerald-400/20" : "border-brand-400 bg-brand-400/20")}
              style={{ left: `${x * 100}%`, top: `${y * 100}%`, width: `${w * 100}%`, height: `${h * 100}%` }}
            >
              <span className={cn("absolute left-0 top-0 px-1 text-[10px] font-bold text-black", seat ? "bg-emerald-400" : "bg-brand-400")}>{labelOf(r)}</span>
              <button
                type="button"
                aria-label={`Remove ${labelOf(r)}`}
                className="absolute right-0 top-0 flex h-5 w-5 items-center justify-center bg-black/70 text-white hover:bg-red-600"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => onChange(rects.filter((o) => o.id !== r.id))}
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          );
        })}

        {draft && (
          <div
            className={cn("pointer-events-none absolute border-2 border-dashed", mode === "seat" ? "border-emerald-300" : "border-brand-300")}
            style={{
              left: `${Math.min(draft.x0, draft.x1) * 100}%`,
              top: `${Math.min(draft.y0, draft.y1) * 100}%`,
              width: `${Math.abs(draft.x1 - draft.x0) * 100}%`,
              height: `${Math.abs(draft.y1 - draft.y0) * 100}%`,
            }}
          />
        )}
      </div>

      {ordered("seat").length > 0 && (
        <div className="flex flex-wrap gap-2">
          {ordered("seat").map((r) => (
            <label key={r.id} className="flex items-center gap-1.5 rounded-md border border-zinc-200 px-2 py-1 text-xs">
              <span className="font-semibold text-emerald-700">{labelOf(r)}</span> seats
              <input
                type="number"
                min={1}
                max={20}
                value={r.capacity}
                onChange={(e) => {
                  const capacity = Math.max(1, Math.min(20, Number(e.target.value) || 1));
                  onChange(rects.map((o) => (o.id === r.id ? { ...o, capacity } : o)));
                }}
                className="h-6 w-12 rounded border border-zinc-200 bg-background px-1 text-right"
              />
            </label>
          ))}
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        {ordered("seat").length} seat zone(s), {ordered("door").length} door(s). Boxes are saved as normalized 0–1 coordinates. Each seat zone is linked to the nearest door.
      </p>
    </div>
  );
}
