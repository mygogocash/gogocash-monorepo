import { useEffect, useState } from "react";

import { posthogAnalytics } from "@mobile/analytics/createPostHogClient";
import type { FeatureFlagLookupOptions } from "@mobile/analytics/posthogContract";

/**
 * PH-4.2 — typed, safe-default feature-flag reader for UI-only decisions
 * (copy variants, onboarding order, experiment arms, etc).
 *
 * Contract:
 * - Always returns `safeDefault` when the SDK is unavailable, the flag is
 *   unset, or the returned value's type does not match `safeDefault`'s type
 *   (fail-closed on shape mismatch rather than trusting a stale/misconfigured
 *   flag value).
 * - Never throws — analytics must never take the app down (see
 *   createPostHogClient's incident note).
 * - NEVER import this from a money-path module (ledger, fee, withdraw,
 *   payout, reward-calculation, or any `apps/api` equivalent) — enforced by
 *   `apps/app/src/__tests__/analytics-flag-money-path-ban.test.ts`. UI flags
 *   may change copy or ordering; they must never change what a customer is
 *   paid, charged, or owed.
 */
function readUiFlag<T extends string | boolean>(
  key: string,
  safeDefault: T,
  allowedValues: readonly T[],
  options?: FeatureFlagLookupOptions,
): T | undefined {
  try {
    const value = posthogAnalytics.getFeatureFlag?.(key, options);
    if (value === undefined || value === null) return undefined;
    if (typeof value !== typeof safeDefault) return undefined;
    return allowedValues.includes(value as T) ? (value as T) : undefined;
  } catch (error) {
    console.warn("[analytics] getUiFlag failed", error);
    return undefined;
  }
}

export function getUiFlag<T extends string | boolean>(
  key: string,
  safeDefault: T,
  allowedValues: readonly T[],
): T {
  return readUiFlag(key, safeDefault, allowedValues) ?? safeDefault;
}

/**
 * Reactive UI-only experiment reader.
 *
 * The first render remains fail-closed on `safeDefault`, but the subscription
 * re-reads with the exposure-producing `getFeatureFlag()` API once PostHog
 * reports flags ready. This prevents a first-visit `undefined` from pinning a
 * user to unmeasured control copy for the whole screen lifetime.
 */
export function useUiFlag<T extends string | boolean>(
  key: string,
  safeDefault: T,
  allowedValues: readonly T[],
): T {
  const [value, setValue] = useState<T>(safeDefault);
  // Callers often express reviewed variants inline. Depend on their primitive
  // content, not the array identity, so a flag-driven rerender cannot tear down
  // and recreate the SDK subscription.
  const allowedValuesKey = JSON.stringify(allowedValues);

  useEffect(() => {
    let active = true;
    let lastExposed: T | undefined;
    const currentAllowedValues = JSON.parse(allowedValuesKey) as T[];

    const refresh = () => {
      // First peek without an exposure event. This distinguishes "not loaded"
      // from a real false/control value and avoids undefined native exposures.
      const current = readUiFlag(key, safeDefault, currentAllowedValues, {
        sendEvent: false,
      });
      if (current === undefined) {
        lastExposed = undefined;
        if (active) setValue(safeDefault);
        return;
      }
      if (Object.is(current, lastExposed)) return;

      // Re-read through the exposure-producing API only after a real variant
      // exists. The SDK then sends/deduplicates `$feature_flag_called`.
      const exposed = readUiFlag(key, safeDefault, currentAllowedValues, {
        sendEvent: true,
      });
      if (exposed === undefined) return;
      lastExposed = exposed;
      if (active) setValue(exposed);
    };

    const unsubscribe = posthogAnalytics.onFeatureFlags(refresh);
    // Web calls the listener immediately when flags are already loaded; the RN
    // core does not. This silent readiness check covers the latter without
    // double exposure because `lastExposed` guards the immediate-web path.
    refresh();

    return () => {
      active = false;
      unsubscribe();
    };
  }, [allowedValuesKey, key, safeDefault]);

  return value;
}
