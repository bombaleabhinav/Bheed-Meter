"use client";
import { ArrowUp } from "lucide-react";
import type { Lang, Level, RiderCoach } from "@/lib/schemas";
import { num, t } from "@/lib/i18n";
import { cn } from "@/lib/utils";

const TINT: Record<Level, string> = {
  low: "bg-emerald-50 border-emerald-300",
  medium: "bg-amber-50 border-amber-300",
  high: "bg-orange-100 border-orange-400",
  crush: "bg-red-100 border-red-400",
};
const LEVEL_TEXT: Record<Level, string> = {
  low: "text-emerald-800 bg-emerald-100",
  medium: "text-amber-900 bg-amber-100",
  high: "text-orange-900 bg-orange-200",
  crush: "text-red-900 bg-red-200",
};

export function TrainDiagram({
  trainId,
  coaches,
  platformSide,
  lang,
}: {
  trainId: string;
  coaches: RiderCoach[];
  platformSide: "left" | "right";
  lang: Lang;
}) {
  const d = t(lang);
  const right = platformSide === "right";

  return (
    <figure aria-label={d.trainDiagram(trainId)} className="relative mx-auto w-full max-w-[360px] overflow-hidden">
      <div className="mb-2 flex items-center justify-center gap-1 text-sm font-semibold text-zinc-600">
        <ArrowUp className="h-4 w-4" aria-hidden /> {d.front}
      </div>

      <div className={cn("flex items-stretch gap-3", right ? "flex-row" : "flex-row-reverse")}>
        {/* Coaches */}
        <ol className="flex flex-1 flex-col gap-3" aria-label={d.trainDiagram(trainId)}>
          {coaches.map((c) => (
            <li
              key={c.coach_no}
              aria-label={d.coachAria(c.coach_no, d.levels[c.level], c.seats_free)}
              className={cn(
                "relative flex h-[168px] flex-col items-center justify-center rounded-[28px] border-2 px-3 text-center shadow-sm",
                TINT[c.level],
                c.coach_no === 1 && "rounded-t-[56px]",
              )}
            >
              <span className="text-lg font-bold text-zinc-900">
                {d.coach} {num(c.coach_no, lang)}
              </span>
              <span className="mt-1 text-base text-zinc-800">
                {d.freeSeats}: <strong className="tabular text-xl">{num(c.seats_free, lang)}</strong>
              </span>
              <span className={cn("mt-2 rounded-full px-2.5 py-0.5 text-xs font-semibold", LEVEL_TEXT[c.level])}>
                {d.levels[c.level]} · {num(Math.round(c.load_pct), lang)}%
              </span>

              {/* Doors on the platform-side edge */}
              <ul
                className={cn(
                  "absolute top-0 flex h-full flex-col justify-evenly py-3",
                  right ? "-right-[7px] items-end" : "-left-[7px] items-start",
                )}
                aria-label={d.legend}
              >
                {c.doors.map((door) => {
                  const statusText =
                    door.status === "recommended" ? d.recommended : door.status === "crowded" ? d.crowded : d.standing;
                  return (
                    <li key={door.door_id} aria-label={d.doorAria(door.index, statusText)} className="relative flex items-center">
                      <span
                        className={cn(
                          "block rounded-full",
                          door.status === "recommended" && "h-9 w-[14px] animate-glow bg-green-500 ring-2 ring-white",
                          door.status === "crowded" && "h-6 w-[10px] bg-red-500 ring-2 ring-white",
                          door.status === "standing" && "h-6 w-[10px] bg-amber-400 ring-2 ring-white",
                        )}
                      />
                      {(
                        <span
                          className={cn(
                            "absolute flex flex-col whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px] font-bold leading-tight",
                            right ? "left-5 items-start" : "right-5 items-end",
                            door.status === "recommended" ? "bg-green-600 text-white" : door.status === "crowded" ? "bg-red-50 text-red-700" : "bg-amber-50 text-amber-800",
                          )}
                        >
                          <span>{door.status === "recommended" ? "✓ " : ""}{d.door} {num(door.index, lang)}</span>
                          <span className="text-[10px] font-semibold opacity-90">{statusText}</span>
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
            </li>
          ))}
        </ol>

        {/* Platform strip */}
        <div
          className="flex w-[92px] shrink-0 items-center justify-center rounded-lg border-2 border-dashed border-zinc-300 bg-zinc-50"
          aria-hidden
        >
          <span className="rotate-90 whitespace-nowrap text-xs font-semibold uppercase tracking-widest text-zinc-300">
            {d.platform}
          </span>
        </div>
      </div>

      <figcaption className="mt-3 flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-xs text-zinc-600">
        <span className="inline-flex items-center gap-1.5"><span className="h-3 w-2 rounded-full bg-green-500" /> {d.recommended}</span>
        <span className="inline-flex items-center gap-1.5"><span className="h-3 w-2 rounded-full bg-red-500" /> {d.crowded}</span>
        <span className="inline-flex items-center gap-1.5"><span className="h-3 w-2 rounded-full bg-amber-400" /> {d.standing}</span>
      </figcaption>
    </figure>
  );
}
