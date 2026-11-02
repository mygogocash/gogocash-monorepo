"use client";

import { useMutation, useQueries, useQuery } from "@tanstack/react-query";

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

/** POST .../mycashback/adjudicate. The pop-up guards each press and reads again after every answer. */
export function useLinkAccount() {
  return useMutation({
    mutationKey: [...ROOT, "link"],
    mutationFn: adjudicateMyCashback,
  });
}
