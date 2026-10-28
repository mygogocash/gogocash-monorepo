"use client";

import type { ReactNode } from "react";

/**
 * Tab 31, Top brands (#4218): `/brands?tab=top-brands` with the `top-brands`
 * design-mix piece on. Pre-wired by #4357: until #4218 builds the page, this
 * stub hands back today's page (`legacy`) for every tab of the route. The page
 * ticket replaces this file; the switch line in the route's page.tsx stays.
 */
export default function TopBrandsRoute({ legacy }: { legacy: ReactNode }) {
  return <>{legacy}</>;
}
