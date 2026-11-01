import { Metadata } from "next";
import { Suspense } from "react";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import ConversionSubNav from "@/components/conversion/ConversionSubNav";
import HeldConversionsPanel from "@/components/money-operations/HeldConversionsPanel";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";
import HeldConversionsRedesignPage from "@/redesign/held/HeldConversionsPage";

export const metadata: Metadata = {
  title: "Held conversions | GoGoCash Admin",
};

export default async function HeldConversionsPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  // Redesign page 17 (#4202), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=held.
  if (isAdminDesignMixOn("held")) return <HeldConversionsRedesignPage />;
  return (
    <div className="min-w-0">
      <PageBreadcrumb
        pageTitle="Held conversions"
        items={[
          { label: "Home", href: "/dashboard" },
          { label: "Conversion Management", href: "/conversion" },
          { label: "Held conversions" },
        ]}
      />
      <div className="mt-6 space-y-6">
        <Suspense
          fallback={
            <div
              className="h-12 animate-pulse rounded-lg bg-gray-100 dark:bg-white/[0.02]"
              aria-hidden
            />
          }
        >
          <ConversionSubNav />
        </Suspense>
        <HeldConversionsPanel />
      </div>
    </div>
  );
}
