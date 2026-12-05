import type { Metadata } from "next";
import { Dashboard } from "@/components/manager/Dashboard";

export const metadata: Metadata = { title: "Manager dashboard" };

/** Protected by middleware.ts (passcode cookie). */
export default function ManagerPage() {
  return <Dashboard />;
}
