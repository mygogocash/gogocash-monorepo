import BrandGroupingClient from "@/components/brand/BrandGroupingClient";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import GroupLinksPage from "@/redesign/create-brand/GroupLinksPage";
import { Metadata } from "next";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";

export const metadata: Metadata = {
  title: "Group links into a brand | GoGoCash Admin",
};

export default async function BrandGroupingPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  // Redesign Page 6's Group links (#3513), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=create-brand.
  if (isAdminDesignMixOn("create-brand")) return <GroupLinksPage />;
  return (
    <div className="min-w-0">
      <PageBreadcrumb
        pageTitle="Group links into a brand"
        items={[
          { label: "Home", href: "/" },
          { label: "Brands Management", href: "/brands" },
          { label: "Group links" },
        ]}
      />
      <div className="mt-6">
        <BrandGroupingClient />
      </div>
    </div>
  );
}
