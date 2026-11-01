import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import type { BreadcrumbItem } from "@/components/common/PageBreadCrumb";
import AppOpenPopupLiveStrip from "@/components/banner/AppOpenPopupLiveStrip";
import AppOpenPopupSettingsForm from "@/components/banner/AppOpenPopupSettingsForm";
import BannerSubNav from "@/components/banner/BannerSubNav";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import RedesignedPopupsPage from "@/redesign/popups/PopupsPage";
import type { Metadata } from "next";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";

export const metadata: Metadata = {
  title: "Modal pop-ups | GoGoCash Admin",
  description: "Configure app-open modal popups and redirect links.",
};

const items: BreadcrumbItem[] = [
  { label: "Home", href: "/" },
  { label: "Home Page Banner", href: "/banner" },
  { label: "Modal popups" },
];

/**
 * Modal pop-ups — classic form, or redesign tab 54 (#4243) when
 * `NEXT_PUBLIC_ADMIN_DESIGN_MIX` includes `popups`.
 */
export default async function BannerModalPopupsPage(
  props: DefaultAppPageProps,
) {
  await awaitPageDynamicProps(props);
  if (isAdminDesignMixOn("popups")) return <RedesignedPopupsPage />;
  return (
    <div>
      <PageBreadcrumb pageTitle="Modal popups" items={items} />
      <div className="space-y-6">
        <BannerSubNav />
        <AppOpenPopupLiveStrip />
        <div className="rounded-2xl border border-gray-200 bg-white p-4 sm:p-6 dark:border-gray-800 dark:bg-white/[0.03]">
          <AppOpenPopupSettingsForm isActive />
        </div>
      </div>
    </div>
  );
}
