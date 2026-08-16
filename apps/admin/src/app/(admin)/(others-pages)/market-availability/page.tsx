import { Metadata } from "next";

import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import MarketAvailabilityPanel from "@/components/market/MarketAvailabilityPanel";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";

export const metadata: Metadata = {
  title: "Market Availability | GoGoCash Admin",
};

export default async function MarketAvailabilityPage(
  props: DefaultAppPageProps,
) {
  await awaitPageDynamicProps(props);
  return (
    <div>
      <PageBreadcrumb pageTitle="Market Availability" />
      <div className="space-y-6">
        <MarketAvailabilityPanel />
      </div>
    </div>
  );
}
