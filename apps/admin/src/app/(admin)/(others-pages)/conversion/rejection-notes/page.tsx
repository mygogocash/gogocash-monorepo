import { Metadata } from "next";
import { Suspense } from "react";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import ConversionSubNav from "@/components/conversion/ConversionSubNav";
import RejectionNotesPanel from "@/components/conversion/RejectionNotesPanel";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";
import RejectionNotesRedesignPage from "@/redesign/rejection-notes/RejectionNotesPage";

export const metadata: Metadata = {
  title: "Unsorted rejection notes | GoGoCash Admin",
};

/**
 * #3131: partner notes on rejected orders the rules could not sort into a
 * reason type, and the action that gives one a type. HQ only.
 */
export default async function RejectionNotesPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  // Redesign tab 19 (#4204), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=rejection-notes.
  if (isAdminDesignMixOn("rejection-notes"))
    return <RejectionNotesRedesignPage />;
  return (
    <div className="min-w-0">
      <PageBreadcrumb
        pageTitle="Unsorted rejection notes"
        items={[
          { label: "Home", href: "/dashboard" },
          { label: "Conversion Management", href: "/conversion" },
          { label: "Rejection notes" },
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
        <RejectionNotesPanel />
      </div>
    </div>
  );
}
