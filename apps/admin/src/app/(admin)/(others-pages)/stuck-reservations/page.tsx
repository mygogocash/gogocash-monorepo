import StuckReservationsManagement from "@/components/ops/StuckReservationsManagement";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import { Metadata } from "next";
import { Suspense } from "react";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";
import StuckLinksPage from "@/redesign/stuck-links/StuckLinksPage";

export const metadata: Metadata = {
  title: "Stuck tracking links | GoGoCash Admin",
};

export default async function StuckReservationsPage(
  props: DefaultAppPageProps,
) {
  await awaitPageDynamicProps(props);
  // Redesign tab 41 (#4229), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=stuck-links.
  if (isAdminDesignMixOn("stuck-links")) return <StuckLinksPage />;
  return (
    <div className="min-w-0">
      <PageBreadcrumb
        pageTitle="Stuck Reservations"
        items={[{ label: "Home", href: "/" }, { label: "Stuck Reservations" }]}
      />
      <div className="mt-6 space-y-6">
        <Suspense
          fallback={
            <div className="py-8 text-center text-sm text-gray-500 dark:text-gray-400">
              Loading…
            </div>
          }
        >
          <StuckReservationsManagement />
        </Suspense>
      </div>
    </div>
  );
}
