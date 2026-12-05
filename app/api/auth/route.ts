import { z } from "zod";
import { cookies } from "next/headers";
import { AUTH_COOKIE, authToken, isAuthed, managerPasscode } from "@/lib/auth";
import { badRequest, json, readJson } from "@/lib/http";
import { isEmailAllowed } from "@/lib/supabase/env";
import { supabaseAuthClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const Body = z.object({ passcode: z.string().min(1).max(100) });

/** GET → who is signed in: { method: "google" | "passcode" | null, email?, name?, avatar_url? } */
export async function GET() {
  const sb = await supabaseAuthClient();
  if (sb) {
    const { data } = await sb.auth.getUser().catch(() => ({ data: { user: null } }));
    const u = data.user;
    if (u && isEmailAllowed(u.email)) {
      const meta = (u.user_metadata ?? {}) as Record<string, unknown>;
      return json({
        method: "google",
        email: u.email ?? null,
        name: typeof meta.full_name === "string" ? meta.full_name : typeof meta.name === "string" ? meta.name : null,
        avatar_url: typeof meta.avatar_url === "string" ? meta.avatar_url : null,
      });
    }
  }
  const store = await cookies();
  if (await isAuthed(store.get(AUTH_COOKIE)?.value)) return json({ method: "passcode" });
  return json({ method: null });
}

/** POST { passcode } → sets the demo passcode cookie. */
export async function POST(req: Request) {
  const parsed = Body.safeParse(await readJson(req));
  if (!parsed.success) return badRequest(parsed.error);
  if (parsed.data.passcode !== managerPasscode()) {
    return json({ error: "invalid_passcode", message: "Incorrect passcode" }, { status: 401 });
  }
  const res = json({ ok: true });
  res.cookies.set(AUTH_COOKIE, await authToken(), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 12,
  });
  return res;
}

/** DELETE → sign out of both the Supabase (Google) session and the passcode cookie. */
export async function DELETE() {
  const sb = await supabaseAuthClient();
  if (sb) await sb.auth.signOut().catch(() => undefined);
  const store = await cookies();
  store.set(AUTH_COOKIE, "", { path: "/", maxAge: 0 });
  return json({ ok: true });
}
