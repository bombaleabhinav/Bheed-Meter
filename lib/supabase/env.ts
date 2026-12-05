/**
 * Supabase Auth config (Google sign-in). Edge-safe — used by middleware too.
 * Public values only: the anon key is designed to be exposed to browsers.
 */
export function supabasePublicConfig(): { url: string; anonKey: string } | null {
  const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || "").trim();
  // NEXT_PUBLIC_* is inlined at build time; SUPABASE_ANON_KEY is read at runtime (e.g. Cloud Run env vars).
  const anonKey = (process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY || "").trim();
  return url && anonKey ? { url, anonKey } : null;
}

/**
 * MANAGER_ALLOWED_EMAILS: comma-separated emails and/or "@domain" entries.
 * Empty → any Google account may sign up (fine for a demo, not for production).
 */
export function isEmailAllowed(email: string | null | undefined, list: string | undefined = process.env.MANAGER_ALLOWED_EMAILS): boolean {
  if (!email) return false;
  const entries = (list || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (entries.length === 0) return true;
  const e = email.toLowerCase();
  return entries.some((x) => (x.startsWith("@") ? e.endsWith(x) : e === x));
}
