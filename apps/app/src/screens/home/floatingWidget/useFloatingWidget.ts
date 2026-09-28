import { useQuery } from "@tanstack/react-query";
import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AppState } from "react-native";
import { NavigationContext } from "expo-router/react-navigation";

import { parseIsoInstantMs, type FloatingWidget } from "@gogocash/contracts";

import { getMobileEnv } from "@mobile/config/env";
import { useCatalogCountry } from "@mobile/i18n/useCatalogCountry";

import { fetchFloatingWidget, floatingWidgetQueryKey } from "./floatingWidgetApi";
import {
  markFloatingWidgetDismissed,
  readFloatingWidgetPrefs,
  saveFloatingWidgetPosition,
  type FloatingWidgetPosition,
} from "./floatingWidgetModel";

/** Cached data stays usable; Home activation explicitly revalidates it. */
const FLOATING_WIDGET_STALE_MS = 5 * 60_000;
/** Long deadlines rearm in bounded chunks, below setTimeout's 32-bit ceiling. */
const EXPIRY_TIMER_MAX_MS = 24 * 60 * 60_000;

/**
 * The single active widget for the member's market, or null.
 *
 * `enabled` is the build flag (and any caller gate). The widget is public,
 * admin-configured content, so it loads in `backend` and `fixtures` modes
 * alike (the same rule as Home banners and app-open popups); `disabled` mode
 * and a missing API URL never fetch. The server kill switch returns
 * `{ widget: null }`, so rollback needs no client build.
 *
 * At `endsAt`, hide locally and independently ask for the next widget. An
 * expired cached response never stays visible while the network is pending.
 * This contract has no server-clock offset, so expiry uses the device clock.
 */
export function useFloatingWidget(enabled: boolean): FloatingWidget | null {
  const env = useMemo(() => getMobileEnv(), []);
  const region = useCatalogCountry();
  const canFetch =
    enabled && Boolean(env.apiUrl) && env.accountDataSource !== "disabled";

  const query = useQuery<FloatingWidget | null, Error>({
    enabled: canFetch,
    queryFn: () => fetchFloatingWidget(env.apiUrl, fetch, region),
    queryKey: floatingWidgetQueryKey(env.apiUrl, region),
    retry: false,
    staleTime: FLOATING_WIDGET_STALE_MS,
  });

  const widget = canFetch ? (query.data ?? null) : null;
  const endsAtMs = widget ? parseIsoInstantMs(widget.endsAt) : null;
  const { refetch } = query;
  const focused = useScreenFocused();
  const appActive = useAppActive();
  const active = focused && appActive;
  const [, setNowMs] = useState(Date.now);

  // No server cache: an admin edit should appear on the next Home visit,
  // even with fresh cached data. Join mount/pull/foreground reads in flight.
  useEffect(() => {
    if (canFetch && active) void refetch({ cancelRefetch: false });
  }, [active, canFetch, refetch]);

  useEffect(() => {
    if (!active || endsAtMs === null) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const checkExpiry = () => {
      const now = Date.now();
      const remaining = endsAtMs - now;
      if (remaining <= 0) {
        setNowMs(now);
        void refetch({ cancelRefetch: false });
        return;
      }
      // No intermediate network reads or render ticks. Recheck the clock
      // when a bounded chunk ends and arm the remaining deadline.
      timer = setTimeout(checkExpiry, Math.min(remaining, EXPIRY_TIMER_MAX_MS));
    };
    checkExpiry();
    return () => clearTimeout(timer);
  }, [active, endsAtMs, refetch]);

  // Focus/foreground changes render with the current clock immediately,
  // before either their refresh or the expiry effect can finish.
  return endsAtMs !== null && endsAtMs > Date.now() ? widget : null;
}

/**
 * Foreground check for animations, autoplay and the prefs re-read. Only
 * `background` and `inactive` count as away: iOS can report `unknown` at
 * launch, and waiting for an `active` change event that never comes would
 * keep the widget from ever loading.
 */
function isForegroundAppState(status: string | null | undefined): boolean {
  return status !== "background" && status !== "inactive";
}

export function useAppActive(): boolean {
  const [active, setActive] = useState(() =>
    isForegroundAppState(AppState.currentState),
  );
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (status) => {
      setActive(isForegroundAppState(status));
    });
    return () => subscription.remove();
  }, []);
  return active;
}

/**
 * Whether Home is the focused screen. A plain context read (no navigator =
 * focused), the same seam `ShimmerBlock` and `HomeV2QuestBadge` use, so the
 * retained Home tab stops looping while another screen is in front.
 */
export function useScreenFocused(): boolean {
  const navigation = useContext(NavigationContext);
  const [focused, setFocused] = useState(() => navigation?.isFocused() ?? true);
  useEffect(() => {
    if (!navigation) return undefined;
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

export type FloatingWidgetPrefsState = {
  /** False until the device store has answered for this widget id. */
  readonly ready: boolean;
  readonly dismissed: boolean;
  readonly position: FloatingWidgetPosition | null;
  readonly dismiss: () => void;
  readonly savePosition: (position: FloatingWidgetPosition) => void;
};

type LoadedPrefs = {
  readonly widgetId: string;
  readonly dismissed: boolean;
  readonly position: FloatingWidgetPosition | null;
};

/**
 * Per-device position and today's dismissal for `widgetId`.
 *
 * `ready` stays false until the store answers, so a widget dismissed earlier
 * today never flashes on screen. The store is read again whenever the app
 * returns to the foreground, which is when a new Bangkok day can have begun.
 */
export function useFloatingWidgetPrefs(
  widgetId: string | null,
  appActive: boolean,
): FloatingWidgetPrefsState {
  const [loaded, setLoaded] = useState<LoadedPrefs | null>(null);
  /** Bumped by every local write, so a read that started earlier is dropped. */
  const writeSeq = useRef(0);

  useEffect(() => {
    if (!widgetId || !appActive) return undefined;
    let live = true;
    const seq = writeSeq.current;
    void readFloatingWidgetPrefs(widgetId, Date.now()).then((prefs) => {
      if (live && seq === writeSeq.current) setLoaded({ widgetId, ...prefs });
    });
    return () => {
      live = false;
    };
  }, [appActive, widgetId]);

  const dismiss = useCallback(() => {
    if (!widgetId) return;
    writeSeq.current += 1;
    setLoaded((current) => ({
      widgetId,
      position: current?.widgetId === widgetId ? current.position : null,
      dismissed: true,
    }));
    void markFloatingWidgetDismissed(widgetId, Date.now());
  }, [widgetId]);

  const savePosition = useCallback(
    (position: FloatingWidgetPosition) => {
      if (!widgetId) return;
      writeSeq.current += 1;
      setLoaded((current) => ({
        widgetId,
        dismissed: current?.widgetId === widgetId ? current.dismissed : false,
        position,
      }));
      void saveFloatingWidgetPosition(widgetId, position);
    },
    [widgetId],
  );

  const current = loaded && loaded.widgetId === widgetId ? loaded : null;
  return {
    ready: current !== null,
    dismissed: current?.dismissed ?? false,
    position: current?.position ?? null,
    dismiss,
    savePosition,
  };
}
