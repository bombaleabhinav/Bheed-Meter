"use client";
import { useState } from "react";
import Link from "next/link";
import { createBrowserClient } from "@supabase/ssr";
import { KeyRound, Loader2, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

interface Props {
  next: string;
  supabase: { url: string; anonKey: string } | null;
  initialError: string | null;
  /** Shown as a hint only when the server still uses the public demo passcode. */
  demoPasscode?: string | null;
}

export function LoginForm({ next, supabase, initialError, demoPasscode = null }: Props) {
  const [passcode, setPasscode] = useState("");
  const [error, setError] = useState<string | null>(initialError);
  const [busy, setBusy] = useState<"passcode" | "google" | null>(null);
  const [showPasscode, setShowPasscode] = useState(!supabase);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy("passcode");
    setError(null);
    try {
      const res = await fetch("/api/auth", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ passcode }),
      });
      if (!res.ok) {
        setError(res.status === 401 ? "Incorrect passcode." : `Sign-in failed (HTTP ${res.status}).`);
        return;
      }
      window.location.href = next;
    } catch {
      setError("Network error — try again.");
    } finally {
      setBusy(null);
    }
  }

  async function google() {
    if (!supabase) return;
    setBusy("google");
    setError(null);
    try {
      const sb = createBrowserClient(supabase.url, supabase.anonKey);
      const { error: err } = await sb.auth.signInWithOAuth({
        provider: "google",
        options: {
          redirectTo: `${window.location.origin}/auth/callback?next=${encodeURIComponent(next)}`,
          queryParams: { prompt: "select_account" },
        },
      });
      if (err) throw err;
      // Browser is now navigating to Google.
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn’t start Google sign-in.");
      setBusy(null);
    }
  }

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-background p-4 text-foreground">
      <div className="w-full max-w-sm animate-rise space-y-5 rounded-3xl border border-black/[0.06] bg-card p-7 shadow-float">
        <div className="flex items-center gap-3">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/icon.svg" alt="" className="h-10 w-10 rounded-lg" />
          <div>
            <h1 className="text-xl font-semibold tracking-tight">Control room sign-in</h1>
            <p className="text-sm text-muted-foreground">BheedMeter · Pune Metro</p>
          </div>
        </div>

        {error && (
          <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-700">
            {error}
          </p>
        )}

        {supabase && (
          <div className="space-y-2">
            <Button type="button" variant="outline" className="h-12 w-full text-[15px] shadow-soft" onClick={() => void google()} disabled={busy !== null}>
              {busy === "google" ? <Loader2 className="animate-spin" /> : <GoogleMark />}
              Continue with Google
            </Button>
            <p className="text-center text-xs text-muted-foreground">New here? Continuing with Google creates your account.</p>
          </div>
        )}

        {supabase && !showPasscode ? (
          <button type="button" className="flex w-full items-center justify-center gap-1.5 text-xs text-muted-foreground hover:text-foreground" onClick={() => setShowPasscode(true)}>
            <KeyRound className="h-3.5 w-3.5" aria-hidden /> Use the demo passcode instead
          </button>
        ) : (
          <form onSubmit={submit} className="space-y-4">
            {supabase && (
              <div className="flex items-center gap-3 text-xs text-muted-foreground">
                <span className="h-px flex-1 bg-border" /> or <span className="h-px flex-1 bg-border" />
              </div>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="passcode">Manager passcode</Label>
              <Input id="passcode" type="password" autoComplete="current-password" autoFocus={!supabase} value={passcode} onChange={(e) => setPasscode(e.target.value)} required />
            </div>
            <Button type="submit" size="lg" className="w-full" disabled={busy !== null || !passcode}>
              {busy === "passcode" ? <Loader2 className="animate-spin" /> : <Lock />} Sign in with passcode
            </Button>
            {demoPasscode && (
              <p className="text-center text-xs text-muted-foreground">
                Demo passcode: <code className="rounded-md bg-muted px-1.5 py-0.5">{demoPasscode}</code>
              </p>
            )}
          </form>
        )}
      </div>
      <Link href="/" className="mt-6 text-sm text-muted-foreground transition-colors hover:text-foreground">
        ← Back to BheedMeter
      </Link>
    </div>
  );
}

function GoogleMark() {
  return (
    <svg viewBox="0 0 48 48" className="h-5 w-5" aria-hidden>
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
      <path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
    </svg>
  );
}
