"use client";
import { useState } from "react";
import { ChevronDown } from "lucide-react";
import type { Lang, RiderCoach } from "@/lib/schemas";
import { num, t } from "@/lib/i18n";
import { cn } from "@/lib/utils";

const BAR: Record<RiderCoach["level"], string> = {
  low: "bg-emerald-500",
  medium: "bg-amber-400",
  high: "bg-orange-500",
  crush: "bg-red-600",
};

export function CoachDetails({ coaches, lang, updatedAt }: { coaches: RiderCoach[]; lang: Lang; updatedAt: string }) {
  const [open, setOpen] = useState(false);
  const d = t(lang);
  const time = new Date(updatedAt).toLocaleTimeString(lang === "en" ? "en-IN" : `${lang}-IN`, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  return (
    <section className="rounded-3xl border border-black/[0.06] bg-white shadow-soft">
      <button
        type="button"
        aria-expanded={open}
        aria-controls="coach-details"
        onClick={() => setOpen((o) => !o)}
        className="flex min-h-[52px] w-full items-center justify-between px-4 text-base font-semibold"
      >
        {open ? d.hideDetails : d.details}
        <ChevronDown className={cn("h-5 w-5 transition-transform", open && "rotate-180")} aria-hidden />
      </button>
      {open && (
        <ul id="coach-details" className="divide-y border-t">
          {coaches.map((c) => (
            <li key={c.coach_no} className="px-4 py-3">
              <div className="flex items-center justify-between text-sm">
                <span className="font-semibold">{d.coach} {num(c.coach_no, lang)}</span>
                <span className="text-zinc-600">{d.levels[c.level]}</span>
              </div>
              <div className="mt-2 h-2.5 overflow-hidden rounded-full bg-zinc-100" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(c.load_pct)} aria-label={`${d.load} ${d.coach} ${c.coach_no}`}>
                <div className={cn("h-full rounded-full", BAR[c.level])} style={{ width: `${Math.min(100, c.load_pct)}%` }} />
              </div>
              <div className="mt-1.5 flex justify-between text-xs text-zinc-600 tabular">
                <span>{d.load}: {num(Math.round(c.load_pct), lang)}%</span>
                <span>{d.freeSeats}: {num(c.seats_free, lang)}</span>
                <span>{d.lastUpdated}: {time}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
