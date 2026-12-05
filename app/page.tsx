import Link from "next/link";
import { ArrowRight, BrainCircuit, Camera, DoorOpen, Languages, ShieldCheck, Sparkles } from "lucide-react";
import { LandingTrain } from "@/components/landing/LandingTrain";
import { shownDemoPasscode } from "@/lib/auth";

// Rendered per request so the passcode hint follows the runtime MANAGER_PASSCODE.
export const dynamic = "force-dynamic";

const NAV = [
  { href: "/track/DEMO-TICKET-001", label: "Rider" },
  { href: "/manager", label: "Control room" },
  { href: "#how", label: "How it works" },
  { href: "#privacy", label: "Privacy" },
];

const STEPS = [
  { icon: Camera, title: "Cameras count", body: "In-coach CCTV runs person detection and seat zones at the edge. Only counts and boxes are sent — never video." },
  { icon: BrainCircuit, title: "BheedMeter decides", body: "Each coach’s load, free seats and standing crowd per door feed a recommendation, refreshed every few seconds." },
  { icon: DoorOpen, title: "Riders board right", body: "Your ticket link shows the next train, the least crowded coach and the door nearest free seats." },
];

const FEATURES = [
  { id: "control", icon: Sparkles, title: "Gemini insights", body: "Per-coach summaries, a crowd forecast for the next stations, and a chat for the control room." },
  { id: "doors", icon: DoorOpen, title: "Door guidance", body: "Green for the door to board, red for crowded doors — on the platform and on your phone." },
  { id: "lang", icon: Languages, title: "मराठी · हिंदी · English", body: "The rider page speaks the rider’s language, with large text that works on low-end phones." },
  { id: "privacy", icon: ShieldCheck, title: "Privacy first", body: "No video is ever stored. Uploaded clips play only in the manager’s browser; only anonymous counts persist." },
];

export default function Landing() {
  const demoPasscode = shownDemoPasscode();
  return (
    <div className="min-h-screen overflow-x-hidden bg-background text-foreground">
      <header className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-5 py-5">
        <Link href="/" className="flex items-center gap-2 text-[17px] font-semibold tracking-tight">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/icon.svg" alt="" className="h-7 w-7 rounded-lg" /> BheedMeter
        </Link>
        <nav aria-label="Main" className="hidden items-center gap-7 text-sm text-zinc-500 md:flex">
          {NAV.map((n) => (
            <Link key={n.label} href={n.href} className="transition-colors hover:text-zinc-950">
              {n.label}
            </Link>
          ))}
        </nav>
        <div className="flex items-center gap-2">
          <Link href="/manager/login" className="hidden rounded-full px-3 py-2 text-sm font-medium text-zinc-700 transition-colors hover:text-zinc-950 sm:block">
            Sign in
          </Link>
          <Link href="/manager" className="rounded-full bg-zinc-950 px-4 py-2 text-sm font-medium text-white shadow-pill transition-colors hover:bg-zinc-800">
            Open control room
          </Link>
        </div>
      </header>

      <main>
        <section className="mx-auto max-w-6xl px-5 pt-12 text-center md:pt-20">
          <h1 className="mx-auto max-w-4xl animate-rise text-[42px] font-semibold leading-[1.02] tracking-[-0.04em] text-zinc-950 sm:text-6xl md:text-[76px]">
            Board the right door,
            <br />
            before the train arrives
          </h1>
          <p className="mx-auto mt-5 max-w-md animate-rise text-[15px] leading-relaxed text-zinc-500 md:text-base" style={{ animationDelay: "120ms" }}>
            Live crowd guidance for Pune Metro — see the least crowded coach and the door nearest free seats, in your language.
          </p>
          <div className="mt-8 flex animate-rise flex-col items-center gap-3" style={{ animationDelay: "220ms" }}>
            <Link
              href="/track/DEMO-TICKET-001"
              className="inline-flex h-12 items-center gap-2 rounded-full bg-zinc-950 px-7 text-[15px] font-medium text-white shadow-pill transition-all hover:bg-zinc-800 active:scale-[.98]"
            >
              Find my door <ArrowRight className="h-4 w-4" />
            </Link>
            {demoPasscode && (
              <p className="text-xs text-zinc-400">
                Control-room demo passcode <code className="rounded-md bg-white px-1.5 py-0.5 text-zinc-600 shadow-soft">{demoPasscode}</code>
              </p>
            )}
          </div>
        </section>

        <section aria-label="Live train at your platform" className="mx-auto mt-4 max-w-[1400px] px-3 sm:px-5">
          <LandingTrain />
        </section>

        <section id="how" className="mx-auto max-w-6xl scroll-mt-8 px-5 pt-24 lg:pt-36">
          <div className="text-center">
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-brand-600">How it works</p>
            <h2 className="mt-3 text-3xl font-semibold tracking-tight text-zinc-950 md:text-[44px] md:leading-tight">From camera to coach door</h2>
          </div>
          <figure className="mx-auto mt-10 max-w-5xl overflow-hidden rounded-3xl border border-black/[0.06] bg-zinc-950 shadow-soft">
            <video
              className="block aspect-video w-full"
              src="/media/how-it-works.mp4"
              poster="/media/how-it-works-poster.jpg"
              controls
              playsInline
              preload="metadata"
              aria-label="BheedMeter explainer: how cameras, BheedMeter and riders work together (39 seconds)"
            />
            <figcaption className="sr-only">39-second explainer of how BheedMeter works, from in-coach cameras to the rider&apos;s door.</figcaption>
          </figure>
          <ol className="mt-6 grid gap-4 md:grid-cols-3">
            {STEPS.map((s, i) => (
              <li key={s.title} className="rounded-3xl border border-black/[0.06] bg-white p-6 shadow-soft">
                <div className="flex items-center justify-between">
                  <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-zinc-950 text-white">
                    <s.icon className="h-5 w-5" aria-hidden />
                  </span>
                  <span className="text-sm font-semibold tabular text-zinc-300">0{i + 1}</span>
                </div>
                <h3 className="mt-6 text-lg font-semibold text-zinc-950">{s.title}</h3>
                <p className="mt-1.5 text-sm leading-relaxed text-zinc-500">{s.body}</p>
              </li>
            ))}
          </ol>
        </section>

        <section className="mx-auto max-w-6xl px-5 pb-24 pt-6">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {FEATURES.map((f) => (
              <div key={f.id} id={f.id === "privacy" ? "privacy" : undefined} className="scroll-mt-8 rounded-3xl border border-black/[0.06] bg-white p-6 shadow-soft">
                <f.icon className="h-5 w-5 text-brand-600" aria-hidden />
                <h3 className="mt-5 font-semibold text-zinc-950">{f.title}</h3>
                <p className="mt-1.5 text-sm leading-relaxed text-zinc-500">{f.body}</p>
              </div>
            ))}
          </div>
        </section>
      </main>

      <footer className="border-t border-black/[0.06] bg-white">
        <div className="mx-auto flex max-w-6xl flex-col gap-1 px-5 py-6 text-xs text-zinc-500 sm:flex-row sm:items-center sm:justify-between">
          <span className="flex items-center gap-2 font-medium text-zinc-700">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/icon.svg" alt="" className="h-5 w-5 rounded-md" /> BheedMeter
          </span>
          <span>Prototype for Pune Metro · No video is stored — only anonymous counts.</span>
        </div>
      </footer>
    </div>
  );
}
