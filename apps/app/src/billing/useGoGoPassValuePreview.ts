import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import type { GoGoPassValuePreview } from "@gogocash/contracts";

import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import {
  resolveMobileSessionAccountScope,
  resolveMobileSessionIdentity,
} from "@mobile/auth/session";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { getMobileEnv } from "@mobile/config/env";

import { createCustomerBillingApi } from "./api";

/*
 * The paywall's personal value card (brief section 3, "Truthful savings";
 * slice A5): the member's own trailing history from
 * GET /customer-billing/gogopass/value-preview.
 *
 * Read only while `enabled` (the screen passes "this member can buy and the
 * store prices are on screen"), only for a signed-in account in backend mode.
 * The body goes through the shared contract's parser in the billing client:
 * a `null` preview, a malformed body, a 429 or any other failure all mean no
 * card, never a guessed figure. The server caches for 24h per member, so one
 * read per paywall visit is plenty. The key carries the account scope, never
 * a credential.
 *
 * `settled` is false only while an enabled read is in flight, so the paywall
 * can report `gogopass_paywall_viewed.value_card_shown` from the real answer.
 */
export type GoGoPassValuePreviewState = {
  readonly preview: GoGoPassValuePreview | null;
  readonly settled: boolean;
};

export function useGoGoPassValuePreview(
  enabled: boolean,
): GoGoPassValuePreviewState {
  const env = useMemo(() => getMobileEnv(), []);
  const session = useMobileSessionSnapshot();
  const identity = useMemo(
    () => resolveMobileSessionIdentity(session),
    [session?._id, session?.access_token],
  );
  const scope = resolveMobileSessionAccountScope(session);
  const active =
    enabled &&
    env.accountDataSource === "backend" &&
    identity !== null &&
    scope !== null;

  const query = useQuery({
    enabled: active,
    queryKey: ["gogopass-value-preview", env.apiUrl, scope ?? "anon"],
    queryFn: async () => {
      const client = await getSharedMobileApiClient(env.apiUrl);
      if (!client || !identity) return null;
      return createCustomerBillingApi(client, identity).getGoGoPassValuePreview();
    },
    retry: false,
    staleTime: 10 * 60_000,
  });

  if (!active) return { preview: null, settled: true };
  return {
    preview: query.isSuccess ? query.data : null,
    settled: query.status !== "pending",
  };
}
