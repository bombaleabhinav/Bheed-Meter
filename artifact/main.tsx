/**
 * Static demo build of BheedMeter (a single self-contained page, no server).
 * Same React components as the Next.js app; /api/* is answered in the browser by ./mockApi.
 * Views: #home (website), #rider (rider / user), #admin (control room / admin).
 */
import "./mockApi";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Globe, LayoutDashboard, Smartphone } from "lucide-react";
import Landing from "@/app/page";
import { RiderApp } from "@/components/rider/RiderApp";
import { Dashboard } from "@/components/manager/Dashboard";
import { DEMO_TICKET_ID } from "@/lib/mock/config";
import { cn } from "@/lib/utils";
import { toHash } from "./shims/next-link";

type View = "home" | "rider" | "admin";
const VIEWS: View[] = ["home", "rider", "admin"];
const viewFromHash = (): View | null => {
  const h = location.hash.replace(/^#/, "");
  return (VIEWS as string[]).includes(h) ? (h as View) : null;
};

(window as unknown as { __BM_NAVIGATE__: (path: string) => void }).__BM_NAVIGATE__ = (path) => {
  // Signing out of the demo control room returns to the website.
  location.hash = path.startsWith("/manager/login") ? "#home" : toHash(path);
};

function App() {
  const [view, setView] = useState<View>(() => viewFromHash() ?? "home");
  useEffect(() => {
    const on = () => {
      const v = viewFromHash();
      if (v) {
        setView(v);
        window.scrollTo(0, 0);
      }
    };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);

  return (
    <>
      {view === "home" && <Landing />}
      {view === "rider" && <RiderApp ticketId={DEMO_TICKET_ID} />}
      {view === "admin" && <Dashboard />}
      <ViewSwitcher view={view} />
    </>
  );
}

function ViewSwitcher({ view }: { view: View }) {
  const items: Array<{ id: View; label: string; icon: typeof Globe }> = [
    { id: "home", label: "Website", icon: Globe },
    { id: "rider", label: "Rider", icon: Smartphone },
    { id: "admin", label: "Control room", icon: LayoutDashboard },
  ];
  return (
    <nav
      aria-label="Demo views"
      className="fixed z-50 flex gap-1 rounded-full border border-black/10 bg-white/95 p-1 shadow-float backdrop-blur"
      style={{ left: "max(12px, env(safe-area-inset-left, 0px))", bottom: "calc(12px + env(safe-area-inset-bottom, 0px))" }}
    >
      {items.map((it) => (
        <a
          key={it.id}
          href={`#${it.id}`}
          aria-current={view === it.id ? "page" : undefined}
          className={cn(
            "flex h-9 items-center gap-1.5 rounded-full px-3 text-xs font-semibold transition-colors",
            view === it.id ? "bg-zinc-950 text-white" : "text-zinc-600 hover:bg-zinc-100",
          )}
        >
          <it.icon className="h-3.5 w-3.5" aria-hidden />
          <span className={cn(view === it.id ? "inline" : "hidden sm:inline")}>{it.label}</span>
        </a>
      ))}
    </nav>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
