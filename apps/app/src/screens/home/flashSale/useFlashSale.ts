import { useQuery } from "@tanstack/react-query";
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";
import { NavigationContext } from "expo-router/react-navigation";

import { getMobileEnv } from "@mobile/config/env";
import { isFlashSaleEnabled } from "@mobile/config/featureFlags";
import { useCatalogCountry } from "@mobile/i18n/useCatalogCountry";
import { captureHandledException } from "@mobile/observability/client";

import { fetchFlashSaleCurrent, FlashSaleFetchError } from "./flashSaleApi";
import {
  flashSaleBoundaryDeviceMs,
  flashSaleServerOffsetMs,
  resolveFlashSaleView,
  type FlashSaleSnapshot,
  type FlashSaleView,
} from "./flashSaleModel";

/**
 * Query key root. I-home's pull-to-reload refetches every `['flash-sale']`
 * query by this prefix; the bar and the page share one cache entry per
 * `(apiUrl, country)`.
 */
export const FLASH_SALE_QUERY_KEY = "flash-sale";

/** The server caches `current` for 30s per market; re-reading sooner is waste. */
export const FLASH_SALE_STALE_MS = 30_000;
/** setTimeout's signed 32-bit ceiling (~24.8 days). */
const MAX_TIMER_MS = 2_147_483_647;

export function flashSaleQueryKey(apiUrl: string, country: string) {
  return [FLASH_SALE_QUERY_KEY, apiUrl, country] as const;
}

export type FlashSaleLoadStatus = "disabled" | "loading" | "ready" | "error" | "offline";

export type UseFlashSaleResult = {
  readonly status: FlashSaleLoadStatus;
  readonly snapshot: FlashSaleSnapshot | null;
  readonly view: FlashSaleView;
  /** serverNow − receivedAt for the countdown (0 without a snapshot). */
  readonly offsetMs: number;
  /** A response is shown but the latest re-read failed (offline page state). */
  readonly stale: boolean;
  /** The screen is focused and the app is in the foreground. */
  readonly active: boolean;
  readonly refetch: () => Promise<void>;
};

/**
 * Focus without a router hook: undefined outside a navigator reads as
 * focused (the same approach as ShimmerBlock), so the hook works on Home, on
 * the page and in the render harness.
 */
function useScreenFocused(): boolean {
  const navigation = useContext(NavigationContext);
  const [focused, setFocused] = useState(() => navigation?.isFocused() ?? true);
  useEffect(() => {
    if (!navigation) return;
    setFocused(navigation.isFocused());
    const offFocus = navigation.addListener("focus", () => setFocused(true));
    const offBlur = navigation.addListener("blur", () => setFocused(false));
    return () => {
      offFocus();
      offBlur();
    };
  }, [navigation]);
  return focused;
}

function useAppActive(): boolean {
  const [active, setActive] = useState(() => AppState.currentState !== "background");
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      setActive(state === "active");
    });
    return () => subscription.remove();
  }, []);
  return active;
}

function isOfflineError(error: unknown): boolean {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true;
  return error instanceof FlashSaleFetchError && error.kind === "network";
}

/**
 * The current Flash Sale for the member's market, on the server clock.
 *
 * - Off (`disabled`) unless the build flag is literally "1" and the app reads
 *   the backend: fixtures mode has no Flash Sale, so nothing is invented.
 * - Re-reads when the screen regains focus or the app returns to the
 *   foreground (a suspended app runs no timers), once the 30s cache is stale.
 * - At each boundary — an upcoming start or a live end — the view is
 *   re-resolved and the server is asked ONCE per boundary. A live campaign
 *   past its end collapses whatever the re-read says; a re-read that returns
 *   the same campaign never loops.
 * - Transport failures are expected (offline) and not reported; http and
 *   shape failures are logged with their class only, never a URL or body.
 */
export function useFlashSale({ enabled = true }: { readonly enabled?: boolean } = {}): UseFlashSaleResult {
  const env = useMemo(() => getMobileEnv(), []);
  const country = useCatalogCountry();
  const canFetch =
    enabled && isFlashSaleEnabled() && env.accountDataSource === "backend" && Boolean(env.apiUrl);

  const query = useQuery<FlashSaleSnapshot, Error>({
    enabled: canFetch,
    queryKey: flashSaleQueryKey(env.apiUrl, country),
    queryFn: ({ signal }) => fetchFlashSaleCurrent({ baseUrl: env.apiUrl, country, signal }),
    retry: false,
    staleTime: FLASH_SALE_STALE_MS,
  });

  const focused = useScreenFocused();
  const appActive = useAppActive();
  const active = focused && appActive;
  const snapshot = canFetch ? (query.data ?? null) : null;
  const [nowMs, setNowMs] = useState(() => Date.now());
  const { refetch: queryRefetch, dataUpdatedAt, error } = query;

  const refetch = useCallback(async () => {
    if (!canFetch || (dataUpdatedAt > 0 && Date.now() - dataUpdatedAt < FLASH_SALE_STALE_MS)) return;
    await queryRefetch({ cancelRefetch: false });
  }, [canFetch, dataUpdatedAt, queryRefetch]);

  // A new response or a return to the screen re-reads the clock.
  useEffect(() => {
    setNowMs(Date.now());
  }, [snapshot, active]);

  // Focus / foreground: re-read once the server cache window has passed.
  useEffect(() => {
    if (!canFetch || !active) return;
    if (dataUpdatedAt > 0 && Date.now() - dataUpdatedAt >= FLASH_SALE_STALE_MS) {
      // Join a re-read already in flight: a burst of background/foreground
      // flaps (Control Center, a Face ID sheet) would otherwise abort and
      // restart the request once per flap.
      void queryRefetch({ cancelRefetch: false });
    }
  }, [active, canFetch, dataUpdatedAt, queryRefetch]);

  const boundaryAskedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!canFetch || !active || !snapshot) return;
    const boundary = flashSaleBoundaryDeviceMs(snapshot);
    const campaign = snapshot.response.campaign;
    if (boundary === null || !campaign) return;
    const key = `${campaign.id}:${snapshot.response.status}:${boundary}`;
    const onBoundary = () => {
      setNowMs(Date.now());
      if (boundaryAskedRef.current === key) return;
      boundaryAskedRef.current = key;
      void queryRefetch({ cancelRefetch: false });
    };
    const delay = boundary - Date.now();
    if (delay <= 0) {
      onBoundary();
      return;
    }
    // Windows are at most 48h (+12h lead); a later boundary is not ours to
    // time (and would overflow setTimeout into an immediate fire).
    if (delay > MAX_TIMER_MS) return;
    const timer = setTimeout(onBoundary, delay);
    return () => clearTimeout(timer);
  }, [active, canFetch, queryRefetch, snapshot]);

  useEffect(() => {
    if (!error || isOfflineError(error)) return;
    captureHandledException(error, {
      surface: "flash_sale",
      kind: error instanceof FlashSaleFetchError ? error.kind : "unknown",
    });
  }, [error]);

  const view = useMemo(() => resolveFlashSaleView(snapshot, nowMs), [nowMs, snapshot]);
  const offsetMs = snapshot ? flashSaleServerOffsetMs(snapshot) : 0;

  let status: FlashSaleLoadStatus;
  if (!canFetch) status = "disabled";
  else if (snapshot) status = "ready";
  else if (error) status = isOfflineError(error) ? "offline" : "error";
  else status = "loading";

  return {
    status,
    snapshot,
    view,
    offsetMs,
    stale: Boolean(snapshot && error),
    active,
    refetch,
  };
}
