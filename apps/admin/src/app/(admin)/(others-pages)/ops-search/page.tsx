import { Metadata } from "next";
import { Suspense } from "react";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import OpsSearchClient from "@/components/search/OpsSearchClient";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import LinkedRecordsRoute from "@/redesign/linked-records/LinkedRecordsPage";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";

export const metadata: Metadata = {
  title: "Find linked records | GoGoCash Admin",
};

/**
 * #3132 — linked results for the header search box: member, partner records,
 * claims, taps and payouts. Read-only; each row opens its own screen. The
 * query string is read on the client (`useSearchParams`) so this route stays
 * static-export safe.
 */
export default async function OpsSearchPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  // Redesign page 23 (#4208), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=linked-records.
  if (isAdminDesignMixOn("linked-records")) return <LinkedRecordsRoute />;
  return (
    <div className="min-w-0">
      <PageBreadcrumb
        pageTitle="Linked records"
        items={[
          { label: "Home", href: "/dashboard" },
          { label: "Linked records" },
        ]}
      />
      <div className="mt-6">
        <Suspense
          fallback={
            <p className="text-head-sm text-gray-600 dark:text-gray-400">
              Loading…
            </p>
          }
        >
          <OpsSearchClient />
        </Suspense>
      </div>
    </div>
  );
}
