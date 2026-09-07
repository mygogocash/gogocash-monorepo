import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import SponsorsConsole from "@/components/sponsors/SponsorsConsole";
import { Metadata } from "next";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";

export const metadata: Metadata = {
  title: "Sponsors | GoGoCash Admin",
};

export default async function SponsorsPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  return (
    <div>
      <PageBreadcrumb pageTitle="GoGoQuest Sponsors" />
      <SponsorsConsole />
    </div>
  );
}
