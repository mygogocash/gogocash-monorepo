"use client";

import { useQuery } from "@tanstack/react-query";

import { getMemberSignIns } from "@/lib/api/adminV2MembersQuestApi";

import type { SignInsRead } from "./memberModel";

/** As many sign-ins as the Login and tracking card lists (`LOGIN_FITS`). */
const HUB_SIGN_INS = { page: 1, limit: 7 } as const;

/**
 * The member's newest sign-ins for the hub's Last login and its Login and
 * tracking card (#3478). Only the hub calls it, so a section page never asks
 * for, or logs a read of, sign-ins it does not show.
 *
 * Every answered read writes one access-log row on the API, so the hub reads
 * once per visit, as the Member emails board does: never from a cache (the
 * IPs leave memory when the hub closes), never again behind the admin's
 * back, never retried.
 */
export function useMemberSignIns(userId: string): SignInsRead {
  const signInsQ = useQuery({
    queryKey: ["admin", "member-sign-ins", userId, "hub"],
    queryFn: () => getMemberSignIns(userId, HUB_SIGN_INS),
    enabled: Boolean(userId),
    gcTime: 0,
    refetchOnMount: "always",
    retry: false,
  });
  if (signInsQ.isPending) return { state: "loading" };
  if (signInsQ.isError) return { state: "error" };
  return { state: "ready", rows: signInsQ.data.data };
}
