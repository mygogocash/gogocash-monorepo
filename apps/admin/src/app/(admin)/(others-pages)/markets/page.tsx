import { Metadata } from "next";

import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import MarketsIndex from "@/components/market/MarketsIndex";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";
import MarketsRedesignPage from "@/redesign/markets/MarketsPage";

export const metadata: Metadata = {
  title: "Markets | GoGoCash Admin",
};

export default async function MarketsPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  // Redesign tab 71 (#4263), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=markets.
  if (isAdminDesignMixOn("markets")) return <MarketsRedesignPage />;
  return (
    <div>
      <PageBreadcrumb
        pageTitle="Markets"
        items={[{ label: "Home", href: "/" }, { label: "Markets" }]}
      />
      <div className="space-y-6">
        <p className="text-sm text-gray-500 dark:text-gray-400">
          Launch, payout brakes, and the customer menu for every country in the
          registry. Create country inserts identity only. It does not compile a
          new binary, add GCash/MoMo, or ship a locale pack.
        </p>
        <MarketsIndex />
      </div>
    </div>
  );
}
