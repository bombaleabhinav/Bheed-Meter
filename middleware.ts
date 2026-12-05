import { NextResponse, type NextRequest } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { AUTH_COOKIE, isAuthed } from "@/lib/auth";
import { isEmailAllowed, supabasePublicConfig } from "@/lib/supabase/env";

/**
 * Gate for the manager dashboard and its (Gemini / inference) APIs.
 * Access is granted by either
 *  - a Supabase session from "Continue with Google" (email must pass MANAGER_ALLOWED_EMAILS), or
 *  - the demo passcode cookie (MANAGER_PASSCODE).
 * The Supabase session cookies are refreshed here on every gated request.
 */
export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (pathname.startsWith("/manager/login")) return NextResponse.next();

  let res = NextResponse.next({ request: req });
  let authed = await isAuthed(req.cookies.get(AUTH_COOKIE)?.value);
  let denied = false;

  const cfg = supabasePublicConfig();
  if (!authed && cfg) {
    const sb = createServerClient(cfg.url, cfg.anonKey, {
      cookies: {
        getAll: () => req.cookies.getAll(),
        setAll: (list) => {
          for (const { name, value } of list) req.cookies.set(name, value);
          res = NextResponse.next({ request: req });
          for (const { name, value, options } of list) res.cookies.set(name, value, options);
        },
      },
    });
    try {
      const { data } = await sb.auth.getUser();
      if (data.user) {
        if (isEmailAllowed(data.user.email)) authed = true;
        else denied = true;
      }
    } catch (e) {
      console.warn("[middleware] supabase getUser failed:", e);
    }
  }

  if (authed) return res;

  const out = pathname.startsWith("/api/")
    ? NextResponse.json(
        { error: denied ? "forbidden" : "unauthorized", message: denied ? "This account is not allowed" : "Sign in required" },
        { status: denied ? 403 : 401 },
      )
    : (() => {
        const url = req.nextUrl.clone();
        url.pathname = "/manager/login";
        url.search = "";
        url.searchParams.set("next", pathname);
        if (denied) url.searchParams.set("error", "not_allowed");
        return NextResponse.redirect(url);
      })();
  for (const c of res.cookies.getAll()) out.cookies.set(c);
  return out;
}

export const config = {
  matcher: ["/manager/:path*", "/api/analyze", "/api/chat", "/api/insights/:path*", "/api/cameras", "/api/ingest", "/api/live", "/api/focus", "/api/verify"],
};
