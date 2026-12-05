import type { Ticket } from "@/lib/schemas";
import { DEMO_TICKET_ID } from "./config";

export type TicketRow = Omit<Ticket, "track_url">;

/** Always available, on every serverless instance. */
export const DEMO_TICKET: TicketRow = {
  ticket_id: DEMO_TICKET_ID,
  station_id: "CIVIL_COURT",
  destination_id: "MAAN",
  direction: "towards_maan",
  platform: "2",
  language: "mr",
  phone: null,
  created_at: "2026-12-05T11:15:00+05:30",
};

/** A few extra demo tickets so judges can try other stations / directions. */
export const EXTRA_DEMO_TICKETS: TicketRow[] = [
  { ...DEMO_TICKET, ticket_id: "DEMO-TICKET-002", station_id: "SHIVAJINAGAR", language: "en" },
  { ...DEMO_TICKET, ticket_id: "DEMO-TICKET-003", station_id: "WAKAD_CHOWK", destination_id: "PCMC", direction: "towards_pcmc", platform: "1", language: "hi" },
];

export function builtinTicket(id: string): TicketRow | null {
  return [DEMO_TICKET, ...EXTRA_DEMO_TICKETS].find((t) => t.ticket_id === id) ?? null;
}

export function appUrl(): string {
  const explicit = process.env.NEXT_PUBLIC_APP_URL;
  if (explicit) return explicit.replace(/\/$/, "");
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
  if (process.env.VERCEL_URL) return `https://${process.env.VERCEL_URL}`;
  return "http://localhost:3000";
}

export function withTrackUrl(t: TicketRow, base: string = appUrl()): Ticket {
  return { ...t, track_url: `${base}/track/${encodeURIComponent(t.ticket_id)}` };
}

export function newTicketId(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let s = "";
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  for (const b of bytes) s += alphabet[b % alphabet.length];
  return `BM-${s}`;
}
