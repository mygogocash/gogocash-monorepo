import { Metadata } from "next";
import UsersManagementTabs from "@/components/user/UsersManagementTabs";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";
import DeletionRequestsPage from "@/redesign/deletion-requests/DeletionRequestsPage";

export const metadata: Metadata = {
  title: "Deletion requests | GoGoCash Admin",
};

/**
 * Deletion requests (founder, 10 Dec 2026): the members whose account
 * deletion is scheduled and not done yet. A new page, so it is drawn in the
 * redesign kit in both layouts. Frame on, the frame draws the section menu;
 * frame off, the classic Users management tab row stays above it.
 */
export default async function AccountDeletionRequestsPage(
  props: DefaultAppPageProps,
) {
  await awaitPageDynamicProps(props);
  const framed = isAdminDesignMixOn("frame");
  return (
    <div className="min-w-0 space-y-6">
      {framed ? null : <UsersManagementTabs />}
      <DeletionRequestsPage />
    </div>
  );
}
