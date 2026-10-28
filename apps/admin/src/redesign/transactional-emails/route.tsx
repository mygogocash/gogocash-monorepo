"use client";

import type { ReactNode } from "react";

/**
 * Tab 79, Transactional emails (#4271): `/notifications?tab=catalog` (today's
 * "Transactional catalog" tab) with the `transactional-emails` design-mix
 * piece on. Pre-wired by #4357: until #4271 builds the page, this stub hands
 * back today's page (`legacy`) for every tab of the route. The page ticket
 * replaces this file; the switch line in the route's page.tsx stays.
 */
export default function TransactionalEmailsRoute({
  legacy,
}: {
  legacy: ReactNode;
}) {
  return <>{legacy}</>;
}
