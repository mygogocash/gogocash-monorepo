"use client";

import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";

import apiClient from "@/lib/api";
import {
  getReferralInsights,
  getReferralReceipt,
  getReferrals,
} from "@/lib/api/adminModulesApi";

import {
  PROGRAMME_PATH,
  toProgramme,
  type PausePayload,
  type ProgrammeResponse,
  type RulesPayload,
} from "./referralProgramModel";

/** Every read on this page sits under this key. */
const ROOT = ["admin", "referral-program"] as const;
const PROGRAMME_KEY = [...ROOT, "programme"] as const;
const LIST_KEY = [...ROOT, "list"] as const;

/** The four frames: GET /admin/referral-insights (viewer, Thailand only). */
export function useReferralInsights(range: string) {
  return useQuery({
    queryKey: [...ROOT, "insights", range],
    queryFn: () => getReferralInsights({ range }),
    retry: false,
  });
}

/** One page of referrals: GET /admin/referrals (viewer). The shown page stays while the next loads. */
export function useReferralList(page: number, limit: number, search: string) {
  return useQuery({
    queryKey: [...LIST_KEY, page, limit, search],
    queryFn: () => getReferrals({ page, limit, search }),
    placeholderData: keepPreviousData,
    retry: false,
  });
}

/** One referral, read only while it is open: GET /admin/referrals/:friendId/receipt (viewer). */
export function useReferralReceipt(friendId: string | null) {
  return useQuery({
    queryKey: [...ROOT, "receipt", friendId],
    queryFn: () => getReferralReceipt(friendId ?? ""),
    enabled: friendId !== null,
    retry: false,
  });
}

/** The rules, the bonus period and the pause: GET /point/admin-referral-programme (Super Admin only). */
export function useProgramme() {
  return useQuery({
    queryKey: PROGRAMME_KEY,
    queryFn: async () =>
      toProgramme(await apiClient.get<ProgrammeResponse>(PROGRAMME_PATH)),
    retry: false,
    // Every visit reads the server: the app's client would show a payouts state up to 30 minutes old.
    refetchOnMount: "always",
  });
}

/**
 * PATCH /point/admin-referral-programme (Super Admin only). The server answers
 * with the whole record as saved (referral-programme.service.ts save returns
 * getForAdmin), so the page shows that answer and never what it sent.
 */
export function useSaveProgramme() {
  const queryClient = useQueryClient();
  return useMutation({
    // One queue for every save: each PATCH writes the whole record, so none may overlap another.
    scope: { id: "referral-programme" },
    mutationFn: async (payload: RulesPayload | PausePayload) =>
      toProgramme(
        await apiClient.saveReferralProgramme<ProgrammeResponse>(
          // The client types the body as copy strings; the DTO takes these numbers and switches.
          payload as unknown as Record<string, string>,
        ),
      ),
    onSuccess: (programme) => {
      queryClient.setQueryData(PROGRAMME_KEY, programme);
      // The table prints "N of <limit>", so a new limit must reach it.
      void queryClient.invalidateQueries({ queryKey: LIST_KEY });
    },
  });
}
