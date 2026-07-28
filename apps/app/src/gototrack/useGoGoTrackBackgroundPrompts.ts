import { useEffect, useMemo } from "react";
import { AppState, Platform } from "react-native";

import { subscribeMobileSessionChange } from "@mobile/auth/session";

import type { GoGoTrackDetector } from "./detector";
import { bindDefaultLiveActivityLoader } from "./promptLiveActivityBridge";
import { ensureGoGoTrackPromptCoordinator } from "./promptBridge";
import { syncBackgroundPromptMonitorConfig } from "./syncBackgroundPromptMonitorConfig";
import { useGoGoTrackApi } from "./useGoGoTrackApi";
import { useGoGoTrackMerchants } from "./useGoGoTrackMerchants";
import { useGoGoTrackSettings } from "./useGoGoTrackSettings";

/**
 * Keeps the native background monitor config in sync with the opt-in toggle,
 * auth token, API base URL, and enabled-merchant package allowlist. Re-syncs
 * when the session loads or the app returns to foreground so Shopee
 * notifications are not stuck without JWT — and so #973's upload filter stays
 * current when the catalogue refreshes.
 */
export function useGoGoTrackBackgroundPrompts(
  detector: GoGoTrackDetector,
): void {
  const api = useGoGoTrackApi();
  const { isSettingsReady, settings } = useGoGoTrackSettings();
  const { merchants } = useGoGoTrackMerchants(undefined, undefined, isSettingsReady);
  const merchantPackages = useMemo(
    () => merchants.flatMap((merchant) => merchant.androidPackages),
    [merchants],
  );
  // Stable key so an identical set does not thrash the native SharedPreferences
  // write on every merchants-array identity change.
  const merchantPackagesKey = merchantPackages.slice().sort().join("\0");

  useEffect(() => {
    if (Platform.OS === "ios") {
      bindDefaultLiveActivityLoader();
    }
    if (!api?.activate) {
      return;
    }
    ensureGoGoTrackPromptCoordinator({ activate: api.activate });
  }, [api]);

  useEffect(() => {
    if (!isSettingsReady) {
      return;
    }

    let active = true;

    const sync = () => {
      if (!active) {
        return;
      }
      void syncBackgroundPromptMonitorConfig(
        detector,
        settings.backgroundPromptsEnabled,
        merchantPackages,
      );
    };

    sync();
    const unsubscribeSession = subscribeMobileSessionChange(sync);
    const appStateSubscription = AppState.addEventListener("change", (next) => {
      if (next === "active") {
        sync();
      }
    });

    return () => {
      active = false;
      unsubscribeSession();
      appStateSubscription.remove();
    };
  }, [
    detector,
    isSettingsReady,
    settings.backgroundPromptsEnabled,
    merchantPackages,
    merchantPackagesKey,
  ]);
}
