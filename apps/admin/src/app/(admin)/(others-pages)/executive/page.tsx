import type { Metadata } from "next";

import ExecutiveDashboardPageClient from "./ExecutiveDashboardPageClient";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";
import ExecutiveOverview from "@/redesign/executive-overview/ExecutiveOverview";
import { EXECUTIVE_OVERVIEW_TITLE } from "@/redesign/executive-overview/executiveTitle";

/**
 * The browser tab says the redesigned page's name while its piece is on, as
 * the menu and the header do (#4274). With the piece off, nothing is set
 * here and the classic page keeps the layout's own title.
 */
export function generateMetadata(): Metadata {
  return isAdminDesignMixOn("executive-overview")
    ? { title: `${EXECUTIVE_OVERVIEW_TITLE} | GoGoCash Admin` }
    : {};
}

export default async function ExecutiveDashboardPage(
  props: DefaultAppPageProps,
) {
  await awaitPageDynamicProps(props);
  // Redesign page 10 (#4274) behind NEXT_PUBLIC_ADMIN_DESIGN_MIX, off on
  // every lane. The classic page below is untouched while it is off.
  if (isAdminDesignMixOn("executive-overview")) return <ExecutiveOverview />;
  return <ExecutiveDashboardPageClient />;
}
