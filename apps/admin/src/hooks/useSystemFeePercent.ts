"use client";

import { useQuery } from "@tanstack/react-query";
import { apiClient } from "@/lib/api";
import {
  DEFAULT_PLATFORM_FEE_PERCENT,
  type SystemFeePercent,
} from "@/lib/commissionFee";
import type { ResponseFee } from "@/types/api";

const SYSTEM_FEE_PERCENT_QUERY_KEY = ["admin", "system-fee-percent"] as const;

/**
 * Resolve the platform fee % from the Fee Structure response
 * (`GET /admin/get-fee-rate` → `ResponseFee[]`, first entry's `system` field).
 *
 * The configured value is used verbatim when usable — including 0, which is a
 * valid "no fee" configuration. The 30% default applies only when the response
 * is missing, malformed, or out of the sane [0, 100) range.
 */
export function resolveSystemFeePercent(
  response: ResponseFee[] | null | undefined,
): { feePercent: number; isFallback: boolean } {
  const system = response?.[0]?.system;
  if (
    typeof system === "number" &&
    Number.isFinite(system) &&
    system >= 0 &&
    system < 100
  ) {
    return { feePercent: system, isFallback: false };
  }
  return { feePercent: DEFAULT_PLATFORM_FEE_PERCENT, isFallback: true };
}

/**
 * Platform fee % configured under Fee Structure, shared via react-query so all
 * commission entry surfaces (offer editor, create-brand form, the redesign
 * program, pending review and Commission pages) use one cache entry. Every
 * reader of the key goes through this hook, so the entry always holds the raw
 * `ResponseFee[]` answer (#5538: the Commission page once kept a bare number
 * there, and each screen then read the other's entry as no fee).
 *
 * Returns the 30% fallback (`isFallback: true`) while no answer has come yet
 * or when Fee Structure has never answered. `isPending` is true until Fee
 * Structure has answered this screen's own read, so a screen can wait for the
 * real fee instead of working on the fallback (#5512: the redesign program
 * page's Cashback Edit) or on a fee cached before it changed (#5538).
 *
 * When a read again fails after an earlier answer, the fee stays the one read
 * last, never the fallback (#5538 review): the classic editor reconciles its
 * rates whenever the fee changes, and a switch to 30% would have recomputed a
 * partner rate the admin had just typed and saved it at 30%.
 *
 * `readFailed` (#5525) is true only when the read failed and no earlier answer
 * stands in for it, and `readAgain` reads Fee Structure again (a screen's Try
 * again), resolving to whether it answered, so the screen can say so. An
 * answer with no usable fee is not a failed read: the API's own member-rate
 * limit uses the 30% fallback then too.
 */
export function useSystemFeePercent(): SystemFeePercent & {
  readFailed: boolean;
  readAgain: () => Promise<boolean>;
} {
  const { data, isPending, isError, isFetchedAfterMount, refetch } = useQuery<
    ResponseFee[]
  >({
    queryKey: SYSTEM_FEE_PERCENT_QUERY_KEY,
    queryFn: () => apiClient.getFee(),
    // Mount always reads again (below); this only spares a reconnect within
    // a minute of a read.
    staleTime: 60_000,
    // #5538: `makeQueryClient()` never refetches on mount and keeps an entry
    // for 30 minutes, and Fee Structure's save cannot refetch a key nobody is
    // reading. Without this a fee changed in Fee Structure stayed the old one
    // on the next screen, and the program page's Cashback draft saved rates
    // with it.
    refetchOnMount: "always",
  });
  return {
    // A failed read keeps the answer cached before it (React Query keeps
    // `data` on a failed refetch); with no answer at all it is undefined.
    ...resolveSystemFeePercent(data),
    isPending: isPending || !isFetchedAfterMount,
    readFailed: isError && data === undefined,
    readAgain: () => refetch().then((result) => result.isSuccess),
  };
}
