import type { Metadata } from "next";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import MoneyOverviewRedesignPage from "@/redesign/section-overview/MoneyOverviewPage";

export const metadata: Metadata = { title: "Money overview | GoGoCash Admin" };

/** Money's first page (founder, 10 Dec 2026); blank while its piece is off. */
export default function MoneyOverviewPage() {
  if (isAdminDesignMixOn("section-overview")) {
    return <MoneyOverviewRedesignPage />;
  }
  return null;
}
