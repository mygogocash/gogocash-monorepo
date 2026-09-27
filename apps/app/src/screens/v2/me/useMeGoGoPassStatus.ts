import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";

import type { GoGoPassSubscriptionStatusResponse } from "@mobile/api/billingTypes";
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import {
  resolveMobileSessionAccountScope,
  resolveMobileSessionIdentity,
} from "@mobile/auth/session";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { createCustomerBillingApi } from "@mobile/billing/api";
import { getMobileEnv } from "@mobile/config/env";

import type { MeGoGoPassQueryState } from "./meV2Model";

/*
 * Read-only GoGoPass status for the Me card: one GET /customer-billing/gogopass
 * through the same validated billing client the membership screen uses, but
 * without the purchase controller or store SDK (the Me tab only displays).
 *
 * Backend mode only — fixtures and disabled data sources report `idle`, which
 * hides the card instead of painting a demo membership. The query key carries
 * the account scope, never a raw credential.
 */
export function useMeGoGoPassStatus(visible: boolean): {
  state: MeGoGoPassQueryState;
  data: GoGoPassSubscriptionStatusResponse | null;
  refetch: () => Promise<void>;
} {
  const env = useMemo(() => getMobileEnv(), []);
  const session = useMobileSessionSnapshot();
  const identity = useMemo(
    () => resolveMobileSessionIdentity(session),
    [session?._id, session?.access_token],
  );
  const scope = resolveMobileSessionAccountScope(session);
  const enabled =
    visible && env.accountDataSource === "backend" && identity !== null && scope !== null;

  const query = useQuery({
    enabled,
    queryKey: ["me-v2-gogopass-status", env.apiUrl, scope ?? "anon"],
    queryFn: async () => {
      const client = await getSharedMobileApiClient(env.apiUrl);
      if (!client || !identity) {
        throw new Error("GoGoPass status is unavailable without a session client.");
      }
      return createCustomerBillingApi(client, identity).getGoGoPassStatus();
    },
    retry: false,
    staleTime: 60_000,
  });

  const refetch = useCallback(async () => {
    if (enabled) await query.refetch();
  }, [enabled, query]);

  const state: MeGoGoPassQueryState = !enabled
    ? "idle"
    : query.isPending
      ? "loading"
      : query.isError
        ? "error"
        : "ready";

  return { state, data: enabled ? (query.data ?? null) : null, refetch };
}
