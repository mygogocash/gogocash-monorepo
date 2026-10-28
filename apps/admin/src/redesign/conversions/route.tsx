"use client";

import type { ReactNode } from "react";

/**
 * Tab 20, Conversion lists (#4205): `/conversion` (any `?tab=` except
 * `created`) with the `conversions` design-mix piece on. Pre-wired by #4357:
 * until #4205 builds the page, this stub hands back today's page (`legacy`)
 * for every tab of the route. The page ticket replaces this file; the switch
 * line in the route's page.tsx stays.
 */
export default function ConversionsRoute({ legacy }: { legacy: ReactNode }) {
  return <>{legacy}</>;
}
