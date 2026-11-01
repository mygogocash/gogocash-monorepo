"use client";

import { useSearchParams } from "next/navigation";
import type { ReactNode } from "react";

import TermsPage from "./TermsPage";

/**
 * Tab 38, Terms by category (#4226): `/brands?tab=policy` (today's "Policy
 * Management" tab) with the `terms` design-mix piece on. Only the policy tab
 * is redesigned; every other Brands tab keeps today's page (`legacy`). The
 * switch line in brands/page.tsx stays.
 */
export default function TermsRoute({ legacy }: { legacy: ReactNode }) {
  const searchParams = useSearchParams();
  if (searchParams.get("tab") === "policy") {
    return <TermsPage />;
  }
  return <>{legacy}</>;
}
