"use client";

import type { ReactNode } from "react";

/**
 * Tab 50, Campaigns and email (#4239): `/notifications` with any `?tab=`
 * except `ops` and `catalog` (today's Campaigns and Member emails tabs;
 * NotificationsHub sends no tab, `campaigns` and unknown tabs to Campaigns)
 * with the `campaigns` design-mix piece on. Pre-wired by #4357: until #4239 builds the
 * page, this stub hands back today's page (`legacy`) for every tab of the
 * route. The page ticket replaces this file; the switch line in the route's
 * page.tsx stays.
 */
export default function CampaignsRoute({ legacy }: { legacy: ReactNode }) {
  return <>{legacy}</>;
}
