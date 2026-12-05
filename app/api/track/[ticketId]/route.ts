import { buildRiderView, findTicket } from "@/lib/rider";
import { json, notFound } from "@/lib/http";

export const dynamic = "force-dynamic";

/** GET → RiderView: ticket + next train at that station + recommendation */
export async function GET(_req: Request, { params }: { params: Promise<{ ticketId: string }> }) {
  const { ticketId } = await params;
  const ticket = await findTicket(decodeURIComponent(ticketId));
  if (!ticket) return notFound(`unknown ticket ${ticketId}`);
  try {
    return json(await buildRiderView(ticket));
  } catch (e) {
    console.error("[track]", e);
    return json({ error: "unavailable", message: "Live data temporarily unavailable" }, { status: 503 });
  }
}
