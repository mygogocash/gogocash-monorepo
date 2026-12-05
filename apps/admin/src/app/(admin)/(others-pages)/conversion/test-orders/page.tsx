import { Metadata } from "next";
import { Suspense } from "react";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import ConversionSubNav from "@/components/conversion/ConversionSubNav";
import TrackingTestOrdersPanel from "@/components/conversion/TrackingTestOrdersPanel";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";
import TestOrdersRedesignPage from "@/redesign/test-orders/TestOrdersPage";

export const metadata: Metadata = {
  title: "Test orders | GoGoCash Admin",
};

/**
 * #3133 B4: the admin test-order log (who, when, phone, app version, shop, result). HQ only.
 */
export default async function TestOrdersPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  if (isAdminDesignMixOn("test-orders")) {
    return <TestOrdersRedesignPage />;
  }
  return (
    <div className="min-w-0">
      <PageBreadcrumb
        pageTitle="Test orders"
        items={[
          { label: "Home", href: "/dashboard" },
          { label: "Conversion Management", href: "/conversion" },
          { label: "Test orders" },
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
        <TrackingTestOrdersPanel />
      </div>
    </div>
  );
}
