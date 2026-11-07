import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import type { BreadcrumbItem } from "@/components/common/PageBreadCrumb";
import BannerSubNav from "@/components/banner/BannerSubNav";
import BannerInactiveSlotsSection from "@/components/banner/BannerInactiveSlotsSection";
import AppOpenPopupStatusTable from "@/components/banner/AppOpenPopupStatusTable";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import RedesignedPopupStatusPage from "@/redesign/popup-status/PopupStatusPage";
import type { Metadata } from "next";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";

export const metadata: Metadata = {
  title: "Pop-up status | GoGoCash Admin",
  description:
    "Modal popup status and inactive home or page-banner placements.",
};

const items: BreadcrumbItem[] = [
  { label: "Home", href: "/" },
  { label: "Home Page Banner", href: "/banner" },
  { label: "Popup status" },
];

/**
 * Pop-up status — classic tables, or redesign tab 55 (#4244) when
 * `NEXT_PUBLIC_ADMIN_DESIGN_MIX` includes `popup-status`.
 */
export default async function BannerPopupHistoryPage(
  props: DefaultAppPageProps,
) {
  await awaitPageDynamicProps(props);
  if (isAdminDesignMixOn("popup-status")) return <RedesignedPopupStatusPage />;
  return (
    <div>
      <PageBreadcrumb pageTitle="Popup status" items={items} />
      <div className="space-y-6">
        <BannerSubNav />
        <div className="rounded-2xl border border-gray-200 bg-white p-4 sm:p-6 dark:border-gray-800 dark:bg-white/[0.03]">
          <div className="mb-4">
            <h3 className="text-base font-semibold text-gray-900 dark:text-white">
              Modal popup status
            </h3>
            <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
              The live set from the API — which app-open popups are{" "}
              <strong>Active</strong> (customer-visible),{" "}
              <strong>Needs image</strong>, <strong>Scheduled</strong>,{" "}
              <strong>Ended</strong>, or <strong>Disabled</strong>. The API
              stores the current configuration only, so there are no past
              snapshots; edit the set on <strong>Modal popups</strong>.
            </p>
          </div>
          <AppOpenPopupStatusTable />
        </div>
        <div className="rounded-2xl border border-gray-200 bg-white p-4 sm:p-6 dark:border-gray-800 dark:bg-white/[0.03]">
          <div className="mb-4">
            <h3 className="text-base font-semibold text-gray-900 dark:text-white">
              Inactive banner slots
            </h3>
            <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
              Review <strong>empty</strong>, <strong>incomplete</strong>,{" "}
              <strong>disabled</strong>, or <strong>ended</strong> placements
              from Home Page Banner and every Page Banners target. All statuses
              remain visible on their main banner tables too.
            </p>
          </div>
          <BannerInactiveSlotsSection />
        </div>
      </div>
    </div>
  );
}
