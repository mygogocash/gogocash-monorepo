import ExecutiveDashboardPageClient from "./ExecutiveDashboardPageClient";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";
import ExecutiveOverview from "@/redesign/executive-overview/ExecutiveOverview";

export default async function ExecutiveDashboardPage(
  props: DefaultAppPageProps,
) {
  await awaitPageDynamicProps(props);
  // Redesign page 10 (#4274) behind NEXT_PUBLIC_ADMIN_DESIGN_MIX, off on
  // every lane. The classic page below is untouched while it is off.
  if (isAdminDesignMixOn("executive-overview")) return <ExecutiveOverview />;
  return <ExecutiveDashboardPageClient />;
}
