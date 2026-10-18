import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { resolveMobileSessionAccountScope, resolveMobileSessionIdentity } from "@mobile/auth/session";
import { hasUsableMobileSessionToken } from "@mobile/auth/sessionValidity";
import { useMobileSessionHydrated } from "@mobile/auth/useMobileSessionHydrated";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { getMobileEnv } from "@mobile/config/env";
import { useCatalogCountry } from "@mobile/i18n/useCatalogCountry";
import type { BrandDirectoryStore } from "@mobile/screens/discovery/discoveryTypes";

import { fetchSavedProducts, fetchSavedShops, SAVED_ITEMS_QUERY_ROOT, setSavedItem, type SavedKind } from "./savedItemsResource";

type SavedList = { refs: readonly string[]; stores: readonly BrandDirectoryStore[] };

const EMPTY: SavedList = { refs: [], stores: [] };

/** The list after one heart tap: saved goes first (newest first), removed leaves the refs and the cards. */
function applyTap(list: SavedList, ref: string, saved: boolean): SavedList {
  const refs = list.refs.filter((entry) => entry !== ref);
  if (saved) return { refs: [ref, ...refs], stores: list.stores };
  return { refs, stores: list.stores.filter((store) => String(store.xtraShopId) !== ref) };
}

/**
 * Saved Xtra shops or saved products (owner, 2026-10-11): the answer every heart of that
 * kind and the รายการโปรด page share. A tap shows at once and goes back if the server
 * refuses. Without a signed-in member, or on test data, taps stay on this device and
 * nothing is sent (as today's brand heart, FavoriteBrandsProvider).
 */
export function useSavedItems(kind: SavedKind) {
  const env = getMobileEnv();
  const session = useMobileSessionSnapshot();
  const hydrated = useMobileSessionHydrated();
  const regionCode = useCatalogCountry();
  const queryClient = useQueryClient();
  const identity = resolveMobileSessionIdentity(session);
  const remote = env.accountDataSource === "backend" && Boolean(env.apiUrl) && hasUsableMobileSessionToken(session, env.accountDataSource) && identity !== null;
  // Saved shops are shown for the member's region (the server joins today's shops there).
  const queryKey = [SAVED_ITEMS_QUERY_ROOT, env.apiUrl, resolveMobileSessionAccountScope(session), kind, kind === "shop" ? regionCode : null, remote];

  const query = useQuery<SavedList, Error>({
    enabled: hydrated,
    queryFn: async () => {
      if (!remote || !identity) return EMPTY;
      return kind === "shop"
        ? fetchSavedShops({ apiUrl: env.apiUrl, regionCode, requestIdentity: identity })
        : { ...(await fetchSavedProducts({ apiUrl: env.apiUrl, requestIdentity: identity })), stores: [] };
    },
    queryKey,
    retry: false,
    // A device-only list has nothing to reload; reloading would wipe its taps.
    staleTime: remote ? 0 : Infinity,
  });

  const tap = useMutation<void, Error, { ref: string; saved: boolean }, { previous: SavedList | undefined }>({
    mutationFn: async ({ ref, saved }) => {
      if (!remote || !identity) return;
      await setSavedItem({ apiUrl: env.apiUrl, kind, ref, requestIdentity: identity, saved });
    },
    onError: (_error, _tap, context) => {
      queryClient.setQueryData(queryKey, context?.previous);
    },
    onMutate: async ({ ref, saved }) => {
      await queryClient.cancelQueries({ queryKey });
      const previous = queryClient.getQueryData<SavedList>(queryKey);
      queryClient.setQueryData<SavedList>(queryKey, applyTap(previous ?? EMPTY, ref, saved));
      return { previous };
    },
    onSettled: () => {
      if (remote) void queryClient.invalidateQueries({ queryKey });
    },
  });

  const list = query.data ?? EMPTY;
  const isSaved = (ref: string) => list.refs.includes(ref);
  return {
    isSaved,
    /**
     * Pull to refresh: re-read the member's saved list from the server. A
     * device-only list (signed out, test data) has nothing to re-read, and
     * re-reading it would wipe its taps, so it is left be.
     */
    refresh: async () => {
      if (remote) await query.refetch();
    },
    refs: list.refs,
    retry: () => void query.refetch(),
    status: query.isPending ? ("loading" as const) : query.isError ? ("error" as const) : ("ready" as const),
    stores: list.stores,
    toggle: (ref: string) => tap.mutate({ ref, saved: !isSaved(ref) }),
  };
}
