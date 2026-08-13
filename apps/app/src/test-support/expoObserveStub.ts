/**
 * Render-harness stub: expo-observe resolves to a native Expo module (requireNativeModule
 * -> ExpoGlobal), which does not exist under happy-dom — the same trap as the
 * expo-constants / expo-application stubs. EAS Observe only reports from real device
 * builds, so the render suite needs the API surface, not the behavior.
 *
 * Mirrors the shape app code consumes: `Observe.configure` (module scope in
 * app/_layout.tsx), `ObserveRoot.wrap` (the root layout default export),
 * `useObserve().markInteractive` (CustomerHomeScreen), and `ObserveInteractiveMarker`
 * (the /login, /register and /wallet entry routes).
 */
import type { ComponentType } from "react";

export function ObserveInteractiveMarker(): null {
  return null;
}

export function useObserve() {
  return { markInteractive: () => {} };
}

export const Observe = {
  configure: () => {},
  logEvent: () => {},
  markInteractive: () => {},
  reportError: () => {},
  setGlobalAttributes: () => {},
};

/** Identity wrap — the harness asserts the wrapped tree, not the metrics envelope. */
export const ObserveRoot = {
  wrap: <P extends Record<string, unknown>>(Component: ComponentType<P>) => Component,
};

export default Observe;
