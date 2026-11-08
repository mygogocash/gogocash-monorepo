import SearchConfigManagement from "@/components/search-config/SearchConfigManagement";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import OffersManagementTabs from "@/components/offer/OffersManagementTabs";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import SearchRulesPage from "@/redesign/search-rules/SearchRulesPage";
import { Metadata } from "next";
import { Suspense } from "react";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";

export const metadata: Metadata = {
  title: "Search management | GoGoCash Admin",
};

/**
 * Brands › Search — classic form, or redesign tab 35 (#4222) when
 * `NEXT_PUBLIC_ADMIN_DESIGN_MIX` includes `search-rules`.
 */
export default async function SearchConfigPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  if (isAdminDesignMixOn("search-rules")) return <SearchRulesPage />;
  return (
    <div className="min-w-0">
      <PageBreadcrumb
        pageTitle="Search Management"
        items={[{ label: "Home", href: "/" }, { label: "Search Management" }]}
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
          <SearchConfigManagement />
        </Suspense>
      </div>
    </div>
  );
}
