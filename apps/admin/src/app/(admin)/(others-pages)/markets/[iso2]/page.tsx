import { Metadata } from "next";
import { redirect } from "next/navigation";
import { WITHDRAW_MARKETS } from "@gogocash/contracts";

import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import MarketCountryWorkspace from "@/components/market/MarketCountryWorkspace";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import { marketDisplayName } from "@/lib/marketFilter";
import { parseMarketCockpitIso2 } from "@/lib/marketsCockpit";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";
import MarketCountryRedesignPage from "@/redesign/markets/MarketCountryPage";

export const metadata: Metadata = {
  title: "Market | GoGoCash Admin",
};

export function generateStaticParams() {
  if (process.env.BUILD_FOR_FIREBASE !== "1") {
    return [];
  }
  return WITHDRAW_MARKETS.map((iso2) => ({ iso2 }));
}

export default async function MarketCountryPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  const params = await props.params;
  const iso2 = parseMarketCockpitIso2(params.iso2);
  if (!iso2) {
    redirect("/markets");
  }
  // Redesign tab 71, board 1B (#4263), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=markets.
  if (isAdminDesignMixOn("markets"))
    return <MarketCountryRedesignPage market={iso2} />;
  const title = marketDisplayName(iso2);

  return (
    <div>
      <PageBreadcrumb
        pageTitle={`${title} (${iso2})`}
        items={[
          { label: "Home", href: "/" },
          { label: "Markets", href: "/markets" },
          { label: `${title} (${iso2})` },
        ]}
      />
      <div className="space-y-6">
        <MarketCountryWorkspace market={iso2} />
      </div>
    </div>
  );
}
