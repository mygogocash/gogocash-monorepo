import { AppState, Platform } from "react-native";

import { isRewardedAdsEnabled } from "@mobile/config/featureFlags";
import { captureHandledException } from "@mobile/observability/client";

/**
 * Asks iOS for App Tracking Transparency once, on first launch.
 *
 * WHY THE APP ASKS AT LAUNCH. App Review rejected 1.0.12 (49) because the
 * prompt could not be found (1 Nov 2026, #5116), so the founder chose to ask
 * once at launch, after the first screen is up. The ads SDK still starts only
 * when a member taps Watch, so nothing is tracked before the member has
 * answered. The Watch-time ask stays as the fallback.
 *
 * WHY IT WAITS FOR "active". iOS shows the prompt only while the app is in the
 * foreground and active. Each "active" event therefore starts an attempt. While
 * the status stays undetermined (iOS did not show the prompt, for example
 * because another system alert was up) and the app stays active, the module
 * waits the settle time and asks again. It also keeps listening for later
 * "active" events. Asks are capped at TRACKING_PROMPT_MAX_ATTEMPTS.
 */

export type TrackingPromptStatus = "granted" | "denied" | "undetermined";

export type TrackingPromptOnLaunchDeps = {
  platformOS: string;
  adsEnabled: boolean;
  getStatus: () => Promise<TrackingPromptStatus>;
  requestPrompt: () => Promise<TrackingPromptStatus>;
  currentAppState: () => string;
  /** Subscribe to AppState changes; returns the unsubscribe function. */
  onAppStateChange: (listener: (state: string) => void) => () => void;
  wait: (ms: number) => Promise<void>;
};

/** Let the first screen settle before iOS is asked to show the prompt. */
export const TRACKING_PROMPT_SETTLE_MS = 1000;
/** Upper bound on asks whose prompt iOS did not show (status stayed undetermined). */
export const TRACKING_PROMPT_MAX_ATTEMPTS = 3;

export function shouldAskTrackingOnLaunch(
  platformOS: string,
  adsEnabled: boolean,
): boolean {
  return platformOS === "ios" && adsEnabled;
}

/** Starts the first-launch ask. Returns a stop function (idempotent). */
export function startTrackingPromptOnLaunch(
  deps: TrackingPromptOnLaunchDeps,
): () => void {
  if (!shouldAskTrackingOnLaunch(deps.platformOS, deps.adsEnabled)) {
    return () => undefined;
  }

  let stopped = false;
  let inFlight = false;
  let asks = 0;
  let unsubscribe: (() => void) | undefined;

  const stop = () => {
    stopped = true;
    unsubscribe?.();
    unsubscribe = undefined;
  };

  const attempt = async () => {
    inFlight = true;
    let retry = false;
    try {
      await deps.wait(TRACKING_PROMPT_SETTLE_MS);
      if (stopped || deps.currentAppState() !== "active") return;

      const current = await deps.getStatus();
      if (current !== "undetermined") {
        stop();
        return;
      }

      if (stopped) return;
      asks += 1;
      const result = await deps.requestPrompt();
      if (result !== "undetermined" || asks >= TRACKING_PROMPT_MAX_ATTEMPTS) {
        stop();
        return;
      }
      retry = true;
    } catch (error) {
      // Stop first, so a report that throws cannot keep the listener alive. An
      // old binary or Expo Go has no native module; the Watch-time ask is the
      // fallback.
      stop();
      captureHandledException(error, { area: "tracking_prompt_on_launch" });
    } finally {
      inFlight = false;
    }

    // Retry only after `inFlight` is cleared, so an "active" event dropped
    // while the ask was pending cannot strand it. The cap above bounds the
    // total asks.
    if (retry && !stopped && deps.currentAppState() === "active") {
      void attempt();
    }
  };

  unsubscribe = deps.onAppStateChange((state) => {
    if (state === "active" && !inFlight && !stopped) void attempt();
  });
  if (deps.currentAppState() === "active") void attempt();
  return stop;
}

/** Maps expo-tracking-transparency's PermissionStatus string to TrackingPromptStatus. */
export function toTrackingPromptStatus(status: string): TrackingPromptStatus {
  if (status === "granted") return "granted";
  if (status === "denied") return "denied";
  return "undetermined";
}

/**
 * Reads the tracking status without asking. The native module is imported
 * here, never at the top of this file, as requestOsGrant.ts does; it throws on
 * a binary or Expo Go without the module.
 */
export async function readTrackingStatus(): Promise<TrackingPromptStatus> {
  const Tracking = await import("expo-tracking-transparency");
  return toTrackingPromptStatus(
    (await Tracking.getTrackingPermissionsAsync()).status,
  );
}

/** Asks iOS to show the tracking prompt and returns the status after it. */
export async function requestTrackingPrompt(): Promise<TrackingPromptStatus> {
  const Tracking = await import("expo-tracking-transparency");
  return toTrackingPromptStatus(
    (await Tracking.requestTrackingPermissionsAsync()).status,
  );
}

/** The real dependencies. */
export function defaultTrackingPromptDeps(): TrackingPromptOnLaunchDeps {
  return {
    platformOS: Platform.OS,
    adsEnabled: isRewardedAdsEnabled(),
    getStatus: readTrackingStatus,
    requestPrompt: requestTrackingPrompt,
    currentAppState: () => AppState.currentState,
    onAppStateChange: (listener) => {
      const subscription = AppState.addEventListener("change", listener);
      return () => subscription.remove();
    },
    wait: (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
  };
}
