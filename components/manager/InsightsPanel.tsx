"use client";
import { memo } from "react";
import { BrainCircuit, LineChart as LineChartIcon, MessageSquareText, ShieldAlert } from "lucide-react";
import type { Alert, Insights, TrainSnapshot } from "@/lib/schemas";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { AlertsList } from "./AlertsList";
import { ForecastChart } from "./ForecastChart";
import { ChatBox } from "./ChatBox";
import { coachColor, istClock } from "./shared";

interface Props {
  trainId: string;
  insights: Insights | undefined;
  snapshot: TrainSnapshot | undefined;
  error: boolean;
  onAlert: (a: Alert) => void;
}

function SourceTag({ source }: { source?: "gemini" | "mock" }) {
  if (!source) return null;
  return (
    <span className="ml-auto rounded bg-zinc-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-zinc-500">
      {source === "gemini" ? "Gemini" : "Mock"}
    </span>
  );
}

export const InsightsPanel = memo(function InsightsPanel({ trainId, insights, snapshot, error, onAlert }: Props) {
  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader>
          <CardTitle>
            <BrainCircuit className="h-4 w-4 text-brand-600" aria-hidden /> Gemini summary
            <SourceTag source={insights?.source} />
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          {!insights ? (
            error ? (
              <p className="text-sm text-red-600">Insights unavailable — retrying…</p>
            ) : (
              <>
                <Skeleton className="h-4 w-full" />
                <Skeleton className="h-4 w-11/12" />
                <Skeleton className="h-4 w-10/12" />
              </>
            )
          ) : (
            <>
              {insights.summaries.map((s) => (
                <p key={s.coach_no} className="flex gap-2 text-sm leading-snug">
                  <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full" style={{ background: coachColor(s.coach_no) }} aria-hidden />
                  <span>{s.text}</span>
                </p>
              ))}
              <p className="text-[11px] text-muted-foreground">Generated {istClock(insights.generated_at)} IST</p>
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>
            <ShieldAlert className="h-4 w-4 text-red-500" aria-hidden /> Safety alerts
            {insights && <span className="ml-auto text-xs font-normal text-muted-foreground">{insights.alerts.length} active · click to jump</span>}
          </CardTitle>
        </CardHeader>
        <CardContent>{insights ? <AlertsList alerts={insights.alerts} onSelect={onAlert} /> : <Skeleton className="h-16 w-full" />}</CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>
            <LineChartIcon className="h-4 w-4 text-brand-600" aria-hidden /> Forecasting
            <span className="ml-auto text-xs font-normal text-muted-foreground">load % at next stations</span>
          </CardTitle>
        </CardHeader>
        <CardContent>{insights ? <ForecastChart forecast={insights.forecast} snapshot={snapshot} /> : <Skeleton className="h-48 w-full" />}</CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>
            <MessageSquareText className="h-4 w-4 text-brand-600" aria-hidden /> Ask the feed
          </CardTitle>
        </CardHeader>
        <CardContent>
          <ChatBox key={trainId} trainId={trainId} />
        </CardContent>
      </Card>
    </div>
  );
});
