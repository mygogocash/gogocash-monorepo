import ShopLinksPage from "@/components/shop-links/ShopLinksPage";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import MarketplaceShopsPage from "@/redesign/marketplace-shops/MarketplaceShopsPage";
import { Metadata } from "next";
import { Suspense } from "react";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";

export const metadata: Metadata = {
  title: "Marketplace shops | GoGoCash Admin",
};

/**
 * Partners › Marketplace shops — classic ShopLinksPage, or redesign tab 39
 * (#4227) when `NEXT_PUBLIC_ADMIN_DESIGN_MIX` includes `marketplace-shops`.
 */
export default async function ShopsPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  if (isAdminDesignMixOn("marketplace-shops")) return <MarketplaceShopsPage />;
  return (
    <div className="min-w-0">
      <PageBreadcrumb
        pageTitle="Shops"
        items={[
          { label: "Home", href: "/" },
          { label: "Brands Management", href: "/brands" },
          { label: "Shops" },
        ]}
      />
      <div className="mt-6 space-y-6">
        <Suspense
          fallback={
            <div className="text-head-sm py-8 text-center text-gray-600 dark:text-gray-400">
              Loading…
            </div>
          }
        >
          <ShopLinksPage />
        </Suspense>
      </div>
    </div>
  );
}
