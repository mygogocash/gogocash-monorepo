import type { Metadata } from "next";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import InboxOverviewRedesignPage from "@/redesign/section-overview/InboxOverviewPage";

export const metadata: Metadata = { title: "Inbox overview | GoGoCash Admin" };

/** Inbox's first page (founder, 10 Dec 2026); blank while its piece is off. */
export default function InboxOverviewPage() {
  if (isAdminDesignMixOn("section-overview")) {
    return <InboxOverviewRedesignPage />;
  }
  return null;
}
