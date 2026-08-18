import StuckReservationsManagement from "@/components/ops/StuckReservationsManagement";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import { Metadata } from "next";
import { Suspense } from "react";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";

export const metadata: Metadata = {
  title: "Stuck Reservations | GoGoCash Admin",
};

export default async function StuckReservationsPage(
  props: DefaultAppPageProps,
) {
  await awaitPageDynamicProps(props);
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
