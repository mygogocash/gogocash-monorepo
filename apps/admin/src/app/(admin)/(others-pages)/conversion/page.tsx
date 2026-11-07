import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import ConversionsRoute from "@/redesign/conversions/route";
import CreatedConversionsRoute from "@/redesign/created-conversions/route";
import { Metadata } from "next";
import { Suspense, type ReactNode } from "react";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";
import ConversionPageClient from "./ConversionPageClient";

export const metadata: Metadata = {
  title: "Conversion lists | GoGoCash Admin",
};

function ClassicConversionPage() {
  return (
    <div className="min-w-0">
      <PageBreadcrumb
        pageTitle="Conversion"
        items={[
          { label: "Home", href: "/dashboard" },
          { label: "Conversion Management" },
          { label: "Conversion" },
        ]}
      />
      <div className="mt-6 space-y-6">
        <Suspense
          fallback={
            <div className="py-8 text-center text-sm text-gray-500 dark:text-gray-400">
              Loading…
            </div>
          }
        >
          <ConversionPageClient />
        </Suspense>
      </div>
    </div>
  );
}

export default async function ConversionPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  // Admin redesign v2 (#4357): pages 20 and 21 are tabs of this route. Each
  // tab route wraps the page below as `legacy` and claims only its own tab;
  // its page ticket replaces apps/admin/src/redesign/<piece>/route.tsx.
  const conversions = isAdminDesignMixOn("conversions");
  const created = isAdminDesignMixOn("created-conversions");
  if (!conversions && !created) return <ClassicConversionPage />;
  let page: ReactNode = <ClassicConversionPage />;
  if (conversions) page = <ConversionsRoute legacy={page} />;
  if (created) page = <CreatedConversionsRoute legacy={page} />;
  return <Suspense fallback={null}>{page}</Suspense>;
}
