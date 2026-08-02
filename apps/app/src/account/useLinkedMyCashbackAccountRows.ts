import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import {
  normalizeLinkedMyCashbackAccounts,
  resolveLinkedMyCashbackAccountsQueryKey,
  type LinkedMyCashbackAccountRow,
} from "@mobile/account/linkedMyCashbackAccounts";
import { ApiError } from "@mobile/api/client";
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { resolveMobileSessionIdentity } from "@mobile/auth/session";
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
  const requestIdentity = useMemo(
    () => resolveMobileSessionIdentity(session),
    [session?._id, session?.access_token],
  );
  const queryKey = resolveLinkedMyCashbackAccountsQueryKey(
    env.apiUrl,
    requestIdentity,
  );
  const hasSafeSessionScope = queryKey[2] !== "anon";

  const query = useQuery<LinkedMyCashbackAccountRow[], Error>({
    enabled:
      useBackend &&
      Boolean(env.apiUrl?.trim()) &&
      Boolean(requestIdentity) &&
      hasSafeSessionScope,
    queryFn: async () => {
      const client = await getSharedMobileApiClient(env.apiUrl);
      if (!client) {
        throw new ApiError(
          "No mobile session store is available.",
          0,
          "SESSION_STORE_UNAVAILABLE",
        );
      }
      const payload = await client.get<unknown>(LINKED_MYCASHBACK_PATH, {
        expectedSessionIdentity: requestIdentity!,
      });
      return normalizeLinkedMyCashbackAccounts(payload);
    },
    queryKey,
    retry: false,
    staleTime: 30_000,
  });

  if (!useBackend) {
    return [];
  }

  return query.data ?? [];
}
