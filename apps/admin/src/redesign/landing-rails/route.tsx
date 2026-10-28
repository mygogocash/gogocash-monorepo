"use client";

import type { ReactNode } from "react";

/**
 * Tab 32, Landing rails (#4219): `/brands?tab=landing-rails` with the
 * `landing-rails` design-mix piece on. Pre-wired by #4357: until #4219 builds
 * the page, this stub hands back today's page (`legacy`) for every tab of the
 * route. The page ticket replaces this file; the switch line in the route's
 * page.tsx stays.
 */
export default function LandingRailsRoute({ legacy }: { legacy: ReactNode }) {
  return <>{legacy}</>;
}
