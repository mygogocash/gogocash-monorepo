import FeatureStatusPanel from "@/components/feature-status/FeatureStatusPanel";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import { Metadata } from "next";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import FeatureStatusPage from "@/redesign/feature-status/FeatureStatusPage";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";

export const metadata: Metadata = {
  title: "Feature status | GoGoCash Admin",
};

export default async function FeatureStatusRoute(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  // Redesign page 74 (#4266), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=feature-status.
  if (isAdminDesignMixOn("feature-status")) return <FeatureStatusPage />;
  return (
    <div className="min-w-0">
      <PageBreadcrumb
        pageTitle="Feature status"
        items={[
          { label: "Home", href: "/" },
          { label: "Admin Management" },
          { label: "Feature status" },
        ]}
      />
      <div className="mt-6">
        <FeatureStatusPanel />
      </div>
    </div>
  );
}
