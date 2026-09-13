import ReferralPayoutsLedger from "@/components/referral/ReferralPayoutsLedger";
import ConversionSubNav from "@/components/conversion/ConversionSubNav";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import { Metadata } from "next";
import { Suspense } from "react";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";

export const metadata: Metadata = {
  title: "Referral payouts | GoGoCash Admin",
};

export default async function ReferralPayoutsPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  return (
    <div className="min-w-0">
      <PageBreadcrumb
        pageTitle="Referral payouts"
        items={[{ label: "Home", href: "/" }, { label: "Referral payouts" }]}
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
        <Suspense
          fallback={
            <div className="text-head-sm py-8 text-center text-gray-600 dark:text-gray-400">
              Loading…
            </div>
          }
        >
          <ReferralPayoutsLedger />
        </Suspense>
      </div>
    </div>
  );
}
