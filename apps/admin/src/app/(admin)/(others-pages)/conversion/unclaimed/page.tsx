import { Metadata } from "next";
import { Suspense } from "react";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import ConversionSubNav from "@/components/conversion/ConversionSubNav";
import UnclaimedOrdersPanel from "@/components/money-operations/UnclaimedOrdersPanel";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";
import UnclaimedPage from "@/redesign/unclaimed/UnclaimedPage";

export const metadata: Metadata = {
  title: "Unclaimed orders | GoGoCash Admin",
};

/**
 * #3108 slice 3: held untagged Involve orders no member can see, and the
 * Attach member action that gives one a member.
 */
export default async function UnclaimedOrdersPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  if (isAdminDesignMixOn("unclaimed")) return <UnclaimedPage />;
  return (
    <div className="min-w-0">
      <PageBreadcrumb
        pageTitle="Unclaimed orders"
        items={[
          { label: "Home", href: "/dashboard" },
          { label: "Conversion Management", href: "/conversion" },
          { label: "Unclaimed orders" },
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
        <UnclaimedOrdersPanel />
      </div>
    </div>
  );
}
