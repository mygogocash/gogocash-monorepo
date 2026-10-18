import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import type { MobileApiRequestOptions } from "@mobile/api/client";
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import {
  resolveMobileSessionAccountScope,
  resolveMobileSessionIdentity,
  type MobileSessionIdentity,
} from "@mobile/auth/session";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { getMobileEnv } from "@mobile/config/env";
import { isCreditScoreEnabled } from "@mobile/config/featureFlags";
import {
  isUserRatingResponse,
  type UserRatingResponse,
} from "@mobile/rating/types";
import { mapRatingToViewModel } from "@mobile/rating/mapRatingToViewModel";

type UserRatingClient = {
  get(path: string, requestOptions?: MobileApiRequestOptions): Promise<unknown>;
};

export function userRatingQueryKey(apiUrl: string, sessionScope: string) {
  return ["user-rating", apiUrl, sessionScope] as const;
}

export async function fetchUserRatingPayload(
  client: UserRatingClient,
  requestIdentity: MobileSessionIdentity,
): Promise<UserRatingResponse | null> {
  const payload = await client.get("/user/rating", {
    expectedSessionIdentity: requestIdentity,
  });
  return isUserRatingResponse(payload) ? payload : null;
}

export function useUserRating() {
  const env = useMemo(() => getMobileEnv(), []);
  const session = useMobileSessionSnapshot();
  const sessionScope = resolveMobileSessionAccountScope(session);
  const requestIdentity = useMemo(
    () => resolveMobileSessionIdentity(session),
    [session?._id, session?.access_token],
  );
  const enabled =
    isCreditScoreEnabled() &&
    Boolean(env.apiUrl) &&
    env.accountDataSource === "backend" &&
    Boolean(sessionScope) &&
    Boolean(requestIdentity);

  const query = useQuery<UserRatingResponse | null>({
    enabled,
    queryKey: userRatingQueryKey(env.apiUrl, sessionScope ?? "session-pending"),
    queryFn: async () => {
      const client = await getSharedMobileApiClient(env.apiUrl);
      if (!client) {
        return null;
      }
      return fetchUserRatingPayload(client, requestIdentity!);
    },
    staleTime: 60_000,
  });

  const viewModel = useMemo(
    () => mapRatingToViewModel(query.data ?? null),
    [query.data],
  );

  return {
    viewModel,
    status: !enabled
      ? ("idle" as const)
      : query.isLoading
        ? ("loading" as const)
        : query.isError
          ? ("error" as const)
          : ("ready" as const),
    error: query.error,
    retry: () => {
      void query.refetch();
    },
    /** Pull to refresh: re-read the rating and settle when it is in (nothing to read while signed out or on test data). */
    refresh: async () => {
      if (enabled) await query.refetch();
    },
  };
}
