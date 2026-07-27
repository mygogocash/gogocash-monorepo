import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import {
  normalizeLinkedMyCashbackAccounts,
  type LinkedMyCashbackAccountRow,
} from "@mobile/account/linkedMyCashbackAccounts";
import { ApiError } from "@mobile/api/client";
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { getMobileEnv } from "@mobile/config/env";

const LINKED_MYCASHBACK_PATH = "/user/balance/me/mycashback";

/**
 * Live linked-MyCashback rows for the profile link section (#957).
 *
 * Fixtures mode returns [] here — the panel still passes its design-parity
 * fixture list into `resolveLinkedMyCashbackAccounts`. Backend mode fetches
 * GET /user/balance/me/mycashback and maps with the fail-closed normalizer.
 */
export function useLinkedMyCashbackAccountRows(): LinkedMyCashbackAccountRow[] {
  const env = useMemo(() => getMobileEnv(), []);
  const session = useMobileSessionSnapshot();
  const useBackend = env.accountDataSource === "backend";
  const hasSessionToken =
    typeof session?.access_token === "string" &&
    session.access_token.trim().length > 0;

  const query = useQuery<LinkedMyCashbackAccountRow[], Error>({
    enabled: useBackend && Boolean(env.apiUrl?.trim()) && hasSessionToken,
    queryFn: async () => {
      const client = await getSharedMobileApiClient(env.apiUrl);
      if (!client) {
        throw new ApiError(
          "No mobile session store is available.",
          0,
          "SESSION_STORE_UNAVAILABLE",
        );
      }
      const payload = await client.get<unknown>(LINKED_MYCASHBACK_PATH);
      return normalizeLinkedMyCashbackAccounts(payload);
    },
    queryKey: [
      "linkedMyCashbackAccounts",
      env.apiUrl,
      hasSessionToken ? "authed" : "anon",
    ],
    retry: false,
    staleTime: 30_000,
  });

  if (!useBackend) {
    return [];
  }

  return query.data ?? [];
}
