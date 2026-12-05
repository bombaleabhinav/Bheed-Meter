"use client";
import Link from "next/link";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import useSWR from "swr";
import { z } from "zod";
import { AlertTriangle, Camera as CameraIcon, Clock, Cpu, Database, ExternalLink, Loader2, LogOut, Plus, RefreshCw, Sparkles, TrainFront, Upload, Video } from "lucide-react";
import { AnalysisResult, Camera, Insights, LiveFeed, RiderView, TrainSnapshot, type Alert } from "@/lib/schemas";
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
import { ingest, ingestFrame, probeVideo, runAnalysis } from "./analyzeClient";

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
  istClock,
  nearestFrameIndex,
  postJson,
  timelineDuration,
  type Feed,
} from "./shared";

const COACHES = Array.from({ length: TRAIN_CONFIG.coaches }, (_, i) => i + 1);

// Module-level (stable identity): SWR restarts its poll timer whenever `refreshInterval` changes, and an
// inline function would change on every render of the (frequently re-rendering) dashboard.
const liveInterval = (d?: { data: LiveFeed }) => d?.data.sample_interval_ms ?? 2500;

/** GET /api/live, keeping which backend answered (live inference server vs wall-clock replay). */
async function fetchLive(url: string): Promise<{ data: LiveFeed; source: "inference" | "mock"; offsetMs: number }> {
  const sent = Date.now();
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(`live feed: HTTP ${res.status}`);
  const data = LiveFeed.parse(await res.json());
  // Server clock − browser clock (midpoint of the request), so the player can follow the server's loop.
  const offsetMs = data.server_time_ms - Math.round((sent + Date.now()) / 2);
  return { data, source: res.headers.get("x-bm-source") === "inference" ? "inference" : "mock", offsetMs };
}
const DEMO_TICKET = "DEMO-TICKET-001";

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
  const [dragOver, setDragOver] = useState(false);
  const [dropJob, setDropJob] = useState<{ coach: number; name: string; pct: number; stage: string; error?: string } | null>(null);
  // "Riders follow selection": the coach on screen becomes the one riders of this train are told to board.
  const [followSel, setFollowSel] = useState(true);
  const trainTouched = useRef(false);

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
  // The demo rider ticket follows whichever train arrives next at its station.
  const riderDemo = useSWR(`/api/track/${DEMO_TICKET}`, (u: string) => getJson(u, RiderView), { refreshInterval: 15_000, revalidateOnFocus: false });
  const riderTrainId = riderDemo.data?.next_train?.train_id ?? null;
  useEffect(() => {
    // Open on the rider's train so a dropped clip shows up on their ticket page (until the manager picks a train).
    if (riderTrainId && !trainTouched.current) setTrainId(riderTrainId);
  }, [riderTrainId]);
  const session = useSWR("/api/auth", (u: string) => getJson(u, Session), { revalidateOnFocus: false });
  // Live looping-video cascade: the JSON updates every tick (2.5 s).
  const liveSwr = useSWR("/api/live", fetchLive, {
    refreshInterval: liveInterval,
    revalidateOnFocus: false,
    keepPreviousData: true,
  });
  const liveData = liveSwr.data?.data.train_id === trainId ? liveSwr.data.data : undefined;
  const liveTrainRef = useRef<string | null>(null);
  liveTrainRef.current = liveSwr.data?.data.train_id ?? null;
  // Clock offset only moves when it really changed, so the player doesn't re-seek on every poll.
  const [clockOffset, setClockOffset] = useState(0);
  const polledOffset = liveSwr.data?.offsetMs;
  useEffect(() => {
    if (polledOffset !== undefined && Math.abs(polledOffset - clockOffset) > 250) setClockOffset(polledOffset);
  }, [polledOffset, clockOffset]);

  const snapMutate = snap.mutate;
  const insightsMutate = insights.mutate;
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
          ...(f[key] ?? { coach_no: c, camera_id, camera_name: camera_id, source: "demo", videoUrl: null, analysis: null }),
          status: "loading",
          error: undefined,
        },
      }));
      postJson("/api/analyze", { camera_id, train_id: trainId, coach_no: c }, AnalysisResult)
        .then(({ data, res }) => {
          // Real CCTV analysis (sample still) → it becomes this coach's live reading for the snapshot,
          // 3D train, rider page and Gemini insights — same as an uploaded clip.
          if (data.media?.kind === "image" && feedsRef.current[key]?.source !== "upload" && liveTrainRef.current !== trainId) {
            void ingest(data).then(() => {
              void snapMutate();
              void insightsMutate();
            });
          }
          setFeeds((f) => {
            const cur = f[key];
            if (!cur || cur.source === "upload") return f;
            return {
              ...f,
              [key]: { ...cur, analysis: data, status: "ready", analysisSource: res.headers.get("x-bm-source") === "inference" ? "inference" : "mock" },
            };
          });
        })
        .catch((e: unknown) => {
          requested.current.delete(key);
          setFeeds((f) => (f[key] ? { ...f, [key]: { ...f[key], status: "error", error: e instanceof Error ? e.message : "failed" } } : f));
        });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trainId, reloadTick]);

  // Readings expire after 10 min (READING_TTL_MS); keep the still-based coaches live while the dashboard is open.
  useEffect(() => {
    const id = setInterval(() => {
      for (const f of Object.values(feedsRef.current)) {
        if (f.source === "demo" && f.analysis?.media?.kind === "image" && f.analysis.train_id === trainId && liveTrainRef.current !== trainId) void ingest(f.analysis);
      }
      void snapMutate();
    }, 4 * 60_000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trainId]);

  // Revoke local clip URLs on unmount.
  const feedsRef = useRef(feeds);
  feedsRef.current = feeds;
  useEffect(
    () => () => {
      for (const f of Object.values(feedsRef.current)) if (f.videoUrl) URL.revokeObjectURL(f.videoUrl);
    },
    [],
  );

  // Live coaches replace the demo feeds of the live train; an uploaded clip still wins for its coach.
  const liveSource = liveSwr.data?.source;
  const viewFeeds = useMemo(() => {
    if (!liveData) return feeds;
    const out = { ...feeds };
    for (const c of liveData.coaches) {
      const key = feedKey(trainId, c.coach_no);
      if (out[key]?.source === "upload") continue;
      out[key] = {
        coach_no: c.coach_no,
        camera_id: c.analysis?.camera_id ?? `LIVE-C${c.coach_no}`,
        camera_name: `${c.coach_id} · live CCTV loop`,
        source: "live",
        status: c.analysis ? "ready" : "loading",
        analysis: c.analysis,
        videoUrl: c.video.url,
        analysisSource: liveSource,
      };
    }
    return out;
  }, [feeds, liveData, trainId, liveSource]);
  const feed = viewFeeds[feedKey(trainId, activeCoach)];
  const liveCoach = feed?.source === "live" ? liveData?.coaches.find((c) => c.coach_no === activeCoach) : undefined;

  // While an uploaded clip plays, publish the frame on screen so the snapshot, 3D train and riders'
  // ticket pages follow the video (throttled; paused video → no new frames → no requests).
  const lastSync = useRef(0);
  const [syncedAt, setSyncedAt] = useState<number | null>(null);
  useEffect(() => {
    if (feed?.source !== "upload" || !feed.analysis || activeIdx < 0) return;
    const now = Date.now();
    if (now - lastSync.current < 1500) return;
    lastSync.current = now;
    void ingestFrame(feed.analysis, activeIdx).then(() => setSyncedAt(Date.now()));
  }, [feed, activeIdx]);
  const liveSync = feed?.source === "upload" && syncedAt !== null && Date.now() - syncedAt < 6000;
  const frame = feed?.analysis && activeIdx >= 0 ? feed.analysis.frames[Math.min(activeIdx, feed.analysis.frames.length - 1)] : undefined;
  const pinnedCoach = followSel ? activeCoach : null;
  const rec = useMemo(() => (snapshot ? recommend(snapshot.coaches, { coachNo: pinnedCoach }) : null), [snapshot, pinnedCoach]);

  // Publish the selection for this train (re-sent every minute; the server forgets it after 5 min), and
  // clear it from a train the dashboard has switched away from.
  const trainIdRef = useRef(trainId);
  trainIdRef.current = trainId;
  useEffect(() => {
    const train = trainId;
    const send = () =>
      postJson("/api/focus", { train_id: train, coach_no: pinnedCoach }, z.unknown())
        .then(() => {
          void snapMutate();
          void riderDemo.mutate();
        })
        .catch((e: unknown) => console.warn("[focus] failed:", e));
    void send();
    const id = pinnedCoach ? setInterval(send, 60_000) : undefined;
    return () => {
      if (id) clearInterval(id);
      if (trainIdRef.current !== train) void postJson("/api/focus", { train_id: train, coach_no: null }, z.unknown()).catch(() => undefined);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trainId, pinnedCoach]);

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

  /** Drag-and-drop: analyse a clip for the coach on screen with the default layout — no dialog. */
  const analyzeDropped = useCallback(
    async (file: File) => {
      const coach = activeCoach;
      if (!file.type.startsWith("video/")) {
        setDropJob({ coach, name: file.name, pct: 0, stage: "", error: "Drop a video file (MP4 or WebM)." });
        return;
      }
      const videoUrl = URL.createObjectURL(file);
      setDropJob({ coach, name: file.name, pct: 0, stage: "Preparing…" });
      try {
        const meta = await probeVideo(videoUrl);
        const { data: camera } = await postJson(
          "/api/cameras",
          { name: `Coach ${coach} · ${file.name}`.slice(0, 80), train_id: trainId, coach_no: coach, source_type: "upload", rtsp_url: null, seat_zones: null, doors: null },
          Camera,
        );
        const out = await runAnalysis({ file, camera, meta, onProgress: (pct, stage) => setDropJob((j) => (j ? { ...j, pct, stage } : j)) });
        await ingest(out.analysis);
        onAdded({ camera, analysis: out.analysis, videoUrl, analysisSource: out.source, note: out.note });
        setDropJob(null);
      } catch (e) {
        URL.revokeObjectURL(videoUrl);
        setDropJob({ coach, name: file.name, pct: 0, stage: "", error: e instanceof Error ? e.message : "Analysis failed" });
      }
    },
    [activeCoach, trainId, onAdded],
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
          trainTouched.current = true;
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
        {/* Live feed — also a drop zone for video clips */}
        <Card
          className={cn("relative self-start transition-shadow", dragOver && "ring-2 ring-brand-500 ring-offset-2")}
          onDragOver={(e) => {
            if (!e.dataTransfer.types.includes("Files")) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "copy";
            if (!dragOver) setDragOver(true);
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false);
          }}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            const f = e.dataTransfer.files?.[0];
            if (f && !dropJob?.stage) void analyzeDropped(f);
          }}
        >
          {dragOver && (
            <div className="pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 rounded-[inherit] bg-white/85 text-center backdrop-blur-sm">
              <Upload className="h-8 w-8 text-brand-600" aria-hidden />
              <p className="text-base font-semibold text-zinc-950">Drop to analyse Coach {activeCoach}</p>
              <p className="text-xs text-muted-foreground">{trainId} · YOLO11-Pose + Gemini · the video never leaves this browser except to the inference server</p>
            </div>
          )}
          {dropJob && (
            <div className="absolute inset-x-4 top-16 z-10 rounded-xl border bg-white/95 p-3 text-sm shadow-float" role="status">
              {dropJob.error ? (
                <div className="flex items-start justify-between gap-3">
                  <span className="text-red-600">
                    <AlertTriangle className="mr-1 inline h-4 w-4" aria-hidden />
                    {dropJob.name}: {dropJob.error}
                  </span>
                  <button className="text-xs text-zinc-500 hover:text-zinc-950" onClick={() => setDropJob(null)}>
                    Dismiss
                  </button>
                </div>
              ) : (
                <>
                  <div className="flex items-center gap-2 font-medium">
                    <Loader2 className="h-4 w-4 animate-spin text-brand-600" aria-hidden />
                    Coach {dropJob.coach} · {dropJob.name}
                    <span className="ml-auto text-xs tabular text-muted-foreground">{dropJob.pct}%</span>
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">{dropJob.stage}</p>
                  <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-zinc-100">
                    <div className="h-full rounded-full bg-brand-600 transition-all" style={{ width: `${dropJob.pct}%` }} />
                  </div>
                </>
              )}
            </div>
          )}
          <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 space-y-0">
            <CardTitle className="text-base">
              <Video className="h-4 w-4 text-brand-600" aria-hidden /> Live feed
            </CardTitle>
            <Tabs value={String(activeCoach)} onValueChange={(v) => selectCoach(Number(v))}>
              <TabsList>
                {COACHES.map((c) => {
                  const f = viewFeeds[feedKey(trainId, c)];
                  return (
                    <TabsTrigger key={c} value={String(c)}>
                      <span className="h-2 w-2 rounded-full" style={{ background: coachColor(c) }} aria-hidden />
                      Coach {c}
                      {f?.source === "upload" && <CameraIcon className="h-3 w-3 text-emerald-600" aria-label="uploaded clip" />}
                      {f?.source === "live" && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-red-500" aria-label="live" />}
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
                  : feed?.source === "live"
                    ? `Live CCTV loop · ${liveCoach?.source_video ?? "demo video"} · sampled every ${((liveData?.sample_interval_ms ?? 2500) / 1000).toFixed(1)} s`
                    : feed?.source === "rtsp"
                    ? "RTSP camera"
                    : feed?.analysis?.media?.kind === "image"
                      ? "Pune Metro coach interior · CCTV still"
                      : "Demo camera · simulated interior"}
              </span>
              {feed?.analysisSource && (
                <span>
                  results:{" "}
                  {feed.analysisSource === "inference"
                    ? "live inference server"
                    : feed.source === "live"
                      ? "replayed YOLO cascade (no inference server)"
                      : feed.analysis?.summary
                      ? "pre-computed YOLO + Gemini cascade"
                      : "mock inference"}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-muted/60 px-3 py-1.5 text-[11px] text-muted-foreground">
              <span className="flex items-center gap-1">
                <Upload className="h-3 w-3" aria-hidden /> Drag a video onto this card to analyse Coach {activeCoach}
              </span>
              <label className="flex cursor-pointer items-center gap-1.5 font-medium text-foreground">
                <input
                  type="checkbox"
                  className="h-3.5 w-3.5 accent-brand-600"
                  checked={followSel}
                  onChange={(e) => setFollowSel(e.target.checked)}
                />
                Riders follow selection
                {followSel && <span className="font-normal text-muted-foreground">(board Coach {activeCoach})</span>}
              </label>
              {riderTrainId && (
                <span>
                  Rider ticket <code>{DEMO_TICKET}</code> is waiting for{" "}
                  {riderTrainId === trainId ? (
                    <strong className="text-foreground">this train</strong>
                  ) : (
                    <button
                      className="font-medium text-brand-600 underline-offset-2 hover:underline"
                      onClick={() => {
                        trainTouched.current = false;
                        setTrainId(riderTrainId);
                        setActiveIdx(-1);
                        setSeek(null);
                      }}
                    >
                      {riderTrainId} (switch)
                    </button>
                  )}
                </span>
              )}
              {liveData && feed?.source === "live" && (
                <LiveTicker live={liveData} coach={liveCoach} />
              )}
              {liveSync && (
                <span className="flex items-center gap-1 font-medium text-emerald-700">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" aria-hidden /> Syncing to riders
                </span>
              )}
              <a href={`/track/${DEMO_TICKET}`} target="_blank" rel="noreferrer" className="ml-auto flex items-center gap-1 font-medium text-brand-600 hover:underline">
                Open rider view <ExternalLink className="h-3 w-3" aria-hidden />
              </a>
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
                label={feed?.source === "live" ? `Coach ${activeCoach}` : feed?.camera_id}
                live={
                  feed?.source === "live" && liveCoach
                    ? { clockOffsetMs: clockOffset, durationMs: liveCoach.video.duration_ms, caption: `tick #${liveData?.cycle ?? 0}` }
                    : null
                }
              />
            )}

            <Chips frame={frame} analysis={feed?.analysis ?? null} index={activeIdx} />
            {feed?.analysis?.summary && <CascadeSummary summary={feed.analysis.summary} />}
            <Legend live={feed?.source === "live"} />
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
                  Rider recommendation{rec.pinned ? " (control room)" : ""}:{" "}
                  <span className="font-semibold text-emerald-600">Coach {rec.coach_no}, Door {rec.door_index}</span> · {rec.free_seats_near} free seats nearby
                </>
              ) : (
                "—"
              )}
            </p>
          </div>
          <TrainPanel
            trainId={trainId}
            feeds={viewFeeds}
            snapshot={snapshot}
            activeCoach={activeCoach}
            activeIdx={activeIdx}
            pinnedCoach={pinnedCoach}
            onSelect={selectCoach}
          />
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

function CascadeSummary({ summary }: { summary: NonNullable<AnalysisResult["summary"]> }) {
  return (
    <div className="rounded-xl border border-brand-100 bg-brand-50/60 px-3 py-2 text-xs leading-relaxed">
      <p className="flex items-start gap-1.5 text-zinc-800">
        <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-brand-600" aria-hidden />
        <span>{summary.recommendation_en}</span>
      </p>
      <p className="mt-1 pl-5 text-[11px] text-muted-foreground">
        {summary.edge_resolved_people} people resolved on the edge (YOLO11-Pose) · {summary.escalated_crops} uncertain{" "}
        {summary.escalated_crops === 1 ? "crop" : "crops"} {summary.gemini_used ? `checked by ${summary.gemini_model ?? "Gemini"}` : "resolved by edge heuristics"} · faces blurred
      </p>
    </div>
  );
}

function Legend({ live = false }: { live?: boolean }) {
  const sw = (cls: string) => <span className={cn("inline-block h-3 w-3 rounded-sm", cls)} aria-hidden />;
  return (
    <p className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
      <span className="flex items-center gap-1">{sw("border border-white")} person</span>
      {!live && (
        <>
          <span className="flex items-center gap-1">{sw("bg-emerald-500/60")} seats free</span>
          <span className="flex items-center gap-1">{sw("bg-amber-500/60")} partial</span>
          <span className="flex items-center gap-1">{sw("bg-red-500/60")} full</span>
          <span className="flex items-center gap-1">{sw("bg-brand-600")} door tag</span>
        </>
      )}
      <span className="flex items-center gap-1">{sw("border-2 border-red-500")} anomaly</span>
    </p>
  );
}

/** "● LIVE · tick #N · updated hh:mm:ss · cached scene · best: Coach k" — visibly updates every tick. */
function LiveTicker({ live, coach }: { live: LiveFeed; coach?: LiveFeed["coaches"][number] }) {
  const stats = (coach?.record?.cascade_stats ?? null) as { cache_hit?: boolean; edge_ms?: number; gemini_ms?: number } | null;
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1 font-medium text-zinc-700" aria-live="polite">
      <span className="flex items-center gap-1 text-red-600">
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-red-500" aria-hidden /> LIVE
      </span>
      {live.status === "warming" ? (
        <span>warming up the cascade…</span>
      ) : (
        <>
          <span className="tabular">tick #{live.cycle}</span>
          {live.updated_at && <span className="tabular">updated {istClock(live.updated_at)}</span>}
          {coach?.latest && <span className="tabular">video {(coach.latest.t_ms / 1000).toFixed(2)} s</span>}
          {stats && (
            <span className="tabular text-muted-foreground">
              {stats.cache_hit ? "cached scene" : `edge ${Math.round(stats.edge_ms ?? 0)} ms${stats.gemini_ms ? ` · Gemini ${Math.round(stats.gemini_ms)} ms` : ""}`}
            </span>
          )}
          {live.best_coach_no && <span className="text-muted-foreground">cascade pick: Coach {live.best_coach_no}</span>}
        </>
      )}
    </span>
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
  pinnedCoach,
  onSelect,
}: {
  trainId: string;
  feeds: Record<string, Feed>;
  snapshot?: TrainSnapshot;
  activeCoach: number;
  activeIdx: number;
  pinnedCoach: number | null;
  onSelect: (c: number) => void;
}) {
  const [no3d, setNo3d] = useState(false);
  const liveKey = COACHES.filter((c) => ["upload", "live"].includes(feeds[feedKey(trainId, c)]?.source ?? "")).join(",");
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
        recommendedDoorId={snapshot ? (recommend(snapshot.coaches, { coachNo: pinnedCoach })?.door_id ?? null) : null}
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
          pinnedCoach={pinnedCoach}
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
            live={f?.source === "upload" || f?.source === "live"}
            onSelect={() => onSelect(c)}
          />
        );
      })}
    </div>
  );
}
