import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { mobileShellLayout } from "@mobile/design/webDesignParity";
import type { BottomNavRouteId } from "@mobile/navigation/bottomNavActiveRoute";

/**
 * Who renders the bottom dock.
 *
 * Historically every screen rendered its own `CustomerMobileBottomNav`. That
 * is still right for the stack routes that show it (/spend, /category/[name],
 * /shop/[id], /login, wallet, membership, ...): they are not siblings of one
 * another, so there is no shared parent to hoist into.
 *
 * Inside `(tabs)` there IS one — and the per-screen copy was actively harmful.
 * The dock sat inside the animated scene, so any tab transition dragged it
 * along: `shift` showed two offset docks sliding past each other, `fade`
 * cross-faded two copies. The layout now renders exactly one dock outside the
 * scene, and this context tells the screens underneath to skip theirs.
 *
 * A context rather than a prop because the render sites are deep and shared:
 * `AccountPageShell` backs both the Quest/Profile TABS and half a dozen STACK
 * routes, so it cannot simply drop its dock — it has to know where it is.
 * Outside the provider `hosted` is false and nothing changes.
 */
type ActiveTabPressHandler = (routeId: BottomNavRouteId) => void;

type BottomNavHostValue = {
  hosted: boolean;
  registerActiveTabPress: (handler: ActiveTabPressHandler | null) => void;
  /** Whether `handler` is the one the dock reaches now. */
  ownsActiveTabPress: (handler: ActiveTabPressHandler) => boolean;
  dispatchActiveTabPress: ActiveTabPressHandler;
  suppressed: boolean;
  addSuppressor: (delta: 1 | -1) => void;
};

const NOOP_HOST: BottomNavHostValue = {
  hosted: false,
  registerActiveTabPress: () => undefined,
  ownsActiveTabPress: () => false,
  dispatchActiveTabPress: () => undefined,
  suppressed: false,
  addSuppressor: () => undefined,
};

/**
 * The hoisted (tabs) dock follows the same chrome rule as home metrics:
 * phone + tablet keep it; desktop (≥1024) is header + footer only.
 */
export function shouldRenderHostedBottomNav({
  suppressed,
  viewportWidth,
}: {
  suppressed: boolean;
  viewportWidth: number;
}): boolean {
  return (
    !suppressed && viewportWidth < mobileShellLayout.desktopBreakpoint
  );
}

const BottomNavHostContext = createContext<BottomNavHostValue>(NOOP_HOST);

export function BottomNavHostProvider({ children }: { children: ReactNode }) {
  // A ref, not state: re-tapping the active tab must not re-render the whole
  // tab subtree. Tabs keep visited scenes mounted, so the slot belongs to the
  // FOCUSED one (useHostedActiveTabPress registers on focus), not the last mounted.
  const handlerRef = useRef<ActiveTabPressHandler | null>(null);
  const [suppressors, setSuppressors] = useState(0);

  const addSuppressor = useCallback((delta: 1 | -1) => {
    setSuppressors((count) => Math.max(0, count + delta));
  }, []);

  const value = useMemo<BottomNavHostValue>(
    () => ({
      hosted: true,
      registerActiveTabPress: (handler) => {
        handlerRef.current = handler;
      },
      ownsActiveTabPress: (handler) => handlerRef.current === handler,
      dispatchActiveTabPress: (routeId) => handlerRef.current?.(routeId),
      suppressed: suppressors > 0,
      addSuppressor,
    }),
    [addSuppressor, suppressors],
  );

  return (
    <BottomNavHostContext.Provider value={value}>
      {children}
    </BottomNavHostContext.Provider>
  );
}

/** `true` when an ancestor layout already renders the dock for this screen. */
export function useBottomNavHosted(): boolean {
  return useContext(BottomNavHostContext).hosted;
}

/**
 * Keep a screen's "you tapped the tab you are already on" behaviour — scroll
 * to top, or pull-to-refresh — working after the dock moved out of the screen.
 *
 * Registers while the screen is focused (pass `useScreenFocused()`) and clears
 * on blur and unmount, so a screen that has been torn down, or sits behind
 * another tab, can never be scrolled by the dock. Tabs keep a visited scene
 * mounted: registering on mount alone let the last tab OPENED keep the dock, so
 * a re-tap of Home reached Wallet. (Focus comes from the caller so this module
 * stays free of expo-router for the node suite.)
 */
export function useHostedActiveTabPress(
  handler: ActiveTabPressHandler | undefined,
  focused = true,
): void {
  const { hosted, ownsActiveTabPress, registerActiveTabPress } = useContext(BottomNavHostContext);
  useEffect(() => {
    if (!hosted || !handler || !focused) return;
    registerActiveTabPress(handler);
    return () => {
      // The next tab's focus may land first; clear the slot only while it is still ours.
      if (ownsActiveTabPress(handler)) registerActiveTabPress(null);
    };
  }, [focused, handler, hosted, ownsActiveTabPress, registerActiveTabPress]);
}

/** The hosted dock's `onActiveTabPress`. Stable, so it never re-renders it. */
export function useHostedActiveTabPressDispatch(): ActiveTabPressHandler {
  const { dispatchActiveTabPress } = useContext(BottomNavHostContext);
  return useCallback(
    (routeId: BottomNavRouteId) => dispatchActiveTabPress(routeId),
    [dispatchActiveTabPress],
  );
}

/**
 * Let a screen-level overlay that owns the bottom of the window hide the
 * hosted dock while it is up.
 *
 * Stacking, not preference. The cookie-consent banner is
 * `position: "absolute"; bottom: 0; zIndex: 50` INSIDE the scene. While the
 * dock was a sibling of it in the same screen, that zIndex put the banner on
 * top. Hoisted, the dock is a later sibling of <Tabs> in a different stacking
 * context, so it paints over the banner's buttons no matter what zIndex the
 * banner asks for. Suppressing reproduces exactly what members saw before.
 *
 * Counted, because two overlays can be up at once and the first to close must
 * not bring the dock back under the second.
 */
export function useSuppressHostedBottomNav(active: boolean): void {
  const { hosted, addSuppressor } = useContext(BottomNavHostContext);
  useEffect(() => {
    if (!hosted || !active) return;
    addSuppressor(1);
    return () => addSuppressor(-1);
  }, [active, addSuppressor, hosted]);
}

/** `true` while an overlay has asked the hosted dock to stand down. */
export function useHostedBottomNavSuppressed(): boolean {
  return useContext(BottomNavHostContext).suppressed;
}
