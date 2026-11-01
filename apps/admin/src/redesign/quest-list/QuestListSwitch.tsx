"use client";

import { Suspense, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";

import QuestListPage from "./QuestListPage";

/**
 * `/quest?panel=…` (Winners, Rank prizes and Quest tasks in the frame menu,
 * Open winners on Quest home) is a shortcut the classic quest page owns. The
 * redesigned list reads no `panel`, so while one is present the classic page
 * renders instead (#5128). Read on the client: a server page must not await
 * `searchParams` (see lib/nextAppPageProps.ts).
 */
function Switch({ classic }: { classic: ReactNode }) {
  const panel = useSearchParams()?.get("panel");
  if (panel) return classic;
  return <QuestListPage />;
}

export default function QuestListSwitch({ classic }: { classic: ReactNode }) {
  return (
    <Suspense fallback={null}>
      <Switch classic={classic} />
    </Suspense>
  );
}
