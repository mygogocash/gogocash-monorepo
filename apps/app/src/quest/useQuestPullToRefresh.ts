import { useCallback, useRef } from "react";
import { useQueryClient, type QueryKey } from "@tanstack/react-query";

import { refetchPublicCatalogResources } from "@mobile/account/accountResourcePrefetch";
import { getMobileEnv } from "@mobile/config/env";

export function isQuestRefreshQueryKey(queryKey: QueryKey): boolean {
  return (
    Array.isArray(queryKey) &&
    typeof queryKey[0] === "string" &&
    queryKey[0].startsWith("quest-")
  );
}

/** Refresh only the data visible on Quest plus its shared merchant catalog rail. */
export function useQuestPullToRefresh() {
  const queryClient = useQueryClient();
  const env = getMobileEnv();
  const inFlightRef = useRef(false);

  const onRefresh = useCallback(async () => {
    if (inFlightRef.current) {
      return;
    }

    inFlightRef.current = true;
    try {
      await Promise.all([
        queryClient.refetchQueries({
          predicate: (query) => isQuestRefreshQueryKey(query.queryKey),
          type: "active",
        }),
        refetchPublicCatalogResources(
          queryClient,
          env.apiUrl,
          env.accountDataSource,
        ),
      ]);
    } catch (error) {
      console.warn("[useQuestPullToRefresh] refresh failed", error);
    } finally {
      inFlightRef.current = false;
    }
  }, [env.accountDataSource, env.apiUrl, queryClient]);

  return { onRefresh };
}
