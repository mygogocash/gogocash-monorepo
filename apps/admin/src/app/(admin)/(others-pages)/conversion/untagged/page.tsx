import type { Metadata } from "next";
import { Suspense } from "react";

import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import ConversionSubNav from "@/components/conversion/ConversionSubNav";
import UntaggedOrdersWeeklyPanel from "@/components/conversion/UntaggedOrdersWeeklyPanel";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";
import UntaggedOrdersRedesignPage from "@/redesign/untagged/UntaggedOrdersPage";

export const metadata: Metadata = {
  title: "Untagged orders by week | GoGoCash Admin",
};

/** #3130 slice C / redesign tab 18 (#4203). Read only. HQ only. */
export default async function UntaggedOrdersPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  // Redesign tab 18 (#4203), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=untagged.
  if (isAdminDesignMixOn("untagged")) return <UntaggedOrdersRedesignPage />;
  return (
    <div className="min-w-0">
      <PageBreadcrumb
        pageTitle="Untagged orders by week"
        items={[
          { label: "Home", href: "/dashboard" },
          { label: "Conversion Management", href: "/conversion" },
          { label: "Untagged orders" },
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
        <UntaggedOrdersWeeklyPanel />
      </div>
    </div>
  );
}
