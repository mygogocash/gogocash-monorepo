"use client";

import { useSearchParams } from "next/navigation";
import type { ReactNode } from "react";

import AlertRoutingPage from "./AlertRoutingPage";

/**
 * Tab 78, Alert routing (#4270): `/notifications?tab=ops` with the
 * `alert-routing` design-mix piece on. Only the Ops routing tab is redesigned;
 * every other Notifications tab keeps today's page (`legacy`).
 */
export default function AlertRoutingRoute({ legacy }: { legacy: ReactNode }) {
  const searchParams = useSearchParams();
  if (searchParams.get("tab") === "ops") {
    return <AlertRoutingPage />;
  }
  return <>{legacy}</>;
}
