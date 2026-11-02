"use client";

import { useSearchParams } from "next/navigation";
import type { ReactNode } from "react";

import LandingRailsPage from "./LandingRailsPage";

/**
 * Tab 32, Landing rails (#4219): `/brands?tab=landing-rails` with the
 * `landing-rails` design-mix piece on. Only the Landing rails tab is redesigned;
 * every other Brands tab keeps today's page (`legacy`). The switch line in
 * brands/page.tsx stays.
 */
export default function LandingRailsRoute({ legacy }: { legacy: ReactNode }) {
  const searchParams = useSearchParams();
  if (searchParams.get("tab") === "landing-rails") {
    return <LandingRailsPage />;
  }
  return <>{legacy}</>;
}
