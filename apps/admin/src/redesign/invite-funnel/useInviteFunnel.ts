"use client";

import { useQuery } from "@tanstack/react-query";

import { getReferralFunnel } from "@/lib/api/adminModulesApi";

import type { FunnelRangeParam } from "./inviteFunnelModel";

/**
 * Page 46's one read (#4235): GET /admin/referral-funnel through the classic
 * page's client and query key (InviteFunnelPanel.tsx), so both share one
 * cache entry. No retry, so a failed read shows Could not load at once.
 */
export function useInviteFunnel(range: FunnelRangeParam) {
  return useQuery({
    queryKey: ["admin", "ref", "funnel", range],
    queryFn: () => getReferralFunnel({ range }),
    retry: false,
  });
}
