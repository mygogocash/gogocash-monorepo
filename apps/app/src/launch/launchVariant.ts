import type {
  LaunchReason,
  LaunchRemoteFlag,
} from "@mobile/launch/launchContract";

/*
 * Which launch plays this cold start (splash brief §2.1).
 *
 * Pure, and decided once: the host feeds it on every render until it returns a
 * decision, then latches that decision for the rest of the cold start. `null`
 * means "not decidable yet" — the host keeps showing frame 0, which is the same
 * image as the native splash, so waiting costs nothing visible. The 700 ms cap
 * (`decisionTimedOut`) turns any remaining uncertainty into the minimal launch.
 */

export type LaunchVariantInput = {
  /** `isLaunchV2Enabled()` — the opt-in build flag. */
  buildFlagEnabled: boolean;
  /** `Platform.OS`. The overlay is off on web in v1. */
  platform: string;
  /**
   * The last-seen PostHog `launch-v2` value, read from the device (persisted
   * whenever flags load; "on" when nothing was ever persisted). `null` while
   * that read is pending.
   */
  remoteFlag: LaunchRemoteFlag | null;
  /** A deep link was captured before first render, or the launch URL is not Home. */
  deepLink: boolean;
  /** `LAUNCH_DECISION_CAP_MS` has passed since the overlay's first frame. */
  decisionTimedOut: boolean;
  /** `useAuthGuardSession().ready`, from AppProviders. */
  sessionReady: boolean;
  /** `useAuthGuardSession().isAuthed`; only meaningful once `sessionReady`. */
  isAuthed: boolean;
  /** Device onboarding-seen flag; `null` while the store read is pending. */
  onboardingSeen: boolean | null;
  /** `gogocash.launch.introStarted.v1`; `null` while the store read is pending. */
  introStarted: boolean | null;
};

export type LaunchDecision =
  { variant: "none" } | { variant: "intro" | "minimal"; reason: LaunchReason };

export function resolveLaunchVariant(
  input: LaunchVariantInput,
): LaunchDecision | null {
  // 1 — build flag off, or web.
  if (!input.buildFlagEnabled || input.platform === "web") {
    return { variant: "none" };
  }
  // 2 — remote kill switch. Nothing decides ahead of it, or an `off` could
  // flash a launch; past the cap a read that never landed is the default "on",
  // so PostHog can never hold a launch up.
  if (input.remoteFlag === null && !input.decisionTimedOut) {
    return null;
  }
  const remoteFlag: LaunchRemoteFlag = input.remoteFlag ?? "on";
  if (remoteFlag === "off") {
    return { variant: "none" };
  }
  // 3 — never stand between a user and the link they tapped (owner decision 10).
  if (input.deepLink) {
    return { variant: "minimal", reason: "deep_link" };
  }
  // 4 — the session must be known before anything else can be decided.
  if (!input.sessionReady) {
    return input.decisionTimedOut
      ? { variant: "minimal", reason: "slow_decision" }
      : null;
  }
  // 5 — members get the minimal launch; no device read is needed for that.
  if (input.isAuthed) {
    return { variant: "minimal", reason: "signed_in" };
  }
  // 7 — signed out, onboarding already seen (owner decision 1: minimal).
  if (input.onboardingSeen === true) {
    return { variant: "minimal", reason: "signed_out_returning" };
  }
  if (input.onboardingSeen === null || input.introStarted === null) {
    return input.decisionTimedOut
      ? { variant: "minimal", reason: "slow_decision" }
      : null;
  }
  // 6 — first run. An intro that already started on this install (an OTA
  // reload, a crash) never replays: the minimal launch stands in for it.
  if (input.introStarted) {
    return { variant: "minimal", reason: "first_run" };
  }
  // 8 — remote `minimal` kills the intro but keeps the minimal launch.
  if (remoteFlag === "minimal") {
    return { variant: "minimal", reason: "first_run" };
  }
  return { variant: "intro", reason: "first_run" };
}
