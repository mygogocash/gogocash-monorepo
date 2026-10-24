"use client";

import { useSearchParams } from "next/navigation";
import type { ReactNode } from "react";

import { brandsTabView } from "@/components/offer/brandsTabView";

import BrandsListPage from "./BrandsListPage";

/**
 * `/brands` with the `brands` design-mix piece on. The route also holds the
 * Commission, Policy, User tracking links, Top brands and Landing rails tabs
 * and the list of every tracking link (`?view=links`); only the Brands view
 * is redesigned, so every other URL keeps today's page (`legacy`), including
 * the legacy `?tab=category` and `?tab=new-offer` redirects it runs.
 */
export default function BrandsRoute({ legacy }: { legacy: ReactNode }) {
  const searchParams = useSearchParams();
  const tab = searchParams.get("tab");
  const brandsTab = tab === null || tab === "brands" || tab === "offers";
  return brandsTab && brandsTabView(searchParams) === "brands" ? (
    <BrandsListPage />
  ) : (
    <>{legacy}</>
  );
}
