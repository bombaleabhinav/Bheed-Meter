import { CreateTicketRequest, Ticket } from "@/lib/schemas";
import { STATION_BY_ID, directionFor, istIso, platformFor } from "@/lib/mock/config";
import { newTicketId, withTrackUrl } from "@/lib/mock/tickets";
import { saveTicket } from "@/lib/store";
import { badRequest, json, readJson, requestOrigin } from "@/lib/http";

export const dynamic = "force-dynamic";

/** POST { station_id, destination_id, language, phone? } → Ticket (called by the WhatsApp bot) */
export async function POST(req: Request) {
  const parsed = CreateTicketRequest.safeParse(await readJson(req));
  if (!parsed.success) return badRequest(parsed.error);
  const { station_id, destination_id, language, phone } = parsed.data;
  if (!STATION_BY_ID[station_id]) return badRequest(`unknown station_id ${station_id}`);
  if (!STATION_BY_ID[destination_id]) return badRequest(`unknown destination_id ${destination_id}`);
  if (station_id === destination_id) return badRequest("station_id and destination_id must differ");

  const direction = directionFor(station_id, destination_id);
  const row = {
    ticket_id: newTicketId(),
    station_id,
    destination_id,
    direction,
    platform: platformFor(direction),
    language,
    phone: phone ?? null,
    created_at: istIso(),
  };
  await saveTicket(row);
  const base = process.env.NEXT_PUBLIC_APP_URL?.trim() || requestOrigin(req);
  return json(Ticket.parse(withTrackUrl(row, base.replace(/\/$/, ""))), { status: 201 });
}
