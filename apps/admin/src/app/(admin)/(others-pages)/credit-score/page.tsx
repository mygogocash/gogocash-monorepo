import CreditScoreManagement from "@/components/credit-score/CreditScoreManagement";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import UsersManagementTabs from "@/components/user/UsersManagementTabs";
import { Metadata } from "next";
import { Suspense } from "react";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";
import { notFound } from "next/navigation";
import { isCreditScoreEnabled } from "@/config/featureFlags";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import CreditScoreRedesignPage from "@/redesign/credit-score/CreditScorePage";

export const metadata: Metadata = {
  title: "Credit score | GoGoCash Admin",
};

export default async function CreditScorePage(props: DefaultAppPageProps) {
  if (!isCreditScoreEnabled()) notFound();
  await awaitPageDynamicProps(props);
  // Redesign tab 25 (#4211), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=credit-score.
  if (isAdminDesignMixOn("credit-score")) return <CreditScoreRedesignPage />;
  return (
    <div className="min-w-0">
      <PageBreadcrumb
        pageTitle="Credit Score"
        items={[{ label: "Home", href: "/" }, { label: "Credit Score" }]}
      />
      <div className="mt-6 space-y-6">
        <UsersManagementTabs />
        <Suspense
          fallback={
            <div className="py-8 text-center text-sm text-gray-500 dark:text-gray-400">
              Loading…
            </div>
          }
        >
          <CreditScoreManagement />
        </Suspense>
      </div>
    </div>
  );
}
