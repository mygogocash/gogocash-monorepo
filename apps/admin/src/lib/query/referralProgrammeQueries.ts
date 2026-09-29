import { useQuery } from "@tanstack/react-query";
import apiClient from "@/lib/api";

export const referralProgrammeQueryKey = [
  "referral-programme",
  "admin",
] as const;

/** One toast for a failed load, however many sections share the query. */
export const REFERRAL_PROGRAMME_LOAD_TOAST = "referral-programme-load";

/**
 * `GET /point/admin-referral-programme`, shared by the programme wording form
 * and the inviter-reward and bonus-period sections so the record is fetched
 * once however many of them are mounted.
 *
 * `T` is each caller's view of the same record (copy, reward, or campaign
 * fields). A save answers with the whole record, so callers write it back with
 * `queryClient.setQueryData(referralProgrammeQueryKey, res)`.
 *
 * Every mount refetches (as each section's own fetch did) and a failed load is
 * not retried, so the error toast appears as promptly as before.
 */
export function useReferralProgramme<T>() {
  return useQuery({
    queryKey: referralProgrammeQueryKey,
    queryFn: () => apiClient.get<T>("/point/admin-referral-programme"),
    refetchOnMount: "always",
    retry: false,
  });
}
