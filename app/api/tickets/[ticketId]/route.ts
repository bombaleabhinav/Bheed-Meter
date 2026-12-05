import { Ticket } from "@/lib/schemas";
import { findTicket } from "@/lib/rider";
import { withTrackUrl } from "@/lib/mock/tickets";
import { json, notFound, requestOrigin } from "@/lib/http";

export const dynamic = "force-dynamic";

/** GET → Ticket */
export async function GET(req: Request, { params }: { params: Promise<{ ticketId: string }> }) {
  const { ticketId } = await params;
  const row = await findTicket(decodeURIComponent(ticketId));
  if (!row) return notFound(`unknown ticket ${ticketId}`);
  const base = process.env.NEXT_PUBLIC_APP_URL?.trim() || requestOrigin(req);
  return json(Ticket.parse(withTrackUrl(row, base.replace(/\/$/, ""))));
}
