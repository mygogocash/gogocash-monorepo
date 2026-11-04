"use client";

import { useSearchParams } from "next/navigation";
import type { ReactNode } from "react";

import TopBrandsPage from "./TopBrandsPage";

/**
 * Tab 31, Top brands (#4218): `/brands?tab=top-brands` with the `top-brands`
 * design-mix piece on. Only the Top brands tab is redesigned; every other
 * Brands tab keeps today's page (`legacy`). The switch line in brands/page.tsx
 * stays.
 */
export default function TopBrandsRoute({ legacy }: { legacy: ReactNode }) {
  const searchParams = useSearchParams();
  if (searchParams.get("tab") === "top-brands") {
    return <TopBrandsPage />;
  }
  return <>{legacy}</>;
}
