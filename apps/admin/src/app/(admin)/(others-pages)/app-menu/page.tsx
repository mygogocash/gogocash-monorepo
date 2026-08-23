import { Metadata } from "next";

import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import AppMenuPanel from "@/components/market/AppMenuPanel";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";

export const metadata: Metadata = {
  title: "App menu | GoGoCash Admin",
};

export default async function AppMenuPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  return (
    <div>
      <PageBreadcrumb pageTitle="App menu" />
      <div className="space-y-6">
        <p className="text-sm text-gray-500 dark:text-gray-400">
          Set which products are on for each country, then how the mobile bar
          and desktop header show them. This shows the menu — it does not start
          a campaign or pause payouts.
        </p>
        <AppMenuPanel />
      </div>
    </div>
  );
}
