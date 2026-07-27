import { useEffect } from "react";

import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { isGoGoTrackEnabled } from "@mobile/config/featureFlags";

import { gototrackDetector } from "./detectorInstance";
import { syncBackgroundPromptMonitorConfig } from "./syncBackgroundPromptMonitorConfig";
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
  // isGoGoTrackEnabled reads process.env at call-time, but its value is fixed
  // for the process lifetime (build-time inlined). Called every render so the
  // dependency list stays stable across test flips of the mocked flag.
  const enabled = isGoGoTrackEnabled();
  const session = useMobileSessionSnapshot();
  const { isSettingsReady, settings } = useGoGoTrackSettings();
  // Watch the JWT itself, not the whole session object — an unrelated session
  // property edit (e.g. wallet or avatar merge) must not trigger a re-sync.
  const accessToken =
    typeof session?.access_token === "string" ? session.access_token : null;

  useEffect(() => {
    if (!enabled) return;
    if (!isSettingsReady) return;
    if (!settings.backgroundPromptsEnabled) return;

    void syncBackgroundPromptMonitorConfig(gototrackDetector, true).catch(
      () => {
        // Best-effort: `useGoGoTrackBackgroundPrompts` still re-syncs the next
        // time the customer opens a GoGoTrack surface, so a transient failure
        // here does not leave the monitor permanently stale.
      },
    );
  }, [enabled, isSettingsReady, settings.backgroundPromptsEnabled, accessToken]);

  return null;
}
