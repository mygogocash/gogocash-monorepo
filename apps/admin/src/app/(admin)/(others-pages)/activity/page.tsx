import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import PlatformActivityTable from "@/components/activity/PlatformActivityTable";
import { Metadata } from "next";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import RedesignedPlatformActivityPage from "@/redesign/platform-activity/PlatformActivityPage";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";

export const metadata: Metadata = {
  title: "Platform Activity | GoGoCash Admin",
};

export default async function PlatformActivityPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  // Redesign tab 11 (#3959), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=platform-activity.
  if (isAdminDesignMixOn("platform-activity")) {
    return <RedesignedPlatformActivityPage />;
  }
  return (
    <div>
      <PageBreadcrumb pageTitle="Platform Activity" />
      <PlatformActivityTable />
    </div>
  );
}
