import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import { Metadata } from "next";
import FeeForm from "@/components/fee/FeeForm";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import FeeStructurePage from "@/redesign/fee/FeeStructurePage";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";

export const metadata: Metadata = {
  title: "Offers | TailAdmin - Next.js Dashboard Template",
};

export default async function FeePage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  // Redesign tab 8 (#3506), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=fee.
  if (isAdminDesignMixOn("fee")) return <FeeStructurePage />;
  return (
    <div>
      <PageBreadcrumb pageTitle="Fee Structure" />
      <div className="space-y-6">
        <FeeForm />
      </div>
    </div>
  );
}
