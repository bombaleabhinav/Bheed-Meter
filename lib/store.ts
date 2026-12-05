import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { Alert, Camera, SnapshotDoor, Level, Ticket } from "@/lib/schemas";

/**
 * Persistence layer.
 * - If SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY are set → Supabase (Postgres).
 * - Otherwise → module-level Maps (per serverless instance; demo only).
 * Every call degrades to the in-memory store if Supabase errors, so the app never breaks.
 */

export const CoachReading = z.object({
  train_id: z.string(),
  coach_no: z.number().int().min(1),
  camera_id: z.string(),
  people: z.number().int().nonnegative(),
  seats_total: z.number().int().positive(),
  seats_free: z.number().int().nonnegative(),
  load_pct: z.number(),
  level: Level,
  doors: z.array(SnapshotDoor),
  alerts: z.array(Alert),
  updated_at: z.string(),
});
export type CoachReading = z.infer<typeof CoachReading>;

/** Readings older than this are ignored and the simulator takes over again. */
export const READING_TTL_MS = 10 * 60_000;

type TicketRow = Omit<Ticket, "track_url">;

const mem = {
  tickets: new Map<string, TicketRow>(),
  cameras: new Map<string, Camera>(),
  readings: new Map<string, CoachReading>(),
};

let client: SupabaseClient | null | undefined;
function sb(): SupabaseClient | null {
  if (client !== undefined) return client;
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  client = url && key ? createClient(url, key, { auth: { persistSession: false } }) : null;
  return client;
}

export function storageMode(): "supabase" | "memory" {
  return sb() ? "supabase" : "memory";
}

function warn(op: string, err: unknown) {
  console.warn(`[store] Supabase ${op} failed, using in-memory fallback:`, err instanceof Error ? err.message : err);
}

/* ------------------------------- tickets ------------------------------- */

export async function saveTicket(t: TicketRow): Promise<void> {
  mem.tickets.set(t.ticket_id, t);
  const db = sb();
  if (!db) return;
  const { error } = await db.from("tickets").upsert(t);
  if (error) warn("saveTicket", error.message);
}

export async function loadTicket(id: string): Promise<TicketRow | null> {
  const db = sb();
  if (db) {
    const { data, error } = await db.from("tickets").select("*").eq("ticket_id", id).maybeSingle();
    if (error) warn("loadTicket", error.message);
    else if (data) {
      const parsed = Ticket.omit({ track_url: true }).safeParse(data);
      if (parsed.success) return parsed.data;
    }
  }
  return mem.tickets.get(id) ?? null;
}

/* ------------------------------- cameras ------------------------------- */

export async function saveCamera(c: Camera): Promise<void> {
  mem.cameras.set(c.camera_id, c);
  const db = sb();
  if (!db) return;
  const { error } = await db.from("cameras").upsert(c);
  if (error) warn("saveCamera", error.message);
}

export async function listCameras(trainId?: string): Promise<Camera[]> {
  const db = sb();
  if (db) {
    let q = db.from("cameras").select("*").order("created_at", { ascending: false }).limit(100);
    if (trainId) q = q.eq("train_id", trainId);
    const { data, error } = await q;
    if (error) warn("listCameras", error.message);
    else if (data) return z.array(Camera).catch([]).parse(data);
  }
  return [...mem.cameras.values()].filter((c) => !trainId || c.train_id === trainId);
}

/* ---------------------------- coach readings --------------------------- */

export async function saveReading(r: CoachReading): Promise<void> {
  mem.readings.set(`${r.train_id}:${r.coach_no}`, r);
  const db = sb();
  if (!db) return;
  const { error } = await db.from("coach_readings").upsert(r, { onConflict: "train_id,coach_no" });
  if (error) warn("saveReading", error.message);
}

/** Fresh readings (within READING_TTL_MS) for a train, keyed by coach_no. */
export async function loadReadings(trainId: string, now: number = Date.now()): Promise<Map<number, CoachReading>> {
  let rows: CoachReading[] = [...mem.readings.values()].filter((r) => r.train_id === trainId);
  const db = sb();
  if (db) {
    const { data, error } = await db.from("coach_readings").select("*").eq("train_id", trainId);
    if (error) warn("loadReadings", error.message);
    else if (data) rows = z.array(CoachReading).catch([]).parse(data);
  }
  const out = new Map<number, CoachReading>();
  for (const r of rows) {
    if (now - Date.parse(r.updated_at) <= READING_TTL_MS) out.set(r.coach_no, r);
  }
  return out;
}

/* ------------------------- rider focus (control room) ------------------------- */

/** How long a control-room coach pick lasts without a refresh (the dashboard re-sends it every minute). */
export const FOCUS_TTL_MS = 5 * 60_000;
const focus = new Map<string, { coach_no: number; at: number }>();

/**
 * The coach the manager has selected on the dashboard for `trainId`; riders of that train are told to
 * board it. Memory only (per server instance, like the demo store): it is short-lived UI state.
 */
export function setRiderFocus(trainId: string, coachNo: number | null, now: number = Date.now()): void {
  if (coachNo == null) focus.delete(trainId);
  else focus.set(trainId, { coach_no: coachNo, at: now });
}

export function getRiderFocus(trainId: string, now: number = Date.now()): number | null {
  const f = focus.get(trainId);
  if (!f) return null;
  if (now - f.at > FOCUS_TTL_MS) {
    focus.delete(trainId);
    return null;
  }
  return f.coach_no;
}
