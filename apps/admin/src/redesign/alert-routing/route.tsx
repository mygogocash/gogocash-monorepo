"use client";

import type { ReactNode } from "react";

/**
 * Tab 78, Alert routing (#4270): `/notifications?tab=ops` (today's "Ops
 * routing" tab) with the `alert-routing` design-mix piece on. Pre-wired by
 * #4357: until #4270 builds the page, this stub hands back today's page
 * (`legacy`) for every tab of the route. The page ticket replaces this file;
 * the switch line in the route's page.tsx stays.
 */
export default function AlertRoutingRoute({ legacy }: { legacy: ReactNode }) {
  return <>{legacy}</>;
}
