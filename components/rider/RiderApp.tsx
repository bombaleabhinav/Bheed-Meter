"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import useSWR from "swr";
import { AlertTriangle, Info, Menu, RefreshCw, ShieldCheck, TrainFront, WifiOff, X } from "lucide-react";
import { RiderView, type Lang } from "@/lib/schemas";
import { LINE } from "@/lib/mock/config";
import { LANGS, num, t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { Skeleton } from "@/components/ui/skeleton";
import { TrainDiagram } from "./TrainDiagram";
import { RecommendationBanner } from "./RecommendationBanner";
import { CoachDetails } from "./CoachDetails";
import { LanguageSwitch } from "./LanguageSwitch";

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function fetchView(url: string) {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new HttpError(res.status, `HTTP ${res.status}`);
  const parsed = RiderView.safeParse(await res.json());
  if (!parsed.success) throw new HttpError(502, "Invalid data");
  return { view: parsed.data, fetchedAt: Date.now() };
}

const LEVEL_BADGE = {
  low: "bg-emerald-100 text-emerald-800",
  medium: "bg-amber-100 text-amber-900",
  high: "bg-orange-200 text-orange-900",
  crush: "bg-red-200 text-red-900",
} as const;

const LANG_KEY = "bm.lang";

export function RiderApp({ ticketId }: { ticketId: string }) {
  const { data, error, isLoading, mutate } = useSWR(`/api/track/${encodeURIComponent(ticketId)}`, fetchView, {
    // Short interval so the page follows a clip playing in the control room (live per-frame readings).
    refreshInterval: 2500,
    revalidateOnFocus: true,
    keepPreviousData: true,
    shouldRetryOnError: (err: unknown) => !(err instanceof HttpError && err.status === 404),
    errorRetryInterval: 5000,
  });

  const [langOverride, setLangOverride] = useState<Lang | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [online, setOnline] = useState(true);

  useEffect(() => {
    try {
      const saved = localStorage.getItem(LANG_KEY);
      if (saved === "en" || saved === "mr" || saved === "hi") setLangOverride(saved);
    } catch {
      /* storage unavailable */
    }
    setOnline(navigator.onLine);
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
      clearInterval(id);
    };
  }, []);

  const view = data?.view;
  const lang: Lang = langOverride ?? view?.ticket.language ?? "en";
  const d = t(lang);

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  const setLang = (l: Lang) => {
    setLangOverride(l);
    try {
      localStorage.setItem(LANG_KEY, l);
    } catch {
      /* ignore */
    }
  };

  // Live ETA countdown between polls; when the train departs, refetch to roll over.
  const etaLeft = useMemo(() => {
    if (!data?.view.next_train) return null;
    return Math.max(0, data.view.next_train.eta_seconds - Math.floor((now - data.fetchedAt) / 1000));
  }, [data, now]);
  const rolledRef = useRef<string | null>(null);
  useEffect(() => {
    if (etaLeft === 0 && view?.next_train && rolledRef.current !== view.next_train.train_id) {
      rolledRef.current = view.next_train.train_id;
      const id = setTimeout(() => void mutate(), 6000);
      return () => clearTimeout(id);
    }
  }, [etaLeft, view, mutate]);

  const updatedAgo = view ? Math.max(0, Math.floor((now - Date.parse(view.updated_at)) / 1000)) : 0;
  const stale = !!error && !!view;
  const notFound = error instanceof HttpError && error.status === 404;

  /* ----------------------------- states ----------------------------- */

  if (notFound) {
    return (
      <Shell lang={lang} onLang={setLang}>
        <StateCard icon={<AlertTriangle className="h-8 w-8 text-amber-600" />} title={d.invalidTicket} body={d.invalidTicketBody} />
      </Shell>
    );
  }

  if (!view) {
    return (
      <Shell lang={lang} onLang={setLang}>
        {error ? (
          <StateCard
            icon={online ? <AlertTriangle className="h-8 w-8 text-amber-600" /> : <WifiOff className="h-8 w-8 text-zinc-500" />}
            title={online ? d.stale : d.offline}
            body=""
            action={<button className="min-h-[44px] rounded-full bg-zinc-950 px-6 font-semibold text-white shadow-pill" onClick={() => void mutate()}>{d.retry}</button>}
          />
        ) : (
          <LoadingSkeleton />
        )}
        {isLoading && <span className="sr-only">Loading…</span>}
      </Shell>
    );
  }

  const station = view.station;
  const train = view.next_train;
  const etaMin = etaLeft === null ? 0 : Math.ceil(etaLeft / 60);

  return (
    <Shell
      lang={lang}
      onLang={setLang}
      header={
        <div className="mt-3">
          <h1 className="text-[28px] font-semibold leading-tight tracking-tight">{station.name[lang]}</h1>
          <p className="mt-1 text-sm text-zinc-500">
            {d.platform} {num(view.ticket.platform, lang)} · {LINE.termini[view.ticket.direction][lang]}
          </p>
        </div>
      }
    >
      {(stale || !online) && (
        <div role="status" className="flex items-center gap-2 rounded-xl bg-amber-100 px-3 py-2 text-sm font-medium text-amber-900">
          {online ? <AlertTriangle className="h-4 w-4 shrink-0" /> : <WifiOff className="h-4 w-4 shrink-0" />}
          {online ? d.stale : d.offline}
        </div>
      )}

      {!train ? (
        <StateCard icon={<TrainFront className="h-8 w-8 text-zinc-500" />} title={d.noTrain} body={d.noTrainBody} />
      ) : (
        <>
          {/* Next train card */}
          <section className="rounded-3xl border border-black/[0.06] bg-white shadow-soft p-4" aria-live="polite">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-zinc-500">{d.nextTrain}</p>
                <p className="mt-0.5 flex items-center gap-2 text-lg font-bold">
                  <TrainFront className="h-5 w-5 text-brand-600" aria-hidden /> {train.train_id}
                </p>
              </div>
              <span className={cn("rounded-full px-3 py-1 text-sm font-semibold", LEVEL_BADGE[train.level])}>
                {d.levels[train.level]}
              </span>
            </div>
            <p className="mt-3 text-3xl font-extrabold tabular text-zinc-900">
              {etaLeft !== null && etaLeft < 60 && etaLeft > 0 ? d.arrivingSec(etaLeft) : d.arrivingIn(etaMin)}
            </p>
            <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-sm text-zinc-500">
              <span className="inline-flex items-center gap-1">
                <RefreshCw className="h-3.5 w-3.5" aria-hidden /> {d.updatedAgo(updatedAgo)}
              </span>
              {view.following_train && (
                <span>{d.thenTrain(view.following_train.train_id, Math.ceil((view.following_train.eta_seconds - Math.floor((now - data!.fetchedAt) / 1000)) / 60))}</span>
              )}
            </div>
          </section>

          {view.recommendation && <RecommendationBanner rec={view.recommendation} lang={lang} />}

          <section className="rounded-3xl border border-black/[0.06] bg-white shadow-soft px-3 py-4">
            <TrainDiagram trainId={train.train_id} coaches={train.coaches} platformSide={station.platform_side} lang={lang} />
          </section>

          <CoachDetails coaches={train.coaches} lang={lang} updatedAt={view.updated_at} />
        </>
      )}

      <p className="pb-20 text-center text-xs text-zinc-500">
        {d.ticket}: {view.ticket.ticket_id}
      </p>

      {/* Menu button */}
      <button
        type="button"
        aria-label={d.menu}
        aria-expanded={menuOpen}
        onClick={() => setMenuOpen(true)}
        className="fixed bottom-5 right-5 z-30 flex h-14 w-14 items-center justify-center rounded-full bg-zinc-950 text-white shadow-pill"
      >
        <Menu className="h-6 w-6" />
      </button>

      {menuOpen && (
        <div className="fixed inset-0 z-40 flex items-end bg-black/40" onClick={() => setMenuOpen(false)}>
          <div
            role="dialog"
            aria-modal="true"
            aria-label={d.menu}
            className="mx-auto w-full max-w-[480px] rounded-t-3xl bg-white p-5 pb-8 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold">{d.menu}</h2>
              <button aria-label={d.close} className="flex h-11 w-11 items-center justify-center rounded-full hover:bg-zinc-100" onClick={() => setMenuOpen(false)}>
                <X className="h-5 w-5" />
              </button>
            </div>
            <h3 className="mt-3 text-sm font-semibold text-zinc-500">{d.language}</h3>
            <div className="mt-2 grid grid-cols-3 gap-2">
              {LANGS.map((l) => (
                <button
                  key={l.code}
                  onClick={() => setLang(l.code)}
                  aria-pressed={lang === l.code}
                  className={cn(
                    "min-h-[48px] rounded-xl border text-base font-semibold",
                    lang === l.code ? "border-brand-600 bg-brand-50 text-brand-700" : "border-zinc-200",
                  )}
                >
                  {l.label}
                </button>
              ))}
            </div>
            <div className="mt-5 space-y-4">
              <div className="flex gap-3">
                <Info className="mt-0.5 h-5 w-5 shrink-0 text-brand-600" aria-hidden />
                <div>
                  <h3 className="font-semibold">{d.howItWorks}</h3>
                  <p className="text-sm text-zinc-600">{d.howItWorksBody}</p>
                </div>
              </div>
              <div className="flex gap-3">
                <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-green-600" aria-hidden />
                <div>
                  <h3 className="font-semibold">{d.privacy}</h3>
                  <p className="text-sm text-zinc-600">{d.privacyBody}</p>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </Shell>
  );
}

function Shell({ children, lang, onLang, header }: { children: React.ReactNode; lang: Lang; onLang: (l: Lang) => void; header?: React.ReactNode }) {
  return (
    <div className="min-h-screen overflow-x-hidden bg-background text-zinc-900">
      <header className="px-4 pb-6 pt-4 text-zinc-950">
        <div className="mx-auto max-w-[480px]">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-2 text-base font-bold">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/icon.svg" alt="" className="h-7 w-7 rounded-lg" /> BheedMeter
            </span>
            <LanguageSwitch lang={lang} onChange={onLang} />
          </div>
          {header}
        </div>
      </header>
      <main className="mx-auto flex max-w-[480px] flex-col gap-3 px-3">{children}</main>
    </div>
  );
}

function StateCard({ icon, title, body, action }: { icon: React.ReactNode; title: string; body: string; action?: React.ReactNode }) {
  return (
    <section className="flex flex-col items-center gap-3 rounded-3xl border border-black/[0.06] bg-white shadow-soft px-6 py-10 text-center">
      {icon}
      <h2 className="text-xl font-bold">{title}</h2>
      {body && <p className="text-zinc-600">{body}</p>}
      {action}
    </section>
  );
}

function LoadingSkeleton() {
  return (
    <div className="flex flex-col gap-3" aria-busy="true">
      <Skeleton className="h-36 rounded-2xl bg-zinc-200" />
      <Skeleton className="h-24 rounded-2xl bg-zinc-200" />
      <Skeleton className="h-[560px] rounded-2xl bg-zinc-200" />
    </div>
  );
}
