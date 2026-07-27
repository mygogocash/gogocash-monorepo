import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { getMobileEnv } from "@mobile/config/env";
import { isCreditScoreEnabled } from "@mobile/config/featureFlags";
import {
  isUserRatingResponse,
  type UserRatingResponse,
} from "@mobile/rating/types";
import { mapRatingToViewModel } from "@mobile/rating/mapRatingToViewModel";

export function useUserRating() {
  const env = useMemo(() => getMobileEnv(), []);
  const session = useMobileSessionSnapshot();
  const enabled =
    isCreditScoreEnabled() &&
    Boolean(env.apiUrl) &&
    env.accountDataSource === "backend" &&
    Boolean(session?.access_token);

  const query = useQuery<UserRatingResponse | null>({
    enabled,
    queryKey: ["user-rating", env.apiUrl, String(session?._id ?? "anon")],
    queryFn: async () => {
      const client = await getSharedMobileApiClient(env.apiUrl);
      if (!client) {
        return null;
      }
      const payload = await client.get("/user/rating");
      return isUserRatingResponse(payload) ? payload : null;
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
  };
}
