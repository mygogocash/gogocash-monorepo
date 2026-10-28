"use client";

import type { ReactNode } from "react";

/**
 * Tab 21, Created conversions (#4206): `/conversion?tab=created` with the
 * `created-conversions` design-mix piece on. Pre-wired by #4357: until #4206
 * builds the page, this stub hands back today's page (`legacy`) for every tab
 * of the route. The page ticket replaces this file; the switch line in the
 * route's page.tsx stays.
 */
export default function CreatedConversionsRoute({
  legacy,
}: {
  legacy: ReactNode;
}) {
  return <>{legacy}</>;
}
