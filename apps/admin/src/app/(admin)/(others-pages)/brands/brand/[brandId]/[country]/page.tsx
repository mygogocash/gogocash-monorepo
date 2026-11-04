import { Metadata } from "next";
import { Suspense } from "react";

import BrandCountryPageClient from "@/components/brand/BrandCountryPageClient";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import BrandPage from "@/redesign/brands/brandPage/BrandPage";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";

export const metadata: Metadata = {
  title: "Brand page | GoGoCash Admin",
};

/** Static export (Firebase Hosting) needs at least one pre-rendered path. */
export function generateStaticParams() {
  if (process.env.BUILD_FOR_FIREBASE !== "1") {
    return [];
  }
  return [{ brandId: "preview", country: "TH" }];
}

function first(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

export default async function BrandCountryPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  const params = await props.params;
  if (isAdminDesignMixOn("brands")) {
    // Redesign Page 6 (#3513), the brand page.
    return (
      <Suspense fallback={null}>
        <BrandPage
          brandId={first(params.brandId)}
          country={first(params.country).toUpperCase()}
        />
      </Suspense>
    );
  }
  return (
    <Suspense
      fallback={
        <div className="h-96 animate-pulse rounded-2xl bg-gray-100 dark:bg-white/[0.02]" />
      }
    >
      <BrandCountryPageClient
        brandId={first(params.brandId)}
        country={first(params.country).toUpperCase()}
      />
    </Suspense>
  );
}
