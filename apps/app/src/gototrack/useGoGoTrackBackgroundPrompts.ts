import { useEffect, useMemo } from "react";
import { AppState, Platform } from "react-native";

import {
  resolveMobileSessionAccountScope,
  resolveMobileSessionIdentity,
  subscribeMobileSessionChange,
} from "@mobile/auth/session";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";

import type { GoGoTrackDetector } from "./detector";
import { knownMerchantPackageAllowlist } from "./merchantPackageAllowlist";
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
  const session = useMobileSessionSnapshot();
  const requestIdentity = useMemo(
    () => resolveMobileSessionIdentity(session),
    [session?._id, session?.access_token],
  );
  const accountScope = useMemo(
    () => resolveMobileSessionAccountScope(requestIdentity),
    [requestIdentity],
  );
  const api = useGoGoTrackApi();
  const { isSettingsReady, settings } = useGoGoTrackSettings();
  const { loading: merchantsLoading, merchants } = useGoGoTrackMerchants(
    undefined,
    undefined,
    isSettingsReady,
  );
  // #2556 — undefined (keep the stored list) while loading or when the fetch
  // came back empty; `[]` here used to wipe the native allowlist.
  const merchantPackages = useMemo(
    () => (merchantsLoading ? undefined : knownMerchantPackageAllowlist(merchants)),
    [merchants, merchantsLoading],
  );
  // Stable key so an identical set does not thrash the native SharedPreferences
  // write on every merchants-array identity change.
  const merchantPackagesKey = merchantPackages?.slice().sort().join("\0") ?? null;
  useEffect(() => {
    if (Platform.OS === "ios") {
      bindDefaultLiveActivityLoader();
    }
    if (!api?.activate || !accountScope) {
      return;
    }
    ensureGoGoTrackPromptCoordinator({ activate: api.activate }, accountScope);
  }, [accountScope, api]);

  useEffect(() => {
    if (!isSettingsReady || !requestIdentity || !accountScope) {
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
        requestIdentity,
      ).catch(() => {
        // A stale foreground/session callback is expected to fail closed when
        // the account changes before the native SharedPreferences write.
      });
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
    accountScope,
    detector,
    isSettingsReady,
    merchantPackages,
    merchantPackagesKey,
    requestIdentity,
    settings.backgroundPromptsEnabled,
  ]);
}
