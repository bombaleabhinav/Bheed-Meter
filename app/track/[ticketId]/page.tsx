import type { Metadata } from "next";
import { RiderApp } from "@/components/rider/RiderApp";

export const metadata: Metadata = { title: "Your train" };

export default async function TrackPage({ params }: { params: Promise<{ ticketId: string }> }) {
  const { ticketId } = await params;
  return <RiderApp ticketId={decodeURIComponent(ticketId)} />;
}
