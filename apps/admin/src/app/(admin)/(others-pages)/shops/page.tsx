import ShopLinksPage from "@/components/shop-links/ShopLinksPage";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import { Metadata } from "next";
import { Suspense } from "react";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";

export const metadata: Metadata = {
  title: "Shops | GoGoCash Admin",
};

export default async function ShopsPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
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
