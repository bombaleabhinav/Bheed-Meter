export const dynamic = "force-dynamic";

/**
 * 204 when the caller is a signed-in manager. Gated by middleware.ts, so signed-out callers get 401.
 * Caddy's forward_auth uses this to protect the inference API (/infer/*) with the dashboard's login.
 */
export function GET() {
  return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
}
