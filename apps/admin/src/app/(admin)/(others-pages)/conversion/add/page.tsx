import { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import ConversionSubNav from "@/components/conversion/ConversionSubNav";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";
import AddConversionRedesignPage from "@/redesign/add-conversion/AddConversionPage";

export const metadata: Metadata = {
  title: "Add conversion | GoGoCash Admin",
};

/**
 * Add conversion is frozen (#3114 S1, owner decision 2 Oct 2026, epic #3127):
 * orders come only from partner records, and POST /admin/add-conversion
 * answers 410 ADD_CONVERSION_FROZEN. Nothing links here any more; the route
 * stays so an old bookmark explains the change instead of a 404.
 */
export default async function AddConversionPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  if (isAdminDesignMixOn("add-conversion")) {
    return <AddConversionRedesignPage />;
  }
  return (
    <div className="min-w-0">
      <PageBreadcrumb
        pageTitle="Add conversion"
        items={[
          { label: "Home", href: "/dashboard" },
          { label: "Conversion Management", href: "/conversion" },
          { label: "Add conversion" },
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
        <section
          aria-labelledby="add-conversion-frozen-heading"
          className="min-w-0 rounded-2xl border border-gray-200 bg-white px-4 py-5 sm:px-6 dark:border-gray-800 dark:bg-white/[0.03]"
        >
          <h3
            id="add-conversion-frozen-heading"
            className="text-head-md font-medium text-gray-800 dark:text-white"
          >
            Adding conversions by hand is switched off
          </h3>
          <p className="text-head-md-desc mt-1 text-gray-600 dark:text-gray-400">
            Orders come only from partner records. To pay a member by hand, use{" "}
            <Link
              href="/reward"
              className="text-brand-500 dark:text-brand-400 font-medium underline"
            >
              Create Reward
            </Link>
            .
          </p>
        </section>
      </div>
    </div>
  );
}
