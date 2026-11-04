"use client";

import { useSearchParams } from "next/navigation";
import type { ReactNode } from "react";

import CommissionPage from "./CommissionPage";

/**
 * Tab 36, Commission (#4224): `/brands?tab=commission` with the `commission`
 * design-mix piece on. Only the Commission tab is redesigned; every other
 * Brands tab keeps today's page (`legacy`). The switch line in brands/page.tsx
 * stays.
 */
export default function CommissionRoute({ legacy }: { legacy: ReactNode }) {
  const searchParams = useSearchParams();
  if (searchParams.get("tab") === "commission") {
    return <CommissionPage />;
  }
  return <>{legacy}</>;
}
