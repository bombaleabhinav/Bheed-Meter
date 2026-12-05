import { NextResponse } from "next/server";
import type { ZodError } from "zod";

export function json<T>(data: T, init?: ResponseInit) {
  return NextResponse.json(data, {
    ...init,
    headers: { "cache-control": "no-store", ...(init?.headers ?? {}) },
  });
}

export function badRequest(error: ZodError | string) {
  const message = typeof error === "string" ? error : error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ");
  return json({ error: "bad_request", message }, { status: 400 });
}

export function notFound(message = "not found") {
  return json({ error: "not_found", message }, { status: 404 });
}

export async function readJson(req: Request): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    return null;
  }
}

/** Origin of the incoming request (used for track_url when NEXT_PUBLIC_APP_URL is unset). */
export function requestOrigin(req: Request): string {
  const h = req.headers;
  const host = h.get("x-forwarded-host") ?? h.get("host");
  const proto = h.get("x-forwarded-proto") ?? "https";
  return host ? `${proto}://${host}` : new URL(req.url).origin;
}
