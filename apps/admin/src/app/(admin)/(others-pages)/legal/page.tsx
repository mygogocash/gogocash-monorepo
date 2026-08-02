import type { Metadata } from "next";

import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import LegalManagement from "@/components/legal/LegalManagement";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";

export const metadata: Metadata = { title: "Legal | GoGoCash Admin" };

export default async function LegalPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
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
