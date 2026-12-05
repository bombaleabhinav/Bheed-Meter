import "server-only";
import { RiderView, type Ticket } from "@/lib/schemas";
import { STATION_BY_ID, istIso, levelFor } from "@/lib/mock/config";
import { upcomingTrains } from "@/lib/mock/snapshot";
import { builtinTicket, type TicketRow } from "@/lib/mock/tickets";
import { doorStates, recommend } from "@/lib/recommend";
import { getSnapshot } from "@/lib/train";
import { riderReason } from "@/lib/gemini";
import { getRiderFocus, loadTicket } from "@/lib/store";

/** Trains closer than this are treated as departed → roll over to the following train. */
const DEPARTED_THRESHOLD_S = 5;

export async function findTicket(id: string): Promise<TicketRow | null> {
  const builtin = builtinTicket(id);
  if (builtin) return builtin;
  try {
    return await loadTicket(id);
  } catch {
    return null;
  }
}

export async function buildRiderView(ticket: Pick<Ticket, "ticket_id" | "station_id" | "platform" | "direction" | "language">, now = Date.now()): Promise<RiderView> {
  const station = STATION_BY_ID[ticket.station_id];
  if (!station) throw new Error(`unknown station ${ticket.station_id}`);

  const upcoming = upcomingTrains(ticket.station_id, ticket.direction, now).filter(
    (u) => u.eta_seconds > DEPARTED_THRESHOLD_S && Number.isFinite(u.eta_seconds),
  );
  const next = upcoming[0];
  const following = upcoming[1];

  const base = {
    ticket: {
      ticket_id: ticket.ticket_id,
      station_id: ticket.station_id,
      platform: ticket.platform,
      direction: ticket.direction,
      language: ticket.language,
    },
    station: { id: station.id, name: station.name, platform_side: station.platform_side },
  };

  if (!next) {
    return RiderView.parse({ ...base, next_train: null, following_train: null, recommendation: null, updated_at: istIso(now) });
  }

  const snap = await getSnapshot(next.train.train_id, now);
  if (!snap) {
    return RiderView.parse({ ...base, next_train: null, following_train: null, recommendation: null, updated_at: istIso(now) });
  }
  const { snapshot } = snap;
  // The control room's selected coach (dashboard, "Riders follow selection") overrides the automatic pick.
  const rec = recommend(snapshot.coaches, { coachNo: getRiderFocus(snapshot.train_id, now) });
  const reason = rec ? await riderReason(rec, snapshot) : null;

  const avgLoad = snapshot.coaches.reduce((a, c) => a + c.load_pct, 0) / Math.max(1, snapshot.coaches.length);

  return RiderView.parse({
    ...base,
    next_train: {
      train_id: snapshot.train_id,
      eta_seconds: next.eta_seconds,
      level: levelFor(avgLoad),
      coaches: snapshot.coaches.map((c) => ({
        coach_no: c.coach_no,
        load_pct: c.load_pct,
        level: c.level,
        seats_free: c.seats_free,
        doors: doorStates(c, rec),
      })),
    },
    following_train: following ? { train_id: following.train.train_id, eta_seconds: following.eta_seconds } : null,
    recommendation: rec && reason ? { ...rec, reason: reason.reason } : null,
    updated_at: snapshot.updated_at,
  });
}
