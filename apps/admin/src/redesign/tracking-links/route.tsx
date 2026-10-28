"use client";

import type { ReactNode } from "react";

/**
 * Tab 40, User tracking links (#4228): `/brands?tab=deeplink` (today's "User
 * tracking link" tab) with the `tracking-links` design-mix piece on.
 * Pre-wired by #4357: until #4228 builds the page, this stub hands back
 * today's page (`legacy`) for every tab of the route. The page ticket replaces
 * this file; the switch line in the route's page.tsx stays.
 */
export default function TrackingLinksRoute({ legacy }: { legacy: ReactNode }) {
  return <>{legacy}</>;
}
