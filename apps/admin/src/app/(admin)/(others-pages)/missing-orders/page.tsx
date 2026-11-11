import MissingOrdersManagement from "@/components/missing-orders/MissingOrdersManagement";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import OffersManagementTabs from "@/components/offer/OffersManagementTabs";
import { Metadata } from "next";
import { Suspense } from "react";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import MissingConversionsRoute from "@/redesign/missing/MissingConversionsPage";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";

export const metadata: Metadata = {
  title: "Missing conversions | GoGoCash Admin",
};

export default async function MissingOrdersPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  // Redesign Page 5 (#3512), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=missing.
  if (isAdminDesignMixOn("missing")) return <MissingConversionsRoute />;
  return (
    <div className="min-w-0">
      <PageBreadcrumb
        pageTitle="Missing conversions"
        items={[{ label: "Home", href: "/" }, { label: "Missing conversions" }]}
      />
      <div className="mt-6 space-y-6">
        <OffersManagementTabs />
        <Suspense
          fallback={
            <div className="py-8 text-center text-sm text-gray-500 dark:text-gray-400">
              Loading…
            </div>
          }
        >
          <MissingOrdersManagement />
        </Suspense>
      </div>
    </div>
  );
}
