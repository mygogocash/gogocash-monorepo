import OffersManagementPageContent from "@/components/offer/OffersManagementPageContent";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import BrandsRoute from "@/redesign/brands/BrandsRoute";
import CommissionRoute from "@/redesign/commission/route";
import LandingRailsRoute from "@/redesign/landing-rails/route";
import TermsRoute from "@/redesign/terms/route";
import TopBrandsRoute from "@/redesign/top-brands/route";
import TrackingLinksRoute from "@/redesign/tracking-links/route";
import { Metadata } from "next";
import { Suspense, type ReactNode } from "react";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";

export const metadata: Metadata = {
  title: "Brands Management | GoGoCash Admin",
};

function OffersManagementFallback() {
  return (
    <div className="space-y-6">
      <div className="mb-6 h-8 w-48 animate-pulse rounded-lg bg-gray-100 dark:bg-gray-800" />
      <div className="h-10 w-full max-w-md animate-pulse rounded-lg bg-gray-100 dark:bg-gray-800" />
      <div className="h-96 animate-pulse rounded-2xl bg-gray-100 dark:bg-gray-800" />
    </div>
  );
}

export default async function OffersPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  // Admin redesign v2 (#4357): pages 31, 32, 36, 38 and 40 are tabs of this
  // route. Each tab route wraps the page below as `legacy` and claims only its
  // own `?tab=`; its page ticket replaces apps/admin/src/redesign/<piece>/route.tsx.
  let page: ReactNode = <OffersManagementPageContent />;
  if (isAdminDesignMixOn("top-brands")) {
    page = <TopBrandsRoute legacy={page} />;
  }
  if (isAdminDesignMixOn("landing-rails")) {
    page = <LandingRailsRoute legacy={page} />;
  }
  if (isAdminDesignMixOn("commission")) {
    page = <CommissionRoute legacy={page} />;
  }
  if (isAdminDesignMixOn("terms")) {
    page = <TermsRoute legacy={page} />;
  }
  if (isAdminDesignMixOn("tracking-links")) {
    page = <TrackingLinksRoute legacy={page} />;
  }
  if (isAdminDesignMixOn("brands")) {
    // Redesign Page 6 (#3513): only the Brands view is redesigned; BrandsRoute
    // hands every other tab of this route back to the page it wraps.
    page = <BrandsRoute legacy={page} />;
  }
  return <Suspense fallback={<OffersManagementFallback />}>{page}</Suspense>;
}
