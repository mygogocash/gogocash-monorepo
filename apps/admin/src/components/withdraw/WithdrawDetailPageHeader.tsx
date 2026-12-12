"use client";

import { Suspense } from "react";
import { useQuery } from "@tanstack/react-query";
import { useParams, useSearchParams } from "next/navigation";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import type { BreadcrumbItem } from "@/components/common/PageBreadCrumb";
import type { MyCashbackResponse } from "@/types/user";
import type { ResDataWithdrawsListByUser } from "@/types/withdraw";

const DEFAULT_ITEMS: BreadcrumbItem[] = [
  { label: "Home", href: "/" },
  { label: "Withdraw", href: "/withdraw" },
  { label: "Detail" },
];

/** The heading while the record loads, or when it names no one. */
const NEUTRAL_TITLE = "User detail";

/** The MyCashback read answers with an array; older builds sent one object. */
function firstMyCashback(payload: unknown): MyCashbackResponse | null {
  if (!payload) return null;
  if (Array.isArray(payload)) {
    return (payload[0] as MyCashbackResponse | undefined) ?? null;
  }
  return payload as MyCashbackResponse;
}

/**
 * The member's name, from the records WithdrawDetail loads by the route ID
 * (same query keys), never from the address: the member lists put only the ID
 * and `?from=` there (redesign/ui/useAddressView.ts). Both reads are passive,
 * `enabled: false` with no query function, so the header sends no request of
 * its own and shows the name once the page's own query has loaded it.
 */
function useMemberName(routeUserId: string, from: string | null) {
  const { data: detail } = useQuery<ResDataWithdrawsListByUser>({
    queryKey: ["getWithdrawDetail", routeUserId],
    enabled: false,
  });
  const { data: myCashbackRows } = useQuery<unknown>({
    queryKey: ["mycashbackUserProfile", routeUserId],
    enabled: false,
  });

  if (from === "mycashback") {
    const record = firstMyCashback(myCashbackRows);
    return (
      [record?.firstName, record?.lastName].filter(Boolean).join(" ").trim() ||
      record?.email?.trim() ||
      null
    );
  }
  return detail?.user?.username?.trim() || detail?.user?.email?.trim() || null;
}

function WithdrawDetailPageHeaderInner() {
  const { id } = useParams();
  const routeUserId = typeof id === "string" ? id : "";
  const searchParams = useSearchParams();
  const from = searchParams.get("from");
  const displayName = useMemberName(routeUserId, from);

  // Origin-aware breadcrumb: the middle crumb links back to where the user
  // came from (Users / MyCashback users), so the flow is reversible.
  const origin: BreadcrumbItem | null =
    from === "users"
      ? { label: "GoGoCash users", href: "/users" }
      : from === "mycashback"
        ? { label: "MyCashback users", href: "/users/mycashback" }
        : null;

  if (origin) {
    const items: BreadcrumbItem[] = [
      { label: "Home", href: "/" },
      origin,
      { label: "Detail" },
    ];
    return (
      <PageBreadcrumb pageTitle={displayName ?? NEUTRAL_TITLE} items={items} />
    );
  }

  return <PageBreadcrumb pageTitle="Detail" items={DEFAULT_ITEMS} />;
}

function BreadcrumbFallback() {
  return <PageBreadcrumb pageTitle="Detail" items={DEFAULT_ITEMS} />;
}

export default function WithdrawDetailPageHeader() {
  return (
    <Suspense fallback={<BreadcrumbFallback />}>
      <WithdrawDetailPageHeaderInner />
    </Suspense>
  );
}
