import { useEffect, useMemo } from "react";

import {
  resolveMobileSessionAccountScope,
  resolveMobileSessionIdentity,
} from "@mobile/auth/session";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { isGoGoTrackAutomaticDetectionEnabled } from "@mobile/config/featureFlags";

import { gototrackDetector } from "./detectorInstance";
import { knownMerchantPackageAllowlist } from "./merchantPackageAllowlist";
import { syncBackgroundPromptMonitorConfig } from "./syncBackgroundPromptMonitorConfig";
import { useGoGoTrackMerchants } from "./useGoGoTrackMerchants";
import { useGoGoTrackSettings } from "./useGoGoTrackSettings";

/**
 * F5 — root-level background-prompt re-sync bridge (precedent:
 * `AnalyticsIdentityBridge`). The pre-F5 sync path only fires when a GoGoTrack
 * screen is mounted (via `useGoGoTrackBackgroundPrompts`). That leaves a real
 * gap: the customer opts in, logs out, logs back in, and never opens the
 * GoGoTrack tab — the native monitor's stored JWT is now the pre-logout token,
 * and every /gototrack/detect call authenticates as the wrong session.
 *
 * Mounts once inside `AppProviders` (alongside `AnalyticsIdentityBridge`), so it
 * runs even without a GoGoTrack screen on the stack. Whenever the JWT rotates
 * or the opt-in flips true, it pushes the fresh config into
 * `SharedPreferences`.
 *
 * Gated on the GoGoTrack rollout flag AND the customer's server-side opt-in —
 * the sync is a no-op for users who never turned it on. The
 * *opt-in-off* teardown lives in `clearMobileAppSession` (F5b) and
 * `useGoGoTrackSettings.setFields` (the toggle path), so this bridge does not
 * need to push `enabled: false` — it is the *re-sync when on* half of the
 * story, not the *tear-down when off* half.
 */
export function GoGoTrackBackgroundPromptBridge(): null {
  // The capability resolver reads process.env at call-time, but its value is fixed
  // for the process lifetime (build-time inlined). Called every render so the
  // dependency list stays stable across test flips of the mocked flag.
  const automaticDetectionEnabled = isGoGoTrackAutomaticDetectionEnabled();
  const session = useMobileSessionSnapshot();
  const { isSettingsReady, settings } = useGoGoTrackSettings();
  // Watch the JWT itself, not the whole session object — an unrelated session
  // property edit (e.g. wallet or avatar merge) must not trigger a re-sync.
  const accessToken =
    typeof session?.access_token === "string" ? session.access_token : null;
  const accountId = typeof session?._id === "string" ? session._id : null;
  const requestIdentity = useMemo(
    () => resolveMobileSessionIdentity(session),
    [accessToken, accountId],
  );
  const accountScope = useMemo(
    () => resolveMobileSessionAccountScope(requestIdentity),
    [requestIdentity],
  );

  const promptsOptedIn =
    automaticDetectionEnabled && isSettingsReady && settings.backgroundPromptsEnabled;
  // #2556 — load the enabled-merchant catalogue here too (same react-query
  // cache as the GoGoTrack screens) so every signed-in launch refreshes the
  // native allowlist: after a sign-in it was left empty, and a merchant disabled
  // server-side stayed on it until a GoGoTrack screen opened.
  const { loading: merchantsLoading, merchants } = useGoGoTrackMerchants(
    undefined,
    undefined,
    promptsOptedIn,
  );
  const merchantPackages = useMemo(
    () =>
      promptsOptedIn && !merchantsLoading
        ? knownMerchantPackageAllowlist(merchants)
        : undefined,
    [merchants, merchantsLoading, promptsOptedIn],
  );
  const merchantPackagesKey = merchantPackages?.slice().sort().join("\0") ?? null;

  useEffect(() => {
    if (!automaticDetectionEnabled) return;
    // Logout clears the JWT first; without this guard we race
    // `clearMobileAppSession`'s enabled=false sync and re-enable the native
    // monitor without an authenticated GoGoCash session.
    if (!requestIdentity || !accountScope) return;

    // Account replacement first installs a fail-closed config for B while B's
    // settings query is loading. If B opted in, the ready settings render then
    // enables it. This also supersedes any in-flight enabled=true write from A.
    const shouldEnable = isSettingsReady && settings.backgroundPromptsEnabled;

    // Undefined keeps the list native already stored; never send [] for a
    // catalogue that is loading or failed (#2556).
    void syncBackgroundPromptMonitorConfig(
      gototrackDetector,
      shouldEnable,
      merchantPackages,
      requestIdentity,
    ).catch(() => {
      // Best-effort: `useGoGoTrackBackgroundPrompts` still re-syncs the next
      // time the customer opens a GoGoTrack surface, so a transient failure
      // here does not leave the monitor permanently stale.
    });
  }, [
    accountScope,
    automaticDetectionEnabled,
    isSettingsReady,
    // Keyed on the sorted package set so a new merchants array with the same
    // packages does not re-write native SharedPreferences.
    merchantPackagesKey,
    requestIdentity,
    settings.backgroundPromptsEnabled,
  ]);

  return null;
}
