"use client";
import Link from "next/link";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import useSWR from "swr";
import { z } from "zod";
import { AlertTriangle, Camera as CameraIcon, Clock, Cpu, Database, LogOut, Plus, RefreshCw, Sparkles, TrainFront, Video } from "lucide-react";
import { AnalysisResult, Insights, TrainSnapshot, type Alert } from "@/lib/schemas";
import { DEFAULT_TRAIN_ID, LINE, TRAINS, TRAIN_CONFIG, stationName } from "@/lib/mock/config";
import { recommend } from "@/lib/recommend";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { VideoOverlay } from "./VideoOverlay";
import { CoachMap } from "./CoachMap";
import { InsightsPanel } from "./InsightsPanel";
import { AddCameraDialog, type AddedCamera } from "./AddCameraDialog";

// three.js is ~600 kB — load it only on the client, after the dashboard shell.
const Train3D = dynamic(() => import("@/components/train3d/Train3D").then((m) => m.Train3D), {
  ssr: false,
  loading: () => <div className="absolute inset-0 animate-pulse bg-white/[0.02]" />,
});
import {
  LEVEL_TEXT,
  coachColor,
  defaultCameraId,
  feedKey,
  getJson,
  nearestFrameIndex,
  postJson,
  timelineDuration,
  type Feed,
} from "./shared";

const COACHES = Array.from({ length: TRAIN_CONFIG.coaches }, (_, i) => i + 1);

const Health = z.object({ inference: z.string(), gemini: z.string(), storage: z.string() });
const Session = z.object({
  method: z.enum(["google", "passcode"]).nullable(),
  email: z.string().nullable().optional(),
  name: z.string().nullable().optional(),
  avatar_url: z.string().nullable().optional(),
});

export function Dashboard() {
  const [trainId, setTrainId] = useState(DEFAULT_TRAIN_ID);
  const [activeCoach, setActiveCoach] = useState(1);
  const [activeIdx, setActiveIdx] = useState(-1);
  const [feeds, setFeeds] = useState<Record<string, Feed>>({});
  const [seek, setSeek] = useState<{ coach: number; ms: number; nonce: number } | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  /* --------------------------- polling data --------------------------- */
  const snap = useSWR(`/api/trains/${trainId}`, (u: string) => getJson(u, TrainSnapshot), {
    refreshInterval: 2000,
    keepPreviousData: true,
  });
  const insights = useSWR(`/api/insights/${trainId}`, (u: string) => getJson(u, Insights), {
    refreshInterval: 10_000,
    keepPreviousData: true,
  });
  const health = useSWR("/api/health", (u: string) => getJson(u, Health), { revalidateOnFocus: false });
  const session = useSWR("/api/auth", (u: string) => getJson(u, Session), { revalidateOnFocus: false });

  const snapshot = snap.data?.train_id === trainId ? snap.data : undefined;
  const ins = insights.data?.train_id === trainId ? insights.data : undefined;

  /* ------------------ demo feeds: one mock timeline per coach ------------------ */
  const requested = useRef(new Set<string>());
  useEffect(() => {
    for (const c of COACHES) {
      const key = feedKey(trainId, c);
      if (requested.current.has(key)) continue;
      requested.current.add(key);
      const camera_id = defaultCameraId(trainId, c);
      setFeeds((f) => ({
        ...f,
        [key]: {
          ...(f[key] ?? { coach_no: c, camera_id, camera_name: `${camera_id} (demo)`, source: "demo", videoUrl: null, analysis: null }),
          status: "loading",
          error: undefined,
        },
      }));
      postJson("/api/analyze", { camera_id, train_id: trainId, coach_no: c }, AnalysisResult)
        .then(({ data, res }) =>
          setFeeds((f) => {
            const cur = f[key];
            if (!cur || cur.source === "upload") return f;
            return {
              ...f,
              [key]: { ...cur, analysis: data, status: "ready", analysisSource: res.headers.get("x-bm-source") === "inference" ? "inference" : "mock" },
            };
          }),
        )
        .catch((e: unknown) => {
          requested.current.delete(key);
          setFeeds((f) => (f[key] ? { ...f, [key]: { ...f[key], status: "error", error: e instanceof Error ? e.message : "failed" } } : f));
        });
    }
  }, [trainId, reloadTick]);

  // Revoke local clip URLs on unmount.
  const feedsRef = useRef(feeds);
  feedsRef.current = feeds;
  useEffect(
    () => () => {
      for (const f of Object.values(feedsRef.current)) if (f.videoUrl) URL.revokeObjectURL(f.videoUrl);
    },
    [],
  );

  const feed = feeds[feedKey(trainId, activeCoach)];
  const frame = feed?.analysis && activeIdx >= 0 ? feed.analysis.frames[Math.min(activeIdx, feed.analysis.frames.length - 1)] : undefined;
  const rec = useMemo(() => (snapshot ? recommend(snapshot.coaches) : null), [snapshot]);

  /* ------------------------------ actions ------------------------------ */
  const selectCoach = useCallback((c: number) => {
    setActiveCoach(c);
    setActiveIdx(-1);
    setSeek(null);
  }, []);

  const onAlert = useCallback((a: Alert) => {
    setActiveCoach(a.coach_no);
    setSeek({ coach: a.coach_no, ms: a.t_ms, nonce: Date.now() });
  }, []);

  const onAdded = useCallback(
    (r: AddedCamera) => {
      const key = feedKey(r.camera.train_id, r.camera.coach_no);
      setFeeds((f) => {
        const prev = f[key];
        if (r.analysis && r.videoUrl) {
          if (prev?.videoUrl && prev.videoUrl !== r.videoUrl) URL.revokeObjectURL(prev.videoUrl);
          return {
            ...f,
            [key]: {
              coach_no: r.camera.coach_no,
              camera_id: r.camera.camera_id,
              camera_name: r.camera.name,
              source: "upload",
              status: "ready",
              analysis: r.analysis,
              videoUrl: r.videoUrl,
              analysisSource: r.analysisSource,
            },
          };
        }
        // RTSP: keep showing the simulated timeline, but label the registered camera.
        return {
          ...f,
          [key]: {
            ...(prev ?? { coach_no: r.camera.coach_no, status: "loading", analysis: null, videoUrl: null }),
            camera_id: r.camera.camera_id,
            camera_name: r.camera.name,
            source: "rtsp",
            rtspUrl: r.camera.rtsp_url,
          } as Feed,
        };
      });
      if (r.analysis) {
        setTrainId(r.camera.train_id);
        selectCoach(r.camera.coach_no);
        setNotice(
          r.note
            ? `Analyzed with mock inference (${r.note}).`
            : `Analysis ready for ${r.camera.name} (${r.analysisSource === "inference" ? "inference server" : "mock inference"}).`,
        );
        void snap.mutate();
        void insights.mutate();
      }
    },
    [selectCoach, snap, insights],
  );

  const logout = async () => {
    await fetch("/api/auth", { method: "DELETE" }).catch(() => undefined);
    // The static demo build (artifact/) routes in-page instead of navigating to a server route.
    const nav = (window as unknown as { __BM_NAVIGATE__?: (path: string) => void }).__BM_NAVIGATE__;
    if (nav) nav("/manager/login");
    else window.location.href = "/manager/login";
  };

  /* ------------------------------- render ------------------------------- */
  return (
    <div className="min-h-screen bg-background text-foreground">
      <TopBar
        trainId={trainId}
        onTrain={(t) => {
          setTrainId(t);
          setActiveIdx(-1);
          setSeek(null);
        }}
        snapshot={snapshot}
        health={health.data}
        session={session.data}
        onAdd={() => setAddOpen(true)}
        onLogout={logout}
      />

      <main className="mx-auto grid max-w-[1680px] gap-4 p-4 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        {/* Live feed */}
        <Card className="self-start">
          <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 space-y-0">
            <CardTitle className="text-base">
              <Video className="h-4 w-4 text-brand-600" aria-hidden /> Live feed
            </CardTitle>
            <Tabs value={String(activeCoach)} onValueChange={(v) => selectCoach(Number(v))}>
              <TabsList>
                {COACHES.map((c) => {
                  const f = feeds[feedKey(trainId, c)];
                  return (
                    <TabsTrigger key={c} value={String(c)}>
                      <span className="h-2 w-2 rounded-full" style={{ background: coachColor(c) }} aria-hidden />
                      Coach {c}
                      {f?.source === "upload" && <CameraIcon className="h-3 w-3 text-emerald-600" aria-label="uploaded clip" />}
                    </TabsTrigger>
                  );
                })}
              </TabsList>
            </Tabs>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              <span className="font-medium text-foreground">{feed?.camera_name ?? defaultCameraId(trainId, activeCoach)}</span>
              <span>
                {feed?.source === "upload"
                  ? "Local clip · plays only in this browser, never stored"
                  : feed?.source === "rtsp"
                    ? "RTSP camera"
                    : "Demo camera · simulated interior"}
              </span>
              {feed?.analysisSource && <span>results: {feed.analysisSource === "inference" ? "inference server" : "mock inference"}</span>}
            </div>

            {feed?.source === "rtsp" && (
              <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                <strong>Connector required — handled by on-prem connector.</strong> RTSP source <code className="break-all">{feed.rtspUrl}</code> is
                registered; the overlay below is simulated until the connector streams results.
              </div>
            )}

            {feed?.status === "error" && !feed.analysis ? (
              <div className="flex aspect-video flex-col items-center justify-center gap-3 rounded-md bg-black text-sm text-zinc-600">
                <AlertTriangle className="h-6 w-6 text-amber-500" aria-hidden />
                Couldn’t load analysis ({feed.error}).
                <Button size="sm" variant="outline" onClick={() => setReloadTick((n) => n + 1)}>
                  <RefreshCw /> Retry
                </Button>
              </div>
            ) : (
              <VideoOverlay
                key={`${trainId}:${activeCoach}:${feed?.videoUrl ?? "demo"}`}
                analysis={feed?.analysis ?? null}
                videoUrl={feed?.videoUrl ?? null}
                seek={seek && seek.coach === activeCoach ? seek : null}
                onFrame={setActiveIdx}
                label={feed?.camera_id}
              />
            )}

            <Chips frame={frame} analysis={feed?.analysis ?? null} index={activeIdx} />
            <Legend />
          </CardContent>
        </Card>

        <InsightsPanel trainId={trainId} insights={ins} snapshot={snapshot} error={!!insights.error} onAlert={onAlert} />

        {/* 3D train */}
        <section className="xl:col-span-2" aria-label="Train occupancy">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-sm font-semibold">
              <TrainFront className="h-4 w-4 text-brand-600" aria-hidden /> Train occupancy · live 3D
            </h2>
            <p className="text-xs text-muted-foreground">
              {rec ? (
                <>
                  Rider recommendation: <span className="font-semibold text-emerald-600">Coach {rec.coach_no}, Door {rec.door_index}</span> ·{" "}
                  {rec.free_seats_near} free seats nearby
                </>
              ) : (
                "—"
              )}
            </p>
          </div>
          <TrainPanel trainId={trainId} feeds={feeds} snapshot={snapshot} activeCoach={activeCoach} activeIdx={activeIdx} onSelect={selectCoach} />
        </section>
      </main>

      {notice && (
        <div role="status" className="fixed bottom-4 left-1/2 z-40 flex -translate-x-1/2 items-center gap-3 rounded-full border border-black/[0.06] bg-white px-5 py-2.5 text-sm shadow-float">
          {notice}
          <button className="text-xs text-zinc-500 hover:text-zinc-950" onClick={() => setNotice(null)}>
            Dismiss
          </button>
        </div>
      )}

      <AddCameraDialog open={addOpen} onOpenChange={setAddOpen} defaultTrainId={trainId} defaultCoach={activeCoach} onAdded={onAdded} />
    </div>
  );
}

/* ------------------------------------------------------------------ */

function TopBar({
  trainId,
  onTrain,
  snapshot,
  health,
  session,
  onAdd,
  onLogout,
}: {
  trainId: string;
  onTrain: (t: string) => void;
  snapshot?: TrainSnapshot;
  health?: z.infer<typeof Health>;
  session?: z.infer<typeof Session>;
  onAdd: () => void;
  onLogout: () => void;
}) {
  const [clock, setClock] = useState<string | null>(null);
  useEffect(() => {
    const fmt = () => new Date().toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour12: false });
    setClock(fmt());
    const id = setInterval(() => setClock(fmt()), 1000);
    return () => clearInterval(id);
  }, []);

  const sel = "h-9 rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

  return (
    <header className="sticky top-0 z-30 border-b bg-background/90 backdrop-blur">
      <div className="mx-auto flex max-w-[1680px] flex-wrap items-center gap-3 px-4 py-2.5">
        <Link href="/" className="flex items-center gap-2 font-bold">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/icon.svg" alt="" className="h-7 w-7 rounded-md" /> BheedMeter
          <span className="hidden rounded bg-brand-50 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-brand-600 sm:inline">Control room</span>
        </Link>

        <div className="ml-2 flex items-center gap-2">
          <label className="sr-only" htmlFor="line-sel">
            Line
          </label>
          <select id="line-sel" className={sel} disabled value="pink">
            <option value="pink">{LINE.name.en}</option>
          </select>
          <label className="sr-only" htmlFor="train-sel">
            Train
          </label>
          <select id="train-sel" className={sel} value={trainId} onChange={(e) => onTrain(e.target.value)}>
            {TRAINS.map((t) => (
              <option key={t.train_id} value={t.train_id}>
                {t.train_id} · {LINE.termini[t.direction].en}
              </option>
            ))}
          </select>
        </div>

        {snapshot && (
          <span className="hidden items-center gap-1.5 text-xs text-muted-foreground lg:flex">
            <TrainFront className="h-3.5 w-3.5" aria-hidden />
            {stationName(snapshot.current_station_id)} → {stationName(snapshot.next_station_id)}
          </span>
        )}

        <div className="ml-auto flex flex-wrap items-center gap-2">
          {health && (
            <span className="hidden items-center gap-2 text-[11px] text-muted-foreground md:flex">
              <StatusPill icon={<Cpu className="h-3 w-3" />} label="Inference" value={health.inference} ok={health.inference !== "mock"} />
              <StatusPill icon={<Sparkles className="h-3 w-3" />} label="Gemini" value={health.gemini} ok={health.gemini !== "mock"} />
              <StatusPill icon={<Database className="h-3 w-3" />} label="Store" value={health.storage} ok={health.storage === "supabase"} />
            </span>
          )}
          <span className="flex items-center gap-1 rounded-md bg-muted px-2 py-1 font-mono text-sm tabular" aria-label="Current time (IST)">
            <Clock className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
            {clock ?? "--:--:--"}
            <span className="text-[10px] text-muted-foreground">IST</span>
          </span>
          <Button size="sm" onClick={onAdd}>
            <Plus /> Add camera
          </Button>
          {session?.method && (
            <span className="flex items-center gap-1.5 text-xs text-muted-foreground" title={session.email ?? undefined}>
              {session.avatar_url ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={session.avatar_url} alt="" referrerPolicy="no-referrer" className="h-6 w-6 rounded-full" />
              ) : null}
              <span className="hidden max-w-[160px] truncate 2xl:inline">
                {session.method === "google" ? (session.name ?? session.email) : "Demo passcode"}
              </span>
            </span>
          )}
          <Button size="sm" variant="ghost" onClick={onLogout} aria-label="Sign out">
            <LogOut />
          </Button>
        </div>
      </div>
    </header>
  );
}

function StatusPill({ icon, label, value, ok }: { icon: React.ReactNode; label: string; value: string; ok: boolean }) {
  return (
    <span className={cn("inline-flex items-center gap-1 rounded border px-1.5 py-0.5", ok ? "border-emerald-200 text-emerald-700" : "border-zinc-200")}>
      {icon} {label}: {value}
    </span>
  );
}

function Chips({ frame, analysis, index }: { frame?: AnalysisResult["frames"][number]; analysis: AnalysisResult | null; index: number }) {
  if (!frame || !analysis) return <div className="h-7" />;
  const o = frame.occupancy;
  const items: Array<[string, string | number, string?]> = [
    ["People", o.people],
    ["Seated", o.seated],
    ["Standing", o.standing],
    ["Free seats", o.seats_free, "text-emerald-600"],
    ["Load", `${o.load_pct}%`, LEVEL_TEXT[o.level]],
    ["Model", analysis.processing.model.replace(/\.onnx$/, "")],
    ["", `${Math.round(analysis.processing.avg_latency_ms)} ms/frame`],
    ["Frame", `${index + 1}/${analysis.frames.length}`],
  ];
  return (
    <ul className="flex flex-wrap gap-1.5" aria-label="Current frame statistics">
      {items.map(([k, v, cls]) => (
        <li key={k || String(v)} className="rounded-full border border-zinc-200 bg-muted/60 px-2.5 py-1 text-xs tabular">
          {k && <span className="text-muted-foreground">{k} </span>}
          <span className={cn("font-semibold", cls)}>{v}</span>
        </li>
      ))}
    </ul>
  );
}

function Legend() {
  const sw = (cls: string) => <span className={cn("inline-block h-3 w-3 rounded-sm", cls)} aria-hidden />;
  return (
    <p className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
      <span className="flex items-center gap-1">{sw("border border-white")} person</span>
      <span className="flex items-center gap-1">{sw("bg-emerald-500/60")} seats free</span>
      <span className="flex items-center gap-1">{sw("bg-amber-500/60")} partial</span>
      <span className="flex items-center gap-1">{sw("bg-red-500/60")} full</span>
      <span className="flex items-center gap-1">{sw("bg-brand-600")} door tag</span>
      <span className="flex items-center gap-1">{sw("border-2 border-red-500")} anomaly</span>
    </p>
  );
}

/** Shared 2 Hz clock: the active coach follows the video, the others replay their own timeline. */
function useCoachFrames(trainId: string, feeds: Record<string, Feed>, activeCoach: number, activeIdx: number) {
  const [now, setNow] = useState(0);
  const t0 = useRef(0);
  useEffect(() => {
    t0.current = Date.now();
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(id);
  }, []);
  return COACHES.map((c) => {
    const f = feeds[feedKey(trainId, c)];
    const a = f?.analysis ?? null;
    const idx = c === activeCoach && activeIdx >= 0 ? activeIdx : a ? nearestFrameIndex(a.frames, (now - t0.current) % timelineDuration(a)) : 0;
    return { coach: c, feed: f, analysis: a, idx };
  });
}

const LEVEL_BAR = { low: "bg-emerald-500", medium: "bg-amber-400", high: "bg-orange-500", crush: "bg-red-500" } as const;

/** 3D train (with a 2D fallback when WebGL is unavailable) + a compact per-coach stat strip. */
function TrainPanel({
  trainId,
  feeds,
  snapshot,
  activeCoach,
  activeIdx,
  onSelect,
}: {
  trainId: string;
  feeds: Record<string, Feed>;
  snapshot?: TrainSnapshot;
  activeCoach: number;
  activeIdx: number;
  onSelect: (c: number) => void;
}) {
  const [no3d, setNo3d] = useState(false);
  const liveKey = COACHES.filter((c) => feeds[feedKey(trainId, c)]?.source === "upload").join(",");
  const live = useMemo(() => (liveKey ? liveKey.split(",").map(Number) : []), [liveKey]);
  const destination = snapshot ? (snapshot.direction === "towards_maan" ? "MAAN" : "PCMC") : "";

  if (no3d) {
    return (
      <CoachMapsRow
        trainId={trainId}
        feeds={feeds}
        snapshot={snapshot}
        activeCoach={activeCoach}
        activeIdx={activeIdx}
        recommendedDoorId={snapshot ? (recommend(snapshot.coaches)?.door_id ?? null) : null}
        onSelect={onSelect}
      />
    );
  }

  return (
    <div className="overflow-hidden rounded-2xl border border-black/[0.06] bg-card shadow-soft">
      <div className="relative h-[330px] bg-white">
        <Train3D
          className="absolute inset-0"
          coaches={snapshot?.coaches}
          liveCoaches={live}
          activeCoach={activeCoach}
          onSelectCoach={onSelect}
          destination={destination}
          stationName={snapshot ? stationName(snapshot.current_station_id) : undefined}
          coachTags
          onUnsupported={() => setNo3d(true)}
        />
        <div className="pointer-events-none absolute bottom-3 left-3 right-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-zinc-500">
          <span className="font-medium text-zinc-700">Hover a coach or door · click to inspect</span>
          <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-[#3fbf62]" aria-hidden /> Board here</span>
          <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-[#f2c14e]" aria-hidden /> Room to stand</span>
          <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-[#ec5f57]" aria-hidden /> Crowded door</span>
          <span className="flex items-center gap-1.5">
            Seats
            <span className="h-2.5 w-2.5 rounded-sm bg-[#9fd8ad]" aria-label="free" />
            <span className="h-2.5 w-2.5 rounded-sm bg-[#f3cd85]" aria-label="partial" />
            <span className="h-2.5 w-2.5 rounded-sm bg-[#f1a39b]" aria-label="full" />
            free · partial · full
          </span>
        </div>
      </div>
      <div className="grid divide-y border-t sm:grid-cols-3 sm:divide-x sm:divide-y-0">
        {COACHES.map((c) => {
          const k = snapshot?.coaches.find((x) => x.coach_no === c);
          const active = c === activeCoach;
          return (
            <button
              key={c}
              type="button"
              onClick={() => onSelect(c)}
              aria-pressed={active}
              className={cn("flex flex-col gap-2 px-4 py-3 text-left transition-colors hover:bg-zinc-50", active && "bg-brand-50")}
            >
              <span className="flex items-center justify-between text-sm">
                <span className="flex items-center gap-2 font-semibold">
                  <span className="h-2 w-2 rounded-full" style={{ background: coachColor(c) }} aria-hidden />
                  Coach {c}
                  {c === 1 && <span className="text-xs font-normal text-muted-foreground">· front</span>}
                </span>
                <span className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide">
                  <span className={live.includes(c) ? "text-emerald-700" : "text-zinc-500"}>{live.includes(c) ? "camera" : "simulated"}</span>
                  {k && <span className={LEVEL_TEXT[k.level]}>{k.level}</span>}
                </span>
              </span>
              <span className="h-1.5 overflow-hidden rounded-full bg-zinc-100" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={k?.load_pct ?? 0} aria-label={`Coach ${c} load`}>
                <span className={cn("block h-full rounded-full", k ? LEVEL_BAR[k.level] : "bg-zinc-600")} style={{ width: `${Math.min(100, k?.load_pct ?? 0)}%` }} />
              </span>
              <span className="text-xs tabular text-muted-foreground">
                {k ? (
                  <>
                    Load <span className="font-semibold text-foreground">{k.load_pct}%</span> · {k.seats_free} free seats · {k.people} people
                  </>
                ) : (
                  "No data"
                )}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** 2D fallback: three top-down coach maps. */
function CoachMapsRow({
  trainId,
  feeds,
  snapshot,
  activeCoach,
  activeIdx,
  recommendedDoorId,
  onSelect,
}: {
  trainId: string;
  feeds: Record<string, Feed>;
  snapshot?: TrainSnapshot;
  activeCoach: number;
  activeIdx: number;
  recommendedDoorId: string | null;
  onSelect: (c: number) => void;
}) {
  const frames = useCoachFrames(trainId, feeds, activeCoach, activeIdx);
  return (
    <div className="grid gap-4 md:grid-cols-3">
      {frames.map(({ coach: c, feed: f, analysis: a, idx }) => {
        return (
          <CoachMap
            key={c}
            coachNo={c}
            coach={snapshot?.coaches.find((k) => k.coach_no === c)}
            analysis={a}
            frameIndex={idx}
            recommendedDoorId={recommendedDoorId}
            active={c === activeCoach}
            live={f?.source === "upload"}
            onSelect={() => onSelect(c)}
          />
        );
      })}
    </div>
  );
}
