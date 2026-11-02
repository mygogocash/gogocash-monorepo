import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import BannerSubNav from "@/components/banner/BannerSubNav";
import BannerTable from "@/components/banner/BannerTable";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import RedesignedHomeBannerPage from "@/redesign/home-banner/HomeBannerPage";
import { Metadata } from "next";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";

export const metadata: Metadata = {
  title: "Home page banner | GoGoCash Admin",
};

/**
 * Home Page Banner — classic table, or redesign tab 52 (#4241) when
 * `NEXT_PUBLIC_ADMIN_DESIGN_MIX` includes `home-banner`.
 */
export default async function BannerPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  if (isAdminDesignMixOn("home-banner")) return <RedesignedHomeBannerPage />;
  return (
    <div>
      <PageBreadcrumb pageTitle="Home Page Banner" />
      <div className="space-y-6">
        <BannerSubNav />
        <BannerTable />
      </div>
    </div>
  );
}
