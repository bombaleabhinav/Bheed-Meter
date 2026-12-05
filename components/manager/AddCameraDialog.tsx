"use client";
import { useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Loader2, PlugZap, Upload } from "lucide-react";
import { Camera, type AnalysisResult } from "@/lib/schemas";
import { TRAINS } from "@/lib/mock/config";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { cn } from "@/lib/utils";
import { SeatZoneEditor, buildLayout, type DrawnRect } from "./SeatZoneEditor";
import { directUploadUrl, ingest, probeVideo, runAnalysis, type VideoMeta } from "./analyzeClient";
import { postJson } from "./shared";

export interface AddedCamera {
  camera: Camera;
  analysis?: AnalysisResult;
  /** Ownership of this object URL passes to the dashboard. */
  videoUrl?: string;
  analysisSource?: "inference" | "mock";
  note?: string;
}

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultTrainId: string;
  defaultCoach: number;
  onAdded: (r: AddedCamera) => void;
}

type Step = "details" | "zones" | "analyzing" | "rtsp-done";

const selectCls =
  "flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

export function AddCameraDialog({ open, onOpenChange, defaultTrainId, defaultCoach, onAdded }: Props) {
  const [step, setStep] = useState<Step>("details");
  const [name, setName] = useState("");
  const [trainId, setTrainId] = useState(defaultTrainId);
  const [coachNo, setCoachNo] = useState(defaultCoach);
  const [sourceType, setSourceType] = useState<"upload" | "rtsp">("upload");
  const [file, setFile] = useState<File | null>(null);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [meta, setMeta] = useState<VideoMeta | null>(null);
  const [rtspUrl, setRtspUrl] = useState("");
  const [rects, setRects] = useState<DrawnRect[]>([]);
  const [progress, setProgress] = useState(0);
  const [stage, setStage] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [registered, setRegistered] = useState<Camera | null>(null);

  const urlRef = useRef<string | null>(null);
  const handedOff = useRef(false);
  const abortRef = useRef<AbortController | null>(null);

  // Fresh form each time the dialog opens.
  useEffect(() => {
    if (!open) return;
    setStep("details");
    setName(`Coach ${defaultCoach} ceiling camera`);
    setTrainId(defaultTrainId);
    setCoachNo(defaultCoach);
    setSourceType("upload");
    setFile(null);
    setVideoUrl(null);
    setMeta(null);
    setRtspUrl("");
    setRects([]);
    setProgress(0);
    setStage("");
    setError(null);
    setBusy(false);
    setRegistered(null);
    handedOff.current = false;
  }, [open, defaultTrainId, defaultCoach]);

  // Revoke the local object URL unless the dashboard took ownership.
  useEffect(() => {
    if (open) return;
    abortRef.current?.abort();
    if (urlRef.current && !handedOff.current) URL.revokeObjectURL(urlRef.current);
    urlRef.current = null;
  }, [open]);

  function pickFile(f: File | null) {
    if (urlRef.current && !handedOff.current) URL.revokeObjectURL(urlRef.current);
    setFile(f);
    setMeta(null);
    if (!f) {
      urlRef.current = null;
      setVideoUrl(null);
      return;
    }
    const url = URL.createObjectURL(f);
    urlRef.current = url;
    setVideoUrl(url);
    void probeVideo(url).then((m) => urlRef.current === url && setMeta(m));
  }

  const rtspValid = /^rtsps?:\/\/\S+$/i.test(rtspUrl.trim());
  const detailsValid = name.trim().length > 0 && (sourceType === "upload" ? !!file : rtspValid);

  async function registerCamera(layout: ReturnType<typeof buildLayout>): Promise<Camera> {
    const { data } = await postJson(
      "/api/cameras",
      {
        name: name.trim(),
        train_id: trainId,
        coach_no: coachNo,
        source_type: sourceType,
        rtsp_url: sourceType === "rtsp" ? rtspUrl.trim() : null,
        seat_zones: layout.seat_zones ?? null,
        doors: layout.doors ?? null,
      },
      Camera,
    );
    return data;
  }

  async function submitRtsp() {
    setBusy(true);
    setError(null);
    try {
      const camera = await registerCamera({});
      setRegistered(camera);
      setStep("rtsp-done");
      onAdded({ camera });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not register camera");
    } finally {
      setBusy(false);
    }
  }

  async function analyzeUpload(useZones: boolean) {
    if (!file) return;
    setStep("analyzing");
    setError(null);
    setProgress(0);
    const ac = new AbortController();
    abortRef.current = ac;
    try {
      const layout = useZones ? buildLayout(rects, coachNo) : {};
      setStage("Registering camera…");
      const camera = await registerCamera(layout);
      const out = await runAnalysis({
        file,
        camera,
        meta,
        seat_zones: layout.seat_zones,
        doors: layout.doors,
        signal: ac.signal,
        onProgress: (p, s) => {
          setProgress(p);
          setStage(s);
        },
      });
      setStage("Publishing results…");
      await ingest(out.analysis);
      handedOff.current = true;
      onAdded({ camera, analysis: out.analysis, videoUrl: urlRef.current ?? undefined, analysisSource: out.source, note: out.note });
      onOpenChange(false);
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return;
      setError(e instanceof Error ? e.message : "Analysis failed");
    }
  }

  const uploadMode = directUploadUrl() ? "direct" : "mock";

  return (
    <Dialog open={open} onOpenChange={(o) => (step === "analyzing" && !error ? undefined : onOpenChange(o))}>
      <DialogContent className={cn("", step === "zones" ? "max-w-3xl" : "max-w-lg")}>
        <DialogHeader>
          <DialogTitle>
            {step === "zones" ? "Step 2 (optional) · Draw seat zones" : step === "rtsp-done" ? "Camera registered" : "Add camera"}
          </DialogTitle>
          <DialogDescription>
            {step === "zones"
              ? "Drag rectangles on the first frame to mark seat zones and doors, or skip to use the default layout."
              : step === "rtsp-done"
                ? "The stream will be read on-site, not in the browser."
                : "Onboard an in-coach CCTV camera. Video stays in your browser — only JSON results are stored."}
          </DialogDescription>
        </DialogHeader>

        {step === "details" && (
          <form
            id="add-camera"
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (!detailsValid) return;
              if (sourceType === "upload") setStep("zones");
              else void submitRtsp();
            }}
          >
            <div className="grid gap-1.5">
              <Label htmlFor="cam-name">Camera name</Label>
              <Input id="cam-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="grid gap-1.5">
                <Label htmlFor="cam-train">Train ID</Label>
                <select id="cam-train" className={selectCls} value={trainId} onChange={(e) => setTrainId(e.target.value)}>
                  {TRAINS.map((t) => (
                    <option key={t.train_id} value={t.train_id}>
                      {t.train_id}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="cam-coach">Coach number</Label>
                <select id="cam-coach" className={selectCls} value={coachNo} onChange={(e) => setCoachNo(Number(e.target.value))}>
                  {[1, 2, 3].map((c) => (
                    <option key={c} value={c}>
                      Coach {c}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <fieldset className="grid gap-1.5">
              <legend className="mb-1.5 text-sm font-medium">Source type</legend>
              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    ["upload", "Upload video", Upload],
                    ["rtsp", "RTSP URL", PlugZap],
                  ] as const
                ).map(([v, label, Icon]) => (
                  <label
                    key={v}
                    className={cn(
                      "flex h-10 cursor-pointer items-center justify-center gap-2 rounded-md border text-sm",
                      sourceType === v ? "border-brand-500 bg-brand-50 text-brand-800" : "border-input text-zinc-600",
                    )}
                  >
                    <input type="radio" name="source" value={v} checked={sourceType === v} onChange={() => setSourceType(v)} className="sr-only" />
                    <Icon className="h-4 w-4" aria-hidden /> {label}
                  </label>
                ))}
              </div>
            </fieldset>

            {sourceType === "upload" ? (
              <div className="grid gap-1.5">
                <Label htmlFor="cam-file">Video clip</Label>
                <Input id="cam-file" type="file" accept="video/*" onChange={(e) => pickFile(e.target.files?.[0] ?? null)} className="h-auto py-2" />
                <p className="text-xs text-muted-foreground">
                  {file
                    ? `${file.name} · ${(file.size / 1e6).toFixed(1)} MB${meta ? ` · ${Math.round(meta.duration_ms / 1000)} s · ${meta.width}×${meta.height}` : ""}`
                    : uploadMode === "direct"
                      ? "The clip is uploaded directly to the inference server (not through this app)."
                      : "Mock mode: the clip never leaves your browser; a simulated analysis is returned."}
                </p>
              </div>
            ) : (
              <div className="grid gap-1.5">
                <Label htmlFor="cam-rtsp">RTSP URL</Label>
                <Input id="cam-rtsp" value={rtspUrl} onChange={(e) => setRtspUrl(e.target.value)} placeholder="rtsp://192.168.1.20:554/stream1" />
                {rtspUrl && !rtspValid && <p className="text-xs text-red-600">Must start with rtsp:// or rtsps://</p>}
              </div>
            )}
            {error && <ErrorNote message={error} />}
          </form>
        )}

        {step === "zones" && <SeatZoneEditor videoUrl={videoUrl} rects={rects} onChange={setRects} />}

        {step === "analyzing" && (
          <div className="grid gap-3 py-2">
            {error ? (
              <ErrorNote message={error} />
            ) : (
              <>
                <p className="flex items-center gap-2 text-sm">
                  <Loader2 className="h-4 w-4 animate-spin text-brand-600" aria-hidden /> {stage || "Analyzing…"}
                </p>
                <Progress value={progress} aria-label="Analysis progress" />
                <p className="text-xs text-muted-foreground">Person detection + seat zones on ~2 frames per second.</p>
              </>
            )}
          </div>
        )}

        {step === "rtsp-done" && registered && (
          <div className="grid gap-3">
            <p className="flex items-center gap-2 text-sm">
              <CheckCircle2 className="h-5 w-5 text-emerald-600" aria-hidden /> {registered.name} · {registered.train_id} · Coach {registered.coach_no}
            </p>
            <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
              <p className="font-semibold">Connector required — handled by on-prem connector</p>
              <p className="mt-1 text-amber-800">
                Browsers can’t open RTSP streams. The on-prem connector pulls <code className="break-all">{registered.rtsp_url}</code> and pushes JSON results to
                BheedMeter. Until then the dashboard shows the simulated feed for this coach.
              </p>
            </div>
          </div>
        )}

        <DialogFooter>
          {step === "details" && (
            <>
              <Button variant="outline" type="button" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit" form="add-camera" disabled={!detailsValid || busy}>
                {busy && <Loader2 className="animate-spin" />}
                {sourceType === "upload" ? "Next: seat zones" : "Register camera"}
              </Button>
            </>
          )}
          {step === "zones" && (
            <>
              <Button variant="outline" type="button" onClick={() => setStep("details")}>
                Back
              </Button>
              <Button variant="secondary" type="button" onClick={() => void analyzeUpload(false)}>
                Skip — use defaults
              </Button>
              <Button type="button" onClick={() => void analyzeUpload(true)} disabled={rects.length === 0}>
                Save zones &amp; analyze
              </Button>
            </>
          )}
          {step === "analyzing" && error && (
            <>
              <Button variant="outline" type="button" onClick={() => onOpenChange(false)}>
                Close
              </Button>
              <Button type="button" onClick={() => void analyzeUpload(rects.length > 0)}>
                Retry
              </Button>
            </>
          )}
          {step === "rtsp-done" && (
            <Button type="button" onClick={() => onOpenChange(false)}>
              Done
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ErrorNote({ message }: { message: string }) {
  return (
    <p role="alert" className="flex items-start gap-2 rounded-md bg-red-50 p-2.5 text-sm text-red-700">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> {message}
    </p>
  );
}
