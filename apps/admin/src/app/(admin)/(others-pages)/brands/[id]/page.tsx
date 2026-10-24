import { Metadata } from "next";
import BrandDetailRouteClient from "@/components/offer/BrandDetailRouteClient";
import { mockOffers } from "@/app/api/mock/data";
import { Suspense } from "react";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import ProgramPage from "@/redesign/brands/programPage/ProgramPage";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";

export const metadata: Metadata = {
  title: "Brand detail | GoGoCash Admin",
};

/** Pre-render offer detail paths for static export (Firebase Hosting). */
export function generateStaticParams() {
  if (process.env.BUILD_FOR_FIREBASE !== "1") {
    return [];
  }
  return mockOffers.map((o) => ({ id: o._id }));
}

function BrandDetailFallback() {
  return (
    <div className="space-y-6">
      <div className="h-8 w-64 animate-pulse rounded-lg bg-gray-100 dark:bg-gray-800" />
      <div className="h-96 animate-pulse rounded-2xl bg-gray-100 dark:bg-gray-800" />
    </div>
  );
}

export default async function BrandDetailPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  const params = await props.params;
  const rawId = params.id;
  const id = Array.isArray(rawId) ? (rawId[0] ?? "") : (rawId ?? "");
  if (isAdminDesignMixOn("brands")) {
    return (
      <Suspense fallback={null}>
        <ProgramPage offerId={id} />
      </Suspense>
    );
  }
  return (
    <Suspense fallback={<BrandDetailFallback />}>
      <BrandDetailRouteClient offerId={id} />
    </Suspense>
  );
}
