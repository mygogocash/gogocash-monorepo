import { Metadata } from "next";
import { Suspense } from "react";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import ConversionSubNav from "@/components/conversion/ConversionSubNav";
import ShopOrdersWatchPanel from "@/components/conversion/ShopOrdersWatchPanel";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";
import ShopOrdersWatchRedesignPage from "@/redesign/shop-orders-watch/ShopOrdersWatchPage";

export const metadata: Metadata = {
  title: "Shop orders watch | GoGoCash Admin",
};

/**
 * #3133 F2: the daily shop orders watch, each saved run and its judged shops.
 * HQ only.
 */
export default async function ShopOrdersWatchPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  // Leftover-pages canvas board 1, behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=shop-orders-watch.
  if (isAdminDesignMixOn("shop-orders-watch")) {
    return <ShopOrdersWatchRedesignPage />;
  }
  return (
    <div className="min-w-0">
      <PageBreadcrumb
        pageTitle="Shop orders watch"
        items={[
          { label: "Home", href: "/dashboard" },
          { label: "Conversion Management", href: "/conversion" },
          { label: "Shop orders watch" },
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
        <ShopOrdersWatchPanel />
      </div>
    </div>
  );
}
