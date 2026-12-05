import { NextResponse } from "next/server";
import { safeNextPath } from "@/lib/auth";
import { requestOrigin } from "@/lib/http";
import { isEmailAllowed } from "@/lib/supabase/env";
import { supabaseAuthClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/** OAuth (PKCE) return URL for "Continue with Google". First sign-in creates the Supabase user. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const origin = requestOrigin(req);
  const next = safeNextPath(url.searchParams.get("next"));
  const fail = (code: string) => NextResponse.redirect(`${origin}/manager/login?error=${code}&next=${encodeURIComponent(next)}`);

  const code = url.searchParams.get("code");
  if (!code) return fail("oauth");
  const sb = await supabaseAuthClient();
  if (!sb) return fail("not_configured");

  const { data, error } = await sb.auth.exchangeCodeForSession(code);
  if (error) {
    console.warn("[auth/callback]", error.message);
    return fail("oauth");
  }
  if (!isEmailAllowed(data.user?.email)) {
    await sb.auth.signOut();
    return fail("not_allowed");
  }
  return NextResponse.redirect(`${origin}${next}`);
}
