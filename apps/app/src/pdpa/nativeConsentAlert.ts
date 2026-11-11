import { Alert, AppState, Platform } from "react-native";

import {
  TRACKING_PROMPT_SETTLE_MS,
  trackingPromptOnLaunchSettled,
} from "@mobile/ads/trackingPromptOnLaunch";
import { reportReferralStep } from "@mobile/auth/referralStep";
import { getMobileEnv } from "@mobile/config/env";
import { isRewardedAdsEnabled } from "@mobile/config/featureFlags";
import { captureHandledException } from "@mobile/observability/client";
import { resolveConsentBannerCopy } from "@mobile/pdpa/consentBannerCopy";
import { readCookieConsentDismissed } from "@mobile/pdpa/cookieConsentStorage";

import { recordConsentChoice } from "./consentChoice";

/**
 * Asks phone users (iOS and Android) for the in-app analytics consent with the
 * system alert, where the web shows its banner (#5116 follow-up).
 *
 * It asks the same question with the same two answers, worded for the phone:
 * "Essential only" and "Allow analytics". It reads the banner's dismissal key, so
 * anyone who already answered is never asked again. A choice is saved through
 * consentChoice.ts, which marks it dismissed only after the server confirms it.
 *
 * WHY IT WAITS. On iOS the ATT launch prompt (ads/trackingPromptOnLaunch.ts) must
 * stop first, so the two system prompts never overlap. The alert then waits one
 * more settle window. It only asks while the app is "active", the same foreground
 * rule the ATT prompt follows.
 */

export type NativeConsentStep = "consent_shown" | "consent_accepted" | "consent_declined";

export type ConsentAlertButton = {
  text: string;
  style?: "default" | "cancel" | "destructive";
  onPress?: () => void;
};

export type NativeConsentAlertDeps = {
  platformOS: string;
  /** True once a choice is saved on this install. Never ask again when true. */
  readDismissed: () => Promise<boolean>;
  /** Resolves when the ATT launch flow has stopped, or at once when it will not run. */
  trackingSettled: () => Promise<void>;
  currentAppState: () => string;
  /** Subscribe to AppState changes; returns the unsubscribe function. */
  onAppStateChange: (listener: (state: string) => void) => () => void;
  wait: (ms: number) => Promise<void>;
  presentAlert: (
    title: string,
    message: string | undefined,
    buttons: ConsentAlertButton[],
    options?: { cancelable?: boolean },
  ) => void;
  /** tc(): the active locale's translation of an English line. */
  translate: (english: string) => string;
  recordAccept: (platformOS: string) => Promise<boolean>;
  recordDecline: (platformOS: string) => Promise<boolean>;
  reportStep: (step: NativeConsentStep) => void;
  reportError: (error: unknown) => void;
};

/**
 * The failure sentence the web banner shows for a refused save. Kept verbatim so
 * the two surfaces tell the person the same thing.
 */
const SAVE_FAILED_COPY =
  "We could not save your choice. Check your connection and try again.";

/**
 * Once per app run. Set the moment the alert is shown, so a provider remount or a
 * second mount in the same run never shows it again. A refused save shows the
 * alert again through the same choice; that is not a second ask.
 */
let shownThisRun = false;

/** Test seam: forget that the alert was shown in this run. Production never calls it. */
export function _resetNativeConsentAlertForTesting(): void {
  shownThisRun = false;
}

/** The phone apps ask here. The web banner covers the browser. */
export function shouldAskNativeConsent(platformOS: string): boolean {
  return platformOS === "ios" || platformOS === "android";
}

/** Starts the ask. Returns a stop function (idempotent). */
export function startNativeConsentAlert(deps: NativeConsentAlertDeps): () => void {
  if (!shouldAskNativeConsent(deps.platformOS)) {
    return () => undefined;
  }

  let stopped = false;
  let inFlight = false;
  let unsubscribe: (() => void) | undefined;

  const stop = () => {
    stopped = true;
    unsubscribe?.();
    unsubscribe = undefined;
  };

  // True only while this flow may still show the alert. If the alert was already
  // shown in this run, this flow is finished and stops listening.
  const mayAsk = (): boolean => {
    if (stopped) return false;
    if (shownThisRun) {
      stop();
      return false;
    }
    return deps.currentAppState() === "active";
  };

  const attempt = async () => {
    inFlight = true;
    try {
      await deps.trackingSettled();
      await deps.wait(TRACKING_PROMPT_SETTLE_MS);
      if (!mayAsk()) return;
      if (await deps.readDismissed()) {
        stop();
        return;
      }
      // Checked again after the await: another attempt may have shown it meanwhile.
      if (!mayAsk()) return;

      shownThisRun = true;
      stop();
      deps.reportStep("consent_shown");
      presentConsentAlert(deps);
    } catch (error) {
      stop();
      deps.reportError(error);
    } finally {
      inFlight = false;
    }
  };

  unsubscribe = deps.onAppStateChange((state) => {
    if (state === "active" && !inFlight) void attempt();
  });
  if (deps.currentAppState() === "active") void attempt();
  return stop;
}

/** The consent alert itself, with the banner's copy and the banner's two answers. */
function presentConsentAlert(deps: NativeConsentAlertDeps): void {
  const copy = resolveConsentBannerCopy(deps.platformOS);
  // An alert has no inline link, so the policy name is plain text. Each part is
  // translated on its own: tc() looks up the whole English string, so a joined
  // sentence would find no catalog entry and stay in English.
  const message =
    deps.translate(copy.bodyPart1) +
    deps.translate(copy.privacyNoticeLabel) +
    deps.translate(copy.bodyPart2);

  deps.presentAlert(
    deps.translate(copy.title),
    message,
    [
      {
        text: deps.translate(copy.rejectNonEssential),
        style: "default",
        onPress: () => choose(deps, "decline"),
      },
      {
        text: deps.translate(copy.allow),
        style: "default",
        onPress: () => choose(deps, "accept"),
      },
    ],
    cancelOptions(deps.platformOS),
  );
}

/** Saves one tap. A refused or failed save shows the save-failed alert instead. */
function choose(deps: NativeConsentAlertDeps, choice: "accept" | "decline"): void {
  deps.reportStep(choice === "accept" ? "consent_accepted" : "consent_declined");
  void (async () => {
    let saved = false;
    try {
      saved =
        choice === "accept"
          ? await deps.recordAccept(deps.platformOS)
          : await deps.recordDecline(deps.platformOS);
    } catch {
      saved = false;
    }
    if (!saved) presentSaveFailure(deps);
  })();
}

/**
 * The save failed: say so. "Try again" shows the question again. "Not now" closes
 * the alert and records nothing (founder decision, 9 Nov 2026): the install stays
 * undetermined and analytics stays off, no step is reported, this run does not ask
 * again (shownThisRun is already set), and the next launch asks again.
 */
function presentSaveFailure(deps: NativeConsentAlertDeps): void {
  deps.presentAlert(
    deps.translate(SAVE_FAILED_COPY),
    undefined,
    [
      {
        text: deps.translate("Try again"),
        style: "default",
        onPress: () => presentConsentAlert(deps),
      },
      // No onPress: pressing it only closes the alert.
      { text: deps.translate("Not now"), style: "default" },
    ],
    cancelOptions(deps.platformOS),
  );
}

/**
 * Android only: a tap outside the box or the Back key must not dismiss the alert
 * without a choice. iOS alerts have no such dismissal, so no option is set there.
 */
function cancelOptions(platformOS: string): { cancelable: false } | undefined {
  return platformOS === "android" ? { cancelable: false } : undefined;
}

/** The real dependencies. `translate` is the active locale's tc(). */
export function defaultNativeConsentAlertDeps(
  translate: (english: string) => string,
): NativeConsentAlertDeps {
  return {
    platformOS: Platform.OS,
    readDismissed: readCookieConsentDismissed,
    trackingSettled: () =>
      trackingPromptOnLaunchSettled(Platform.OS, isRewardedAdsEnabled()),
    currentAppState: () => AppState.currentState,
    onAppStateChange: (listener) => {
      const subscription = AppState.addEventListener("change", listener);
      return () => subscription.remove();
    },
    wait: (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
    presentAlert: (title, message, buttons, options) =>
      Alert.alert(title, message, buttons, options),
    translate,
    recordAccept: (platformOS) => recordConsentChoice(platformOS, "accept"),
    recordDecline: (platformOS) => recordConsentChoice(platformOS, "decline"),
    reportStep: (step) =>
      reportReferralStep({ apiUrl: getMobileEnv().apiUrl, step }),
    reportError: (error) =>
      captureHandledException(error, { area: "native_consent_alert" }),
  };
}
