"use client";

import { useSearchParams } from "next/navigation";
import type { ReactNode } from "react";

import TrackingLinksPage from "./TrackingLinksPage";

/**
 * Tab 40, User tracking links (#4228): `/brands?tab=deeplink` with the
 * `tracking-links` design-mix piece on. Only the deeplink tab is redesigned;
 * every other Brands tab keeps today's page (`legacy`). The switch line in
 * brands/page.tsx stays.
 */
export default function TrackingLinksRoute({ legacy }: { legacy: ReactNode }) {
  const searchParams = useSearchParams();
  if (searchParams.get("tab") === "deeplink") {
    return <TrackingLinksPage />;
  }
  return <>{legacy}</>;
}
