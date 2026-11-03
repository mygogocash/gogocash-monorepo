"use client";

import { useQuery } from "@tanstack/react-query";

import { getInviteCodeJourneys } from "@/lib/api/adminV2BrandsMarketingApi";

/** Every searched code's entry sits under this key, the code last. */
export const INVITE_CODE_JOURNEYS_KEY = [
  "admin",
  "ref",
  "invite-code-journeys",
] as const;

/**
 * Board 1B's read (#5402): GET /admin/referral-funnel/journeys for the one
 * code the admin searched (BE-19, #4971), or nothing while `code` is null.
 *
 * A member read: the API writes one access-log entry for each request
 * (`referral.invite_code_searched`), so a request goes out only when the
 * admin asks. No retry, and no read again on focus, reconnect or mount,
 * whatever the client's defaults say. The page keeps nothing past the query:
 * `gcTime: 0` drops the answer, and the friends' ids in it, as soon as the
 * panel that shows it closes or another code is searched.
 */
export function useInviteCodeJourneys(code: string | null) {
  return useQuery({
    queryKey: [...INVITE_CODE_JOURNEYS_KEY, code],
    queryFn: () => getInviteCodeJourneys({ code: code ?? "" }),
    enabled: code !== null,
    retry: false,
    gcTime: 0,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}
