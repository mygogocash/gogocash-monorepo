"use client";

import { useSearchParams } from "next/navigation";
import { Suspense, type ReactNode } from "react";

import CreatedConversionsPage from "./CreatedConversionsPage";

/**
 * Tab 21, Created conversions (#4206): `/conversion?tab=created` with the
 * `created-conversions` design-mix piece on. Other tabs of this route keep
 * today's page (`legacy`). The switch line in conversion/page.tsx stays.
 */
function CreatedOrLegacy({ legacy }: { legacy: ReactNode }) {
  const tab = useSearchParams().get("tab");
  if (tab === "created") return <CreatedConversionsPage />;
  return <>{legacy}</>;
}

export default function CreatedConversionsRoute({
  legacy,
}: {
  legacy: ReactNode;
}) {
  return (
    <Suspense fallback={<>{legacy}</>}>
      <CreatedOrLegacy legacy={legacy} />
    </Suspense>
  );
}
