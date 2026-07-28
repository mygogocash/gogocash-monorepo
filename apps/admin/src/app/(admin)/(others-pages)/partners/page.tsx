import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import PartnersTable from "@/components/partners/PartnersTable";
import { Metadata } from "next";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";

export const metadata: Metadata = {
  title: "Partner Program | GoGoCash Admin",
};

export default async function PartnersPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  return (
    <div>
      <PageBreadcrumb pageTitle="Partner Program" />
      <PartnersTable />
    </div>
  );
}
