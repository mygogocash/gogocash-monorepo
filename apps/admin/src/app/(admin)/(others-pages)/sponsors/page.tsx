import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import SponsorsConsole from "@/components/sponsors/SponsorsConsole";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import SponsorsPage from "@/redesign/sponsors/SponsorsPage";
import { Metadata } from "next";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";

export const metadata: Metadata = {
  title: "GoGoQuest sponsors | GoGoCash Admin",
};

/**
 * Quest › Sponsors — classic console, or redesign tab 64 (#4254) when
 * `NEXT_PUBLIC_ADMIN_DESIGN_MIX` includes `sponsors`.
 */
export default async function SponsorsRoutePage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  if (isAdminDesignMixOn("sponsors")) return <SponsorsPage />;
  return (
    <div>
      <PageBreadcrumb pageTitle="GoGoQuest Sponsors" />
      <SponsorsConsole />
    </div>
  );
}
