import type { ComponentType } from "react";
import type { SharedValue } from "react-native-reanimated";

import { lightColors } from "@mobile/theme/colorPalettes";
import { typography } from "@mobile/theme/tokens";

/*
 * Launch V2 contract (splash brief §15, Slice 0).
 *
 * The one file both launch builders read. The host (`LaunchOverlay`, the
 * minimal variant B, the store, analytics and plumbing) lives beside this file;
 * the first-run intro, variant A, lives under `src/launch/intro/**` and talks to
 * the host only through the types below. Neither side edits the other's files.
 *
 * Types and constants only — importing this module must stay free of side
 * effects so the intro, the host and the tests can all read it.
 */

/** Which launch plays this cold start. `none` renders nothing (today's launch). */
export type LaunchVariant = "intro" | "minimal" | "none";

/**
 * How much motion the launch may use.
 * - `full`: the choreography as designed.
 * - `reduced`: OS Reduce Motion or a screen reader — crossfades only, no haptic.
 * - `lite`: the intro's frame-health guard fired (median of the first 10 frame
 *   deltas above `LAUNCH_LITE_FRAME_MS`). Only the intro can reach it.
 */
export type LaunchMotion = "full" | "reduced" | "lite";

/**
 * A routed screen that has painted under the overlay.
 * - `welcome`: the first-run Welcome screen (owned by the Welcome team).
 * - `home`: a main-shell screen — Home, or the menu screen a deep link opened.
 *
 * The Home onboarding-gate skeleton (`home-onboarding-gate`) is NOT a
 * destination: revealing it would conceal nothing and show a spinner.
 */
export type LaunchDestination = "welcome" | "home";

/** Why the variant was chosen (brief §2.1). Analytics-safe, no PII. */
export type LaunchReason =
  | "first_run"
  | "signed_in"
  | "signed_out_returning"
  | "deep_link"
  | "slow_decision";

/** Intro beat a skip landed in (brief §4.4). */
export type IntroPhase =
  "inhale" | "squeeze" | "flip" | "burst" | "zoom" | "hold";

/**
 * Ground the intro's wash and zoom disc fade into, and the colour the Welcome
 * screen's top ground should match so the wash has no seam (brief §4.5 point 3).
 * If the Welcome team picks a different hero, they change this constant and the
 * intro follows.
 */
export const LAUNCH_HANDOFF_GROUND: string = lightColors.primarySoft;

/** Frame 0 — pixel-identical to the native splash and `AppLaunchScreen`. */
export const LAUNCH_FRAME = {
  /** White in both OS modes on native (founder decision, app.config.js). */
  ground: lightColors.white,
  /** `assets/splash.png` drawn at this size, centred in the full window. */
  logoSize: 96,
  /**
   * The splash tile is opaque edge to edge with rounded, transparent corners,
   * so its inscribed circle covers a hole this wide with 2 dp to spare. The
   * minimal variant's ring mask starts at exactly this hole.
   */
  ringHoleDiameter: 92,
  footerBottom: 60,
  footerWidth: 200,
  footerHeight: 80,
  /** DM Sans 17/22: the type scale's `action` step, so it cannot drift from it. */
  footerFontSize: typography.action,
  footerLineHeight: typography.actionLineHeight,
  footerColor: lightColors.primaryDark,
  footerText: "By GoGo",
} as const;

/**
 * Stacking: below `PrivacyScreenGuard`'s cover (9999) so the app-switcher
 * privacy cover still wins, above everything else in the routed tree.
 */
export const LAUNCH_OVERLAY_Z_INDEX = 9990;

/** The variant decision may wait this long for the session and device reads. */
export const LAUNCH_DECISION_CAP_MS = 700;

/**
 * Hard cap for the intro: the overlay is fully gone this long after its first
 * frame, whatever happens. The host enforces it; the intro should never need it.
 */
export const LAUNCH_INTRO_HARD_CAP_MS = 2200;

/** Wash fade at the intro's reveal (A7: 1140 → 1340 ms). */
export const LAUNCH_INTRO_WASH_MS = 200;

/** Minimal variant: exit this long after `appReady` if no destination reported. */
export const LAUNCH_MINIMAL_APP_READY_GRACE_MS = 800;

/** Minimal variant failsafe from the overlay's first frame. Reveal whatever is there. */
export const LAUNCH_MINIMAL_FAILSAFE_MS = 6000;

/** Minimal variant exit (B1). */
export const LAUNCH_MINIMAL_EXIT_MS = 280;

/** Minimal variant exit under Reduce Motion / screen reader: opacity only. */
export const LAUNCH_MINIMAL_REDUCED_EXIT_MS = 150;

/** Minimal variant breathe loop starts this long after mount if still waiting. */
export const LAUNCH_MINIMAL_BREATHE_DELAY_MS = 1000;

/** Frame-health guard threshold for the intro's `lite` mode (~45 fps). */
export const LAUNCH_LITE_FRAME_MS = 22;

/** What the intro reports when it has finished (overlay may unmount). */
export type IntroLaunchResult = {
  /** Motion the intro actually used; `lite` if the frame guard fired. */
  motion: LaunchMotion;
  /** A tap or Android back skipped the choreography. */
  skipped: boolean;
  /** The reveal started because `revealDeadlineMs` passed, not because a destination was ready. */
  capped: boolean;
  /** Time held at the end of A5 waiting for `destinationReady` (0 if none). */
  waitMs: number;
};

/**
 * Props the host passes to the first-run intro (variant A).
 *
 * Expected export: `IntroLaunch` from `src/launch/intro/IntroLaunch.tsx`,
 * typed as `IntroLaunchComponent`.
 *
 * The host renders a solid `LAUNCH_FRAME.ground` behind the intro until
 * `onRevealStart`, and nothing else: the intro draws its own frame 0 (tile and
 * footer, via `LaunchTile` / `LaunchFooter` from `src/launch/LaunchFrame.tsx`)
 * so the first intro frame is identical to the static frame it replaces.
 *
 * The host owns: the variant decision, analytics, the hard cap, AppState
 * (backgrounding dismisses the overlay), fatal-error dismissal, the consent
 * prompt blocker and the OTA reload hold. The intro owns: the choreography,
 * the hold loop, tap/back skip, the one haptic, Reduce Motion / lite fallbacks.
 */
export type IntroLaunchProps = {
  /**
   * `full` or `reduced` from the host. It can change from `full` to `reduced`
   * while mounted (a screen reader resolving late): switch to the crossfade
   * immediately when it does.
   */
  motion: LaunchMotion;
  /** Flips to true (UI thread readable) once any destination has painted underneath. */
  destinationReady: SharedValue<boolean>;
  /** `Math.hypot(width, height)` of the window, in dp. Zoom scale S = 1.1 × this / 60. */
  windowDiagonal: number;
  /**
   * Ms after the intro mounts by which the reveal (A7) must start, destination
   * ready or not, so the overlay is gone by `LAUNCH_INTRO_HARD_CAP_MS` from the
   * host's first frame. Report `capped: true` when this is what triggered it.
   */
  revealDeadlineMs: number;
  /**
   * A7: the wash is fully opaque and the overlay stops taking touches. The host
   * removes its ground, flips `useLaunchRevealed()` (Welcome entrances start)
   * and sets `style.pointerEvents: "none"` on its root.
   */
  onRevealStart(): void;
  /** A tap or Android back during A1–A6 (or the hold). Fire once. */
  onSkip(phase: IntroPhase): void;
  /** Wash has faded; the host unmounts the intro now. Fire once. */
  onDone(result: IntroLaunchResult): void;
};

export type IntroLaunchComponent = ComponentType<IntroLaunchProps>;

/** PostHog UI flag `launch-v2`: a remote kill switch for returning users. */
export type LaunchRemoteFlag = "off" | "minimal" | "on";

// ── Analytics helper signatures (implemented in src/analytics/events.ts) ─────
// All three are consent-gated by the bus (`product_analytics`). Variant A's
// events will mostly be dropped: brand-new users have not answered the consent
// prompt yet. That is expected and correct (owner decision 6).

export type LaunchVariantShownArgs = {
  variant: "intro";
  reason: LaunchReason;
  motion: LaunchMotion;
  /** Overlay first frame → decision. */
  decisionMs: number;
};

export type LaunchVariantSkippedArgs = {
  variant: "intro";
  phase: IntroPhase;
  /** Intro start → skip. */
  atMs: number;
};

export type LaunchVariantCompletedArgs = {
  variant: Exclude<LaunchVariant, "none">;
  reason: LaunchReason;
  motion: LaunchMotion;
  /** Overlay first frame → unmount. */
  durationMs: number;
  /** Time held for a destination (intro) or for data (minimal). */
  waitMs: number;
  capped: boolean;
  skipped: boolean;
};
