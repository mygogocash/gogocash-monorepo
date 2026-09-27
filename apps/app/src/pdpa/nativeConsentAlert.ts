// Native first-run PDPA consent as the OS alert — the pure half.
//
// OWNER DECISION 2026-09-27. On iOS and Android the analytics consent is the
// OS-native alert (React Native core `Alert.alert`) with "Allow analytics",
// "Essential only" and "Privacy Notice", shown after the first Home load. Web
// keeps its in-app banner unchanged. ATT stays where it is: in front of the
// rewarded-ad Watch only, never here.
//
// This module holds everything that can be decided without React or a device:
// the copy each platform shows, the button order each OS needs, when the alert
// may present, and a session-wide phase so two Home mounts can never stack two
// alerts. It imports no React and no `react-native`, so the node lane tests it.

import { iosConsentBanner, nativeConsentBanner } from "./consentBannerCopy";

/**
 * One body for both platforms, saying only what is true on both.
 *
 * - No "does not track" and no "never share with advertisers": the iOS build
 *   ships AdMob + ATT, and the Android build sends the advertising ID to Google
 *   AdMob (apps/app/store/play/DATA_SAFETY.md declares "Device or other IDs —
 *   Shared = Yes"). A consent notice that contradicts the store declarations is
 *   an inaccurate PDPA notice and a Play User Data policy risk.
 * - No ATT, AdMob or advertising identifier preview: that system prompt only
 *   runs if the member taps Watch on a rewarded ad (App Review 5.1.2(i),
 *   2026-08-13).
 * - No pointer to Consent Preferences: first-run consent is per install, so
 *   most readers are signed out, and the only in-app route to /privacy-center
 *   is the signed-in profile menu. Promising it would be untrue for them.
 * - It does not restate the title ("We use in-app analytics to improve
 *   GoGoCash."), which sits directly above it in a small dialog.
 *
 * The banner sentence ended "…read our " and leaned on an inline link; an OS
 * alert has no inline link (the Privacy Notice is its own button), so this is
 * whole sentences.
 */
export const NATIVE_CONSENT_ALERT_MESSAGE =
  "Analytics stays off unless you allow it. We never sell your data to data brokers.";

/** Existing catalogue strings (EN/TH/VI already reviewed) — reused, not reworded. */
const SAVE_FAILED_MESSAGE =
  "We could not save your choice. Check your connection and try again.";
const RETRY_LABEL = "Try again";
const NOT_NOW_LABEL = "Not now";

export type NativeConsentAlertCopy = {
  title: string;
  message: string;
  allow: string;
  essentialOnly: string;
  privacyNotice: string;
  saveFailed: string;
  retry: string;
  /** Save-failure way out: keeps the choice pending (analytics off) for this session. */
  notNow: string;
};

/** English source strings; the hook translates each through `tc()`. */
export function resolveNativeConsentAlertCopy(os: string): NativeConsentAlertCopy {
  const banner = os === "ios" ? iosConsentBanner : nativeConsentBanner;
  return {
    title: banner.title,
    message: NATIVE_CONSENT_ALERT_MESSAGE,
    allow: banner.allow,
    essentialOnly: banner.rejectNonEssential,
    privacyNotice: banner.privacyNoticeLabel,
    saveFailed: SAVE_FAILED_MESSAGE,
    retry: RETRY_LABEL,
    notNow: NOT_NOW_LABEL,
  };
}

export type NativeConsentAlertChoice = "allow" | "essential" | "privacyNotice";

export type NativeConsentAlertButton = {
  choice: NativeConsentAlertChoice;
  text: string;
  style: "default";
};

/**
 * Button order per OS.
 *
 * Android: RN pops buttons from the END — last is positive, then negative,
 * then neutral — and AlertDialog draws neutral on the left, apart from the two
 * decisions. So the array is [Privacy Notice, Essential only, Allow analytics].
 *
 * iOS stacks three buttons top to bottom in array order.
 *
 * Every button is "default": no "cancel" (that would make one choice the
 * escape hatch) and no `isPreferred` (that would bold one choice). The two
 * consent answers stay visually symmetric, which is what regulators look at.
 */
export function orderNativeConsentAlertButtons(
  os: string,
  labels: { allow: string; essentialOnly: string; privacyNotice: string },
): NativeConsentAlertButton[] {
  const allow: NativeConsentAlertButton = {
    choice: "allow",
    text: labels.allow,
    style: "default",
  };
  const essential: NativeConsentAlertButton = {
    choice: "essential",
    text: labels.essentialOnly,
    style: "default",
  };
  const privacyNotice: NativeConsentAlertButton = {
    choice: "privacyNotice",
    text: labels.privacyNotice,
    style: "default",
  };
  return os === "android"
    ? [privacyNotice, essential, allow]
    : [allow, essential, privacyNotice];
}

/**
 * - `idle`: may present when the other conditions hold.
 * - `open`: an alert (the prompt or its save-failure follow-up) is on screen.
 * - `saving`: an answer is being recorded; nothing may present.
 * - `save-failed`: the answer could not be saved. The failure alert (Try
 *   again / Not now) is due, under the same rules as the prompt: the alert
 *   closed on the tap and Home stayed usable while the POST was in flight, so
 *   the member may be on another screen, or another overlay may be up, by the
 *   time the failure is known.
 * - `awaiting-return`: the member opened the Privacy Notice (or Android
 *   dismissed the dialog); present again the next time Home is focused.
 * - `deferred`: the answer could not be saved and the member chose "Not now".
 *   Nothing was decided, so analytics stays off (fail closed); the prompt stays
 *   away for the rest of this JS session so Home is usable offline or while
 *   /pdpa/consent is failing, and asks again next session.
 * - `resolved`: a decision was recorded this session.
 */
export type NativeConsentAlertPhase =
  | "idle"
  | "open"
  | "saving"
  | "save-failed"
  | "awaiting-return"
  | "deferred"
  | "resolved";

export type NativeConsentAlertPresentInput = {
  os: string;
  /**
   * Consent storage hydrated (policy-stale records already cleared) AND the
   * dismissed flag re-read for the current Home focus, so a choice made on the
   * Privacy Center while away is seen before anything presents.
   */
  hydrated: boolean;
  /** A decision is already on record for this install. */
  dismissed: boolean;
  /** Home's first load has settled (brand catalog no longer "loading"). */
  homeSettled: boolean;
  /** Home is the focused screen. */
  focused: boolean;
  phase: NativeConsentAlertPhase;
  /** The app-open popup or the Terms re-acceptance notice is on screen. */
  blocked: boolean;
};

/**
 * True when an alert is due and may present now: the prompt (`idle`) or its
 * save-failure follow-up (`save-failed`). Both wait for the same thing — a
 * focused, settled, unblocked Home with no decision on record.
 */
export function shouldPresentNativeConsentAlert(
  input: NativeConsentAlertPresentInput,
): boolean {
  const isNative = input.os === "ios" || input.os === "android";
  return (
    isNative &&
    input.hydrated &&
    !input.dismissed &&
    input.homeSettled &&
    input.focused &&
    (input.phase === "idle" || input.phase === "save-failed") &&
    !input.blocked
  );
}

// Session-wide (JS process) state. Module-level on purpose: Home can remount —
// a desktop <-> mobile branch swap, a tab re-navigation — and a per-component
// flag would let the second mount present a second alert over the first.
let phase: NativeConsentAlertPhase = "idle";
const phaseListeners = new Set<() => void>();

export function getNativeConsentAlertPhase(): NativeConsentAlertPhase {
  return phase;
}

export function setNativeConsentAlertPhase(next: NativeConsentAlertPhase): void {
  if (phase === next) return;
  phase = next;
  for (const listener of phaseListeners) listener();
}

/** Atomically moves `idle` -> `open`. False when anything else holds the alert. */
export function claimNativeConsentAlert(): boolean {
  if (phase !== "idle") return false;
  setNativeConsentAlertPhase("open");
  return true;
}

/** Atomically moves `save-failed` -> `open`, for the save-failure alert. */
export function claimNativeConsentSaveFailedAlert(): boolean {
  if (phase !== "save-failed") return false;
  setNativeConsentAlertPhase("open");
  return true;
}

export function subscribeNativeConsentAlertPhase(listener: () => void): () => void {
  phaseListeners.add(listener);
  return () => {
    phaseListeners.delete(listener);
  };
}

let shownReported = false;

/**
 * The referral funnel's "reached the consent prompt" step is reported once per
 * session, like the banner reported it once per mount — a member who reads the
 * Privacy Notice and comes back has not reached the prompt twice.
 */
export function consumeNativeConsentShownReport(): boolean {
  if (shownReported) return false;
  shownReported = true;
  return true;
}

export function resetNativeConsentAlertForTests(): void {
  phase = "idle";
  shownReported = false;
  for (const listener of phaseListeners) listener();
}
