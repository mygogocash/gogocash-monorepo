"use client";

import type { ReactNode } from "react";

/**
 * Tab 50, Campaigns and email (#4239): `/notifications` with no `?tab=`,
 * `?tab=members`, or any `?tab=` the hub does not know (today's Campaigns and
 * Member emails tabs; NotificationsHub sends unknown tabs to Campaigns) with
 * the `campaigns` design-mix piece on. Pre-wired by #4357: until #4239 builds the
 * page, this stub hands back today's page (`legacy`) for every tab of the
 * route. The page ticket replaces this file; the switch line in the route's
 * page.tsx stays.
 */
export default function CampaignsRoute({ legacy }: { legacy: ReactNode }) {
  return <>{legacy}</>;
}
