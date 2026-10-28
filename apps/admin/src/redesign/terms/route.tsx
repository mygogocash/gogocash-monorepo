"use client";

import type { ReactNode } from "react";

/**
 * Tab 38, Terms by category (#4226): `/brands?tab=policy` (today's "Policy
 * Management" tab) with the `terms` design-mix piece on. Pre-wired by #4357:
 * until #4226 builds the page, this stub hands back today's page (`legacy`)
 * for every tab of the route. The page ticket replaces this file; the switch
 * line in the route's page.tsx stays.
 */
export default function TermsRoute({ legacy }: { legacy: ReactNode }) {
  return <>{legacy}</>;
}
