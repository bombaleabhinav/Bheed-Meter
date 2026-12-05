"use client";
import { ShieldAlert } from "lucide-react";
import type { Alert } from "@/lib/schemas";
import { cn } from "@/lib/utils";
import { SEVERITY_CLASS, fmtMs, istClock } from "./shared";

const TYPE_LABEL: Record<string, string> = {
  unattended_bag: "Unattended bag",
  overcrowding: "Overcrowding",
  door_obstruction: "Door obstruction",
};

export function AlertsList({ alerts, onSelect }: { alerts: Alert[]; onSelect: (a: Alert) => void }) {
  if (alerts.length === 0) {
    return <p className="py-3 text-sm text-muted-foreground">No active alerts.</p>;
  }
  return (
    <ul className="scrollbar-thin max-h-56 space-y-1.5 overflow-y-auto pr-1">
      {alerts.map((a) => (
        <li key={`${a.camera_id}:${a.id}`}>
          <button
            type="button"
            onClick={() => onSelect(a)}
            className="flex w-full items-start gap-3 rounded-md border border-transparent bg-muted/60 px-3 py-2 text-left transition-colors hover:border-zinc-300 hover:bg-muted"
            title="Jump the live feed to this moment"
          >
            <span className={cn("mt-0.5 shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold uppercase", SEVERITY_CLASS[a.severity])}>
              {a.severity}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium leading-snug">{a.message}</span>
              <span className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-muted-foreground tabular">
                <span>Coach {a.coach_no}</span>
                <span>{TYPE_LABEL[a.type] ?? a.type.replace(/_/g, " ")}</span>
                <span>{istClock(a.at)}</span>
                <span className="inline-flex items-center gap-0.5 text-brand-600">
                  <ShieldAlert className="h-3 w-3" aria-hidden /> clip @ {fmtMs(a.t_ms)}
                </span>
              </span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
