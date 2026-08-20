"use client";

import { useQuery } from "@tanstack/react-query";
import { useSession } from "next-auth/react";
import { apiClient } from "@/lib/api";
import type { RolesResponse } from "@/types/api";

export const ROLES_QUERY_KEY = ["admin", "roles"] as const;

/**
 * Single shared query for the API role catalog (built-in + custom). Used by
 * `usePermissions`, the Role Management page, and the Admin Users table so they
 * share one cache entry and one fetcher.
 *
 * `GET /admin/roles` is the source of truth. Do not fold a failed fetch into
 * the in-memory `roleStore` seed — that hid outages and made custom roles
 * vanish. Invite and sidebar gating still work from session permissions via
 * `usePermissions`.
 */
export function useRolesQuery() {
  const { status } = useSession();
  return useQuery<RolesResponse>({
    queryKey: ROLES_QUERY_KEY,
    queryFn: () => apiClient.getRoles(),
    staleTime: 60_000,
    enabled: status === "authenticated",
  });
}
