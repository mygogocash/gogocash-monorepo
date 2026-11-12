"use client";

import {
  useIsMutating,
  useMutation,
  useQueries,
  useQuery,
} from "@tanstack/react-query";

import { getStrandedMyCashbackAccounts } from "@/lib/api/adminV2MoneyHomeApi";
import {
  adjudicateMyCashback,
  previewMyCashbackAdjudication,
} from "@/lib/api/moneyOperationsApi";

/** Every read on this page sits under the classic panel's key (#2889). */
const ROOT = ["money-operations", "mycashback-stranded"] as const;

/**
 * GET .../mycashback/stranded with no search: the accounts nobody owns (at
 * most 200) and the totals for every one of them, through the typed client
 * (#4689). Another admin can link an account at any time, so every visit
 * reads the server. Read for every role, so a refusal shows the server's
 * words. No retry: a failed read shows "Could not load" at once.
 */
export function useStrandedAccounts() {
  return useQuery({
    queryKey: [...ROOT, "page-14"],
    queryFn: () => getStrandedMyCashbackAccounts(),
    retry: false,
    refetchOnMount: "always",
  });
}

/**
 * POST .../mycashback/preview with no member: the account as the server sees
 * it now, everyone who could own it, and whether linking is on. Nothing is
 * kept once the pop-up closes, so every opening reads it again.
 */
export function useAccountClaimants(accountId: string) {
  return useQuery({
    queryKey: [...ROOT, "claimants", accountId],
    queryFn: () => previewMyCashbackAdjudication({ account_id: accountId }),
    retry: false,
    staleTime: 0,
    gcTime: 0,
  });
}

/**
 * One preview per member (POST .../mycashback/preview with the member): the
 * server's verdict for linking that member and, for a member it allows, the
 * token Link must carry (15 minutes, this admin's own). Read once per opening
 * and per round, never again on its own, because a new read hands back a new
 * token under the admin.
 */
export function useMemberPreviews(
  accountId: string,
  userIds: readonly string[],
  round: number,
  enabled: boolean,
) {
  return useQueries({
    queries: userIds.map((userId) => ({
      queryKey: [...ROOT, "member", accountId, userId, round],
      queryFn: () =>
        previewMyCashbackAdjudication({
          account_id: accountId,
          user_id: userId,
        }),
      enabled,
      retry: false,
      staleTime: Infinity,
      gcTime: 0,
    })),
  });
}

const LINK_KEY = [...ROOT, "link"] as const;

/** POST .../mycashback/adjudicate. The pop-up guards each press and reads again after every answer. */
export function useLinkAccount() {
  return useMutation({
    mutationKey: LINK_KEY,
    mutationFn: adjudicateMyCashback,
  });
}

/**
 * True while a Link runs, wherever the pop-up that sent it is. The pop-up's own
 * callbacks (the done notice, the list read) never run once it is unmounted,
 * so the page keeps the pop-up open until the server answers.
 */
export function useLinkRunning(): boolean {
  return useIsMutating({ mutationKey: LINK_KEY }) > 0;
}

/** One search the admin pressed Search for: the text, and which press it was. */
export type StrandedSearch = { q: string; press: number };

/**
 * GET .../mycashback/stranded?q=: the accounts the server matches exactly.
 * The API logs every search it applies as a personal-data read
 * (`mycashback.stranded_searched`), so this asks once per press of Search:
 * never per keystroke, never again on its own (no retry, no refetch, nothing
 * kept once the results are gone). `staleTime: "static"` keeps the answer
 * out of every read TanStack Query starts by itself: window focus, reconnect,
 * mount, and an invalidation or refetch of the money-operations keys, which
 * 5.104.3 skips for a static query (`Infinity` still let an invalidation send
 * the search again, #5309). The typed client throws
 * STRANDED_SEARCH_NOT_APPLIED_MESSAGE when the server ignored the search.
 */
export function useStrandedSearch(search: StrandedSearch | null) {
  return useQuery({
    queryKey: [...ROOT, "search", search?.q ?? "", search?.press ?? 0],
    queryFn: () => getStrandedMyCashbackAccounts({ q: search?.q ?? "" }),
    enabled: search !== null,
    retry: false,
    staleTime: "static",
    gcTime: 0,
  });
}
