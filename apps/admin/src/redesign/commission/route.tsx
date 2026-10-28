"use client";

import type { ReactNode } from "react";

/**
 * Tab 36, Commission (#4224): `/brands?tab=commission` with the `commission`
 * design-mix piece on. Pre-wired by #4357: until #4224 builds the page, this
 * stub hands back today's page (`legacy`) for every tab of the route. The page
 * ticket replaces this file; the switch line in the route's page.tsx stays.
 */
export default function CommissionRoute({ legacy }: { legacy: ReactNode }) {
  return <>{legacy}</>;
}
