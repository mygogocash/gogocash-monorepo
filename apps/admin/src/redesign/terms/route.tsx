"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, type ReactNode } from "react";

import { isAdminDesignMixOn } from "@/config/adminDesignMix";

import TermsPage from "./TermsPage";

/**
 * Tab 38, Terms by category (#4226): `/brands?tab=policy` (today's "Policy
 * Management" tab) with the `terms` design-mix piece on. Only the policy tab
 * is redesigned; every other Brands tab keeps today's page (`legacy`). The
 * switch line in brands/page.tsx stays.
 *
 * `?classic=1` keeps today's tab: Retire, Delete content, templates and
 * Japanese, Korean or Chinese terms live only there until Category (page 33)
 * has them, and the redesigned page links to it.
 *
 * An old `?tab=category` link went to the policy tab because categories were
 * managed there. This page cannot manage them, so the link goes to the
 * classic tab, or to Category when page 33 is on (review round 2, finding 7).
 */
export default function TermsRoute({ legacy }: { legacy: ReactNode }) {
  const searchParams = useSearchParams();
  const router = useRouter();
  const tab = searchParams.get("tab");
  const oldCategoryLink = tab === "category";

  useEffect(() => {
    if (!oldCategoryLink) return;
    router.replace(
      isAdminDesignMixOn("category")
        ? "/category"
        : "/brands?tab=policy&classic=1",
    );
  }, [oldCategoryLink, router]);

  // Today's page would send the link on to the policy tab, which is this page.
  if (oldCategoryLink) return null;
  if (tab === "policy" && searchParams.get("classic") !== "1") {
    return <TermsPage />;
  }
  return <>{legacy}</>;
}
