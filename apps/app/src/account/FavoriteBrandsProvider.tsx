import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PropsWithChildren,
} from "react";

import {
  fetchFavoriteOffers,
  toggleFavoriteOffer,
} from "@mobile/account/favoriteResource";
import type { CatalogBrand } from "@mobile/api/catalogMapper";
import {
  trackFavoriteAdded,
  trackFavoriteRemoved,
} from "@mobile/analytics/events";
import { hasUsableMobileSessionToken } from "@mobile/auth/sessionValidity";
import {
  mobileSessionMatchesIdentity,
  resolveMobileSessionIdentity,
  type MobileSessionIdentity,
} from "@mobile/auth/session";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { getMobileEnv } from "@mobile/config/env";

export const INITIAL_FAVORITE_OFFER_IDS = [
  "brand-grocery-galaxy-1001",
  "brand-glow-theory-1005",
] as const;

type FavoriteBrandsContextValue = {
  readonly favoriteIds: readonly string[];
  /**
   * #1414 — the member's favorites as brand rows, straight from
   * `GET /offer/favorite/...`. `null` in fixtures mode, where there is no
   * backend to ask and the screen keeps its parity-fixture behaviour.
   */
  readonly favoriteBrands: readonly CatalogBrand[] | null;
  isFavorite: (id: string) => boolean;
  /**
   * Flips the heart at once and resolves with what really happened: "added" or
   * "removed" once the server has it (or at once without a server), "failed" when
   * the server refused and the heart went back. Callers that only flip may ignore it.
   */
  toggleFavorite: (id: string, options?: { sourceSection?: string }) => Promise<FavoriteToggleOutcome>;
};

export type FavoriteToggleOutcome = "added" | "removed" | "failed";

const FavoriteBrandsContext = createContext<FavoriteBrandsContextValue | null>(null);

/**
 * Apply optimistic toggles made while the initial fetch was in flight on top of the
 * server favorites. The server list is the base (so existing favorites are preserved);
 * each pending entry re-applies the user's intent (true = favorited, false = removed).
 */
function mergePendingFavoriteToggles(
  serverIds: readonly string[],
  pending: ReadonlyMap<string, boolean>,
): string[] {
  const merged = new Set(serverIds);
  for (const [id, desiredFavorite] of pending) {
    if (desiredFavorite) {
      merged.add(id);
    } else {
      merged.delete(id);
    }
  }
  return [...merged];
}

export function FavoriteBrandsProvider({ children }: PropsWithChildren) {
  const env = getMobileEnv();
  const session = useMobileSessionSnapshot();
  const sessionIdentity = resolveMobileSessionIdentity(session);
  const ownerRef = useRef(sessionIdentity);
  if (!ownerRef.current && sessionIdentity) {
    ownerRef.current = sessionIdentity;
  }
  const ownerActive = Boolean(
    ownerRef.current && mobileSessionMatchesIdentity(session, ownerRef.current),
  );
  const isAuthed =
    ownerActive && hasUsableMobileSessionToken(session, env.accountDataSource);
  const [favoriteIds, setFavoriteIds] = useState<readonly string[]>(() =>
    env.accountDataSource === "backend" ? [] : [...INITIAL_FAVORITE_OFFER_IDS],
  );
  // #1414 — the favorites list itself, as returned by the server. Stays null
  // until a backend fetch settles, which is what tells the screen to keep its
  // fixtures behaviour rather than render an empty list it cannot populate.
  const [favoriteBrands, setFavoriteBrands] = useState<
    readonly CatalogBrand[] | null
  >(null);
  // Mirror committed favorites so toggleFavorite reads the latest set without depending
  // on `favoriteIds` (which would re-create the callback on every favorites change).
  const favoriteIdsRef = useRef(favoriteIds);
  favoriteIdsRef.current = favoriteIds;

  const favoritesFetchEpochRef = useRef(0);
  // Optimistic toggles recorded while the initial backend fetch is in flight, merged
  // onto the resolved server favorites so a toggle never erases the user's existing set.
  const pendingTogglesRef = useRef<Map<string, boolean>>(new Map());
  const initialFetchInFlightRef = useRef(false);
  // A heart saved while the first load is in flight; that load may predate the
  // save, so the list is re-read once it settles.
  const refreshAfterInitialFetchRef = useRef<MobileSessionIdentity | null>(null);
  const refreshFavoriteBrandsRef = useRef<(identity: MobileSessionIdentity) => void>(
    () => undefined,
  );

  useEffect(() => {
    let cancelled = false;
    const fetchEpoch = ++favoritesFetchEpochRef.current;
    refreshAfterInitialFetchRef.current = null;

    if (env.accountDataSource !== "backend" || !env.apiUrl) {
      initialFetchInFlightRef.current = false;
      pendingTogglesRef.current.clear();
      return () => {
        cancelled = true;
      };
    }

    if (!isAuthed) {
      initialFetchInFlightRef.current = false;
      pendingTogglesRef.current.clear();
      setFavoriteIds([]);
      setFavoriteBrands(null);
      return () => {
        cancelled = true;
      };
    }

    initialFetchInFlightRef.current = true;
    pendingTogglesRef.current.clear();

    const settle = (
      serverIds: readonly string[],
      serverBrands: readonly CatalogBrand[] | null = null,
    ) => {
      // Ignore a fetch superseded by a later effect run (deps changed / logged out).
      if (cancelled || fetchEpoch !== favoritesFetchEpochRef.current) {
        return;
      }
      setFavoriteIds(mergePendingFavoriteToggles(serverIds, pendingTogglesRef.current));
      setFavoriteBrands(serverBrands);
      pendingTogglesRef.current.clear();
      initialFetchInFlightRef.current = false;
      const deferredRefresh = refreshAfterInitialFetchRef.current;
      refreshAfterInitialFetchRef.current = null;
      if (deferredRefresh) {
        refreshFavoriteBrandsRef.current(deferredRefresh);
      }
    };

    const requestIdentity = ownerRef.current;
    if (!requestIdentity) {
      settle([]);
      return () => {
        cancelled = true;
      };
    }

    void fetchFavoriteOffers({
      apiUrl: env.apiUrl,
      requestIdentity,
    })
      .then(({ ids, brands }) => settle(ids, brands))
      .catch(() => settle([], []));

    return () => {
      cancelled = true;
    };
  }, [env.accountDataSource, env.apiUrl, isAuthed]);

  // A saved heart re-reads the list so a newly added brand arrives with its
  // name and logo. Only the newest re-read lands, and a session change voids it.
  const brandsRefreshEpochRef = useRef(0);
  const refreshFavoriteBrands = useCallback(
    (requestIdentity: MobileSessionIdentity) => {
      if (!env.apiUrl) {
        return;
      }
      if (initialFetchInFlightRef.current) {
        refreshAfterInitialFetchRef.current = requestIdentity;
        return;
      }
      const refreshEpoch = ++brandsRefreshEpochRef.current;
      const fetchEpoch = favoritesFetchEpochRef.current;
      void fetchFavoriteOffers({ apiUrl: env.apiUrl, requestIdentity })
        .then(({ brands }) => {
          if (
            refreshEpoch === brandsRefreshEpochRef.current &&
            fetchEpoch === favoritesFetchEpochRef.current
          ) {
            setFavoriteBrands(brands);
          }
        })
        .catch(() => undefined);
    },
    [env.apiUrl],
  );
  refreshFavoriteBrandsRef.current = refreshFavoriteBrands;

  const isFavorite = useCallback(
    (id: string) => favoriteIds.includes(id),
    [favoriteIds],
  );

  const toggleFavorite = useCallback(
    (id: string, options?: { sourceSection?: string }): Promise<FavoriteToggleOutcome> => {
      // Race-free intent: read the mirrored ref BEFORE setState so concurrent taps
      // and the backend rollback path share one source of truth.
      const willFavorite = !favoriteIdsRef.current.includes(id);
      const kept: FavoriteToggleOutcome = willFavorite ? "added" : "removed";
      const sourceSection = options?.sourceSection;

      if (willFavorite) {
        trackFavoriteAdded(null, { brandId: id, sourceSection });
      } else {
        trackFavoriteRemoved(null, { brandId: id, sourceSection });
      }

      setFavoriteIds((previous) => {
        const has = previous.includes(id);
        if (willFavorite) {
          return has ? previous : [...previous, id];
        }
        return has ? previous.filter((entry) => entry !== id) : previous;
      });

      // While the initial fetch is still resolving, record the intent so the incoming
      // server favorites are merged with this toggle instead of dropping it (or dropping
      // the user's existing favorites). Once the fetch has settled there is nothing to
      // race, so no pending entry is needed.
      if (initialFetchInFlightRef.current) {
        pendingTogglesRef.current.set(id, willFavorite);
      }

      if (env.accountDataSource === "backend" && env.apiUrl && isAuthed) {
        const requestIdentity = ownerRef.current;
        if (!requestIdentity) {
          // As before: the flip stays on this device; the heart shows what the member sees.
          return Promise.resolve(kept);
        }
        return toggleFavoriteOffer({
          apiUrl: env.apiUrl,
          offerId: id,
          requestIdentity,
        }).then((): FavoriteToggleOutcome => {
          refreshFavoriteBrands(requestIdentity);
          return kept;
        }, (): FavoriteToggleOutcome => {
          // Roll back the optimistic change, and if the fetch is still in flight, record
          // the reverted truth so the merge does not re-apply the failed toggle.
          if (initialFetchInFlightRef.current) {
            pendingTogglesRef.current.set(id, !willFavorite);
          }
          setFavoriteIds((previous) =>
            previous.includes(id)
              ? previous.filter((entry) => entry !== id)
              : [...previous, id],
          );
          // Correct the optimistic analytics emit — emit the opposite event.
          if (willFavorite) {
            trackFavoriteRemoved(null, { brandId: id, sourceSection });
          } else {
            trackFavoriteAdded(null, { brandId: id, sourceSection });
          }
          return "failed";
        });
      }
      return Promise.resolve(kept);
    },
    [env.accountDataSource, env.apiUrl, isAuthed, refreshFavoriteBrands],
  );

  // The server list only changes on a re-read, so a removal would linger until
  // then; following the hearts drops it at once and brings it back on rollback.
  const visibleFavoriteBrands = useMemo(
    () =>
      favoriteBrands?.filter((brand) => favoriteIds.includes(brand.id)) ?? null,
    [favoriteBrands, favoriteIds],
  );

  const value = useMemo(
    () => ({
      favoriteBrands: visibleFavoriteBrands,
      favoriteIds,
      isFavorite,
      toggleFavorite,
    }),
    [visibleFavoriteBrands, favoriteIds, isFavorite, toggleFavorite],
  );

  return (
    <FavoriteBrandsContext.Provider value={value}>{children}</FavoriteBrandsContext.Provider>
  );
}

export function useFavoriteBrands(): FavoriteBrandsContextValue {
  const context = useContext(FavoriteBrandsContext);
  if (!context) {
    throw new Error("useFavoriteBrands must be used within <FavoriteBrandsProvider>");
  }
  return context;
}
