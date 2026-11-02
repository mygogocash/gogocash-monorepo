import TrackingLivenessClient from "@/components/offer/TrackingLivenessClient";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import { Metadata } from "next";
import { Suspense } from "react";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import TrackingLivenessPage from "@/redesign/tracking-liveness/TrackingLivenessPage";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";

export const metadata: Metadata = {
  title: "Tracking liveness | GoGoCash Admin",
};

export default async function TrackingLivenessRoute(
  props: DefaultAppPageProps,
) {
  await awaitPageDynamicProps(props);
  // Redesign page 42 (#4230), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=tracking-liveness.
  if (isAdminDesignMixOn("tracking-liveness")) return <TrackingLivenessPage />;
  return (
    <div className="min-w-0">
      <PageBreadcrumb
        pageTitle="Tracking liveness"
        items={[
          { label: "Home", href: "/" },
          { label: "Brands Management", href: "/brands" },
          { label: "Tracking liveness" },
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
          <TrackingLivenessClient />
        </Suspense>
      </div>
    </div>
  );
}
