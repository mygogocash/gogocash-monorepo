import { Metadata } from "next";
import { Suspense } from "react";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import ConversionSubNav from "@/components/conversion/ConversionSubNav";
import PartnerRefreshPanel from "@/components/money-operations/PartnerRefreshPanel";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";
import RefreshFromPartnerPage from "@/redesign/refresh/RefreshFromPartnerPage";

export const metadata: Metadata = {
  title: "Refresh from partner | GoGoCash Admin",
};

export default async function PartnerRefreshPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  // Redesign tab 22 (#4207), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=refresh.
  if (isAdminDesignMixOn("refresh")) return <RefreshFromPartnerPage />;
  return (
    <div className="min-w-0">
      <PageBreadcrumb
        pageTitle="Refresh from partner"
        items={[
          { label: "Home", href: "/dashboard" },
          { label: "Conversion Management", href: "/conversion" },
          { label: "Refresh from partner" },
        ]}
      />
      <div className="mt-6 space-y-6">
        <Suspense
          fallback={
            <div
              className="h-12 animate-pulse rounded-lg bg-gray-100 dark:bg-white/[0.02]"
              aria-hidden
            />
          }
        >
          <ConversionSubNav />
        </Suspense>
        <PartnerRefreshPanel />
      </div>
    </div>
  );
}
