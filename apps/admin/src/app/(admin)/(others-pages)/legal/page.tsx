import type { Metadata } from "next";

import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import LegalManagement from "@/components/legal/LegalManagement";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";
import LegalRedesignPage from "@/redesign/legal/LegalPage";

export const metadata: Metadata = { title: "Legal | GoGoCash Admin" };

export default async function LegalPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  // Redesign tab 73 (#4265), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=legal.
  if (isAdminDesignMixOn("legal")) return <LegalRedesignPage />;
  return (
    <div className="min-w-0">
      <PageBreadcrumb
        items={[{ label: "Home", href: "/" }, { label: "Legal" }]}
        pageTitle="Legal"
      />
      <div className="mt-6">
        <LegalManagement />
      </div>
    </div>
  );
}
