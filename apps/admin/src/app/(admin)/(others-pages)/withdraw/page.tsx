import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import { Metadata } from "next";
import { Suspense } from "react";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";
import WithdrawTable from "@/components/withdraw/WithdrawTable";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import RedesignedWithdrawPage from "@/redesign/withdraw/WithdrawPage";

export const metadata: Metadata = {
  title: "Offers | TailAdmin - Next.js Dashboard Template",
};

export default async function WithdrawPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  // Redesign Page 2 (#3509), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=withdraw.
  if (isAdminDesignMixOn("withdraw")) {
    return (
      <Suspense fallback={null}>
        <RedesignedWithdrawPage />
      </Suspense>
    );
  }
  return (
    <div>
      <PageBreadcrumb pageTitle="Withdraw" />
      <div className="space-y-6">
        <Suspense
          fallback={
            <div className="py-8 text-center text-sm text-gray-500 dark:text-gray-400">
              Loading…
            </div>
          }
        >
          <WithdrawTable />
        </Suspense>
      </div>
    </div>
  );
}
