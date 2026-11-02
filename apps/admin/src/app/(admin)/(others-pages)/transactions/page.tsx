import TransactionsManagement from "@/components/transaction/TransactionsManagement";
import ConversionSubNav from "@/components/conversion/ConversionSubNav";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import { Metadata } from "next";
import { Suspense } from "react";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import RedesignedTransactionsPage from "@/redesign/transactions/TransactionsPage";

export const metadata: Metadata = {
  title: "Transactions | GoGoCash Admin",
};

export default async function TransactionsPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  // Redesign page 16 (#4199), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=transactions.
  if (isAdminDesignMixOn("transactions")) return <RedesignedTransactionsPage />;
  return (
    <div className="min-w-0">
      <PageBreadcrumb
        pageTitle="Transactions"
        items={[{ label: "Home", href: "/" }, { label: "Transactions" }]}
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
            <div className="py-8 text-center text-sm text-gray-500 dark:text-gray-400">
              Loading…
            </div>
          }
        >
          <TransactionsManagement />
        </Suspense>
      </div>
    </div>
  );
}
