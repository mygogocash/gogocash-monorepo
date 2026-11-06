import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import BrandFirstCreateForm from "@/components/brand/BrandFirstCreateForm";
import OffersManagementTabs from "@/components/offer/OffersManagementTabs";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import CreateBrandPageV2 from "@/redesign/create-brand/CreateBrandPage";
import { Metadata } from "next";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";

export const metadata: Metadata = {
  title: "Create brand | GoGoCash Admin",
};

export default async function CreateBrandPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  // #3513 (boards 4A to 4F): its own piece, so the Brands switch keeps it classic.
  if (isAdminDesignMixOn("create-brand")) return <CreateBrandPageV2 />;
  return (
    <div className="min-w-0">
      <PageBreadcrumb
        pageTitle="Create brand"
        items={[
          { label: "Home", href: "/" },
          { label: "Brands Management", href: "/brands" },
          { label: "Create brand" },
        ]}
      />
      <div className="mt-6 space-y-6">
        <OffersManagementTabs />
        <BrandFirstCreateForm />
      </div>
    </div>
  );
}
