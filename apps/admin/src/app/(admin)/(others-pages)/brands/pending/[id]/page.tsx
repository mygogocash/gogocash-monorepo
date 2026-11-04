import PendingOfferReviewRouteClient from "@/components/offer/PendingOfferReviewRouteClient";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import PendingReviewPage from "@/redesign/create-brand/PendingReviewPage";
import { mockOffers } from "@/app/api/mock/data";
import { Metadata } from "next";
import { Suspense } from "react";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";

export const metadata: Metadata = {
  title: "Review pending brand | GoGoCash Admin",
};

/**
 * Pre-render pending review paths for static export (Firebase Hosting).
 *
 * Sourced from the shared `/api/mock` dataset, the same way `withdraw/[id]` does
 * it. It previously used a dedicated pending-offer fixture module, which has been
 * deleted now that this screen reads the real API — the ids here only exist to
 * give the static export concrete routes to emit; at runtime the row is fetched
 * from `GET /offer/admin?status=pending_review`.
 */
export function generateStaticParams() {
  if (process.env.BUILD_FOR_FIREBASE !== "1") {
    return [];
  }
  return mockOffers.slice(0, 25).map((o) => ({ id: String(o._id) }));
}

function PendingReviewFallback() {
  return (
    <div className="space-y-6">
      <div className="h-8 w-64 animate-pulse rounded-lg bg-gray-100 dark:bg-gray-800" />
      <div className="h-96 animate-pulse rounded-2xl bg-gray-100 dark:bg-gray-800" />
    </div>
  );
}

export default async function PendingOfferReviewPage(
  props: DefaultAppPageProps,
) {
  await awaitPageDynamicProps(props);
  const params = await props.params;
  const rawId = params.id;
  const id = Array.isArray(rawId) ? (rawId[0] ?? "") : (rawId ?? "");
  // #3513 (board 2C): its own piece, so the Brands switch keeps it classic.
  if (isAdminDesignMixOn("create-brand")) {
    return (
      <Suspense fallback={<PendingReviewFallback />}>
        <PendingReviewPage offerId={id} />
      </Suspense>
    );
  }
  return (
    <Suspense fallback={<PendingReviewFallback />}>
      <PendingOfferReviewRouteClient offerId={id} />
    </Suspense>
  );
}
