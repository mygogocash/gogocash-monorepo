import FeatureStatusPanel from "@/components/feature-status/FeatureStatusPanel";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import { Metadata } from "next";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";

export const metadata: Metadata = {
  title: "Feature status | GoGoCash Admin",
};

export default async function FeatureStatusPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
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
