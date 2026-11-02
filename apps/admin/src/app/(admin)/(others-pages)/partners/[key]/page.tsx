import { Metadata } from "next";
import { Suspense } from "react";

import PartnerDetail from "@/components/partners/PartnerDetail";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import PartnerAppPage from "@/redesign/partner-apps/PartnerAppPage";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";

export const metadata: Metadata = {
  title: "Partner detail | GoGoCash Admin",
};

/**
 * Pre-render partner detail paths for the Firebase static export.
 *
 * Only the "minipay" seed is known at build time; every other partner is
 * created at runtime by an admin, so the Firebase build ships that single
 * entry and the running Next server handles the rest.
 */
export function generateStaticParams() {
  if (process.env.BUILD_FOR_FIREBASE !== "1") {
    return [];
  }
  return [{ key: "minipay" }];
}

function PartnerDetailFallback() {
  return (
    <div className="space-y-6">
      <div className="h-8 w-64 animate-pulse rounded-lg bg-gray-100 dark:bg-gray-800" />
      <div className="h-96 animate-pulse rounded-2xl bg-gray-100 dark:bg-gray-800" />
    </div>
  );
}

export default async function PartnerDetailPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  const params = await props.params;
  const rawKey = params.key;
  const key = Array.isArray(rawKey) ? (rawKey[0] ?? "") : (rawKey ?? "");
  // Redesign page 75 · 1B (#4267), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=partner-apps.
  if (isAdminDesignMixOn("partner-apps")) {
    return <PartnerAppPage partnerKey={key} />;
  }
  return (
    <Suspense fallback={<PartnerDetailFallback />}>
      <PartnerDetail partnerKey={key} />
    </Suspense>
  );
}
