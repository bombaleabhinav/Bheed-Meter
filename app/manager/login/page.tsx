import type { Metadata } from "next";
import { LoginForm } from "@/components/manager/LoginForm";
import { safeNextPath, shownDemoPasscode } from "@/lib/auth";
import { supabasePublicConfig } from "@/lib/supabase/env";

export const metadata: Metadata = { title: "Manager sign-in" };
export const dynamic = "force-dynamic";

const ERRORS: Record<string, string> = {
  not_allowed: "That Google account isn’t on the control-room allowlist. Ask an admin to add it, or use the demo passcode.",
  oauth: "Google sign-in didn’t complete. Please try again.",
  not_configured: "Google sign-in isn’t configured on this server.",
};

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string | string[]; error?: string | string[] }> }) {
  const sp = await searchParams;
  const one = (v?: string | string[]) => (Array.isArray(v) ? v[0] : v);
  const err = one(sp.error);
  // Runtime config is passed as props so it also works on Cloud Run, where NEXT_PUBLIC_* may only exist at runtime.
  return <LoginForm next={safeNextPath(one(sp.next))} supabase={supabasePublicConfig()} initialError={err ? (ERRORS[err] ?? "Sign-in failed.") : null} demoPasscode={shownDemoPasscode()} />;
}
