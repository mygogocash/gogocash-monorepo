"use client";

import { useSearchParams } from "next/navigation";
import type { ReactNode } from "react";

import CampaignsPage from "./CampaignsPage";

/**
 * Tabs of /notifications this route hands back to today's page: `ops` (page
 * 78) and `catalog` (page 79) have their own tab routes. `members` opens this
 * page on Campaigns: board 1E is read only when a Super Admin opens it.
 */
const LEGACY_TABS = new Set(["ops", "catalog"]);

/**
 * Tab 50, Campaigns and email (#4239): `/notifications` with the `campaigns`
 * design-mix piece on. No tab, `campaigns` and any unknown tab are this page.
 * It has no Suspense of its own: the route page holds one with no fallback,
 * and a fallback that drew `legacy` could mount today's Member emails list,
 * which reads member emails on mount. The switch line in
 * notifications/page.tsx stays.
 */
export default function CampaignsRoute({ legacy }: { legacy: ReactNode }) {
  const tab = useSearchParams().get("tab");
  if (tab !== null && LEGACY_TABS.has(tab)) return <>{legacy}</>;
  return <CampaignsPage />;
}
