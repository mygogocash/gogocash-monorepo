import CategoryTable from "@/components/category/CategoryTable";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import OffersManagementTabs from "@/components/offer/OffersManagementTabs";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";
import CategoryPage from "@/redesign/category/CategoryPage";
import { Metadata } from "next";
import { Suspense } from "react";

export const metadata: Metadata = {
  title: "Category | GoGoCash Admin",
};

export default async function CategoryRoutePage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  // Redesign page 33 (#4220), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=category.
  if (isAdminDesignMixOn("category")) return <CategoryPage />;
  return (
    <div className="min-w-0">
      <PageBreadcrumb
        pageTitle="Category"
        items={[
          { label: "Home", href: "/" },
          { label: "Brands Management", href: "/brands" },
          { label: "Category" },
        ]}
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
          <CategoryTable />
        </Suspense>
      </div>
    </div>
  );
}
