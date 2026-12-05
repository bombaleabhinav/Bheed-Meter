"use client";
import type { Lang } from "@/lib/schemas";
import { LANGS } from "@/lib/i18n";
import { cn } from "@/lib/utils";

export function LanguageSwitch({ lang, onChange, className }: { lang: Lang; onChange: (l: Lang) => void; className?: string }) {
  return (
    <div role="radiogroup" aria-label="Language" className={cn("inline-flex rounded-full bg-white p-1 shadow-soft ring-1 ring-black/[0.06]", className)}>
      {LANGS.map((l) => (
        <button
          key={l.code}
          type="button"
          role="radio"
          aria-checked={lang === l.code}
          onClick={() => onChange(l.code)}
          className={cn(
            "min-h-[36px] min-w-[44px] rounded-full px-3 text-sm font-semibold transition-colors",
            lang === l.code ? "bg-zinc-950 text-white shadow" : "text-zinc-600 hover:bg-zinc-100",
          )}
        >
          {l.label}
        </button>
      ))}
    </div>
  );
}
