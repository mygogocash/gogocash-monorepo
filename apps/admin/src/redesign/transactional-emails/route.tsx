"use client";

import { useSearchParams } from "next/navigation";
import { Suspense, type ReactNode } from "react";

import TransactionalEmailsPage from "./TransactionalEmailsPage";

/**
 * Tab 79, Transactional emails (#4271): `/notifications?tab=catalog` with the
 * `transactional-emails` design-mix piece on. Other tabs of this route keep
 * today's page (`legacy`). The switch line in notifications/page.tsx stays.
 */
function CatalogOrLegacy({ legacy }: { legacy: ReactNode }) {
  const tab = useSearchParams().get("tab");
  if (tab === "catalog") return <TransactionalEmailsPage />;
  return <>{legacy}</>;
}

export default function TransactionalEmailsRoute({
  legacy,
}: {
  legacy: ReactNode;
}) {
  return (
    <Suspense fallback={<>{legacy}</>}>
      <CatalogOrLegacy legacy={legacy} />
    </Suspense>
  );
}
