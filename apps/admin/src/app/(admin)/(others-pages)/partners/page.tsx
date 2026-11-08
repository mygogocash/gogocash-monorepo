import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import PartnersTable from "@/components/partners/PartnersTable";
import { Metadata } from "next";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import PartnerAppsPage from "@/redesign/partner-apps/PartnerAppsPage";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";

export const metadata: Metadata = {
  title: "Partner program | GoGoCash Admin",
};

export default async function PartnersPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  // Redesign page 75 (#4267), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=partner-apps.
  if (isAdminDesignMixOn("partner-apps")) return <PartnerAppsPage />;
  return (
    <div>
      <PageBreadcrumb pageTitle="Partner Program" />
      <PartnersTable />
    </div>
  );
}
