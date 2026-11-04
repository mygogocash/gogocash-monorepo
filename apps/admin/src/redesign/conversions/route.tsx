"use client";

import { useSearchParams } from "next/navigation";
import { Suspense, type ReactNode } from "react";

import ConversionListsPage from "./ConversionListsPage";

/**
 * Tab 20, Conversion lists (#4205): `/conversion` (any `?tab=` except
 * `created`) with the `conversions` design-mix piece on. `?tab=created`
 * belongs to tab 21 (#4206) and keeps today's page (`legacy`) unless its own
 * piece is on. The switch line in conversion/page.tsx stays.
 */
function ListsOrLegacy({ legacy }: { legacy: ReactNode }) {
  const tab = useSearchParams().get("tab");
  if (tab === "created") return <>{legacy}</>;
  return <ConversionListsPage />;
}

export default function ConversionsRoute({ legacy }: { legacy: ReactNode }) {
  return (
    <Suspense fallback={<>{legacy}</>}>
      <ListsOrLegacy legacy={legacy} />
    </Suspense>
  );
}
