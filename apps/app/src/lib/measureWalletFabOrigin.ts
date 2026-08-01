import type { View } from "react-native";

import type { RevealOrigin } from "@mobile/hooks/useWalletReveal";

/**
 * How long to wait for `measureInWindow` before treating it as never going
 * to call back. React Native's implementation silently drops the callback
 * when the underlying shadow node is already gone (`if (node != null) ...`
 * guards the whole call) — no error, no rejection, nothing. A Wallet tap
 * must never depend on that callback firing to navigate.
 */
export const WALLET_FAB_MEASURE_FALLBACK_MS = 50;

export type MeasurableFabNode = Pick<View, "measureInWindow"> | null;

/**
 * Resolves the Wallet FAB's on-screen centre for the reveal circle.
 *
 * Calls `onSettled` exactly once:
 * - synchronously with `null` when `node` is missing (no ref to measure);
 * - from `measureInWindow`'s callback, with the measured centre or `null`
 *   for a zero-sized measurement;
 * - from a fallback timer, with `null`, if `measureInWindow` never calls
 *   back at all.
 *
 * Returns a cancel function. The caller MUST invoke it on unmount: without
 * it, a `measureInWindow` callback that resolves after teardown would still
 * call `onSettled`, starting a reveal (and its navigate timer) that nothing
 * is left to own or cancel.
 */
export function measureWalletFabOrigin(
  node: MeasurableFabNode,
  onSettled: (origin: RevealOrigin | null) => void,
): () => void {
  if (!node) {
    onSettled(null);
    return () => {};
  }

  let settled = false;

  function settle(origin: RevealOrigin | null) {
    if (settled) {
      return;
    }
    settled = true;
    clearTimeout(fallback);
    onSettled(origin);
  }

  const fallback = setTimeout(() => settle(null), WALLET_FAB_MEASURE_FALLBACK_MS);

  node.measureInWindow((x, y, width, height) => {
    settle(width > 0 && height > 0 ? { x: x + width / 2, y: y + height / 2 } : null);
  });

  return () => {
    settled = true;
    clearTimeout(fallback);
  };
}
