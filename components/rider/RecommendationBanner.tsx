"use client";
import { DoorOpen } from "lucide-react";
import type { Lang, Recommendation } from "@/lib/schemas";
import { num, t } from "@/lib/i18n";

export function RecommendationBanner({ rec, lang }: { rec: Recommendation; lang: Lang }) {
  const d = t(lang);
  return (
    <section aria-live="polite" className="rounded-3xl bg-emerald-700 p-5 text-white shadow-float">
      <div className="flex items-start gap-3">
        <div className="mt-0.5 rounded-xl bg-white/20 p-2">
          <DoorOpen className="h-6 w-6" aria-hidden />
        </div>
        <div className="min-w-0">
          <p className="text-lg leading-snug">
            {d.board} <strong className="text-2xl">{d.coach} {num(rec.coach_no, lang)}</strong>,{" "}
            <strong className="text-2xl">{d.door} {num(rec.door_index, lang)}</strong>
          </p>
          <p className="text-base text-green-50">— {d.aboutFree(rec.free_seats_near)}</p>
          <p className="mt-2 text-sm text-green-50/95">{rec.reason[lang]}</p>
        </div>
      </div>
    </section>
  );
}
