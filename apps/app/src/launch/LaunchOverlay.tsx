import {
  Component,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  AccessibilityInfo,
  AppState,
  Platform,
  StyleSheet,
  View,
  useWindowDimensions,
} from "react-native";
import { useReducedMotion, useSharedValue } from "react-native-reanimated";

import {
  trackLaunchVariantCompleted,
  trackLaunchVariantShown,
  trackLaunchVariantSkipped,
} from "@mobile/analytics/events";
import { isLaunchV2Enabled } from "@mobile/config/featureFlags";
import {
  LAUNCH_DECISION_CAP_MS,
  LAUNCH_INTRO_HARD_CAP_MS,
  LAUNCH_INTRO_WASH_MS,
  LAUNCH_MINIMAL_APP_READY_GRACE_MS,
  LAUNCH_MINIMAL_BREATHE_DELAY_MS,
  LAUNCH_MINIMAL_EXIT_MS,
  LAUNCH_MINIMAL_FAILSAFE_MS,
  LAUNCH_MINIMAL_REDUCED_EXIT_MS,
  LAUNCH_OVERLAY_Z_INDEX,
  type IntroLaunchComponent,
  type IntroLaunchResult,
  type IntroPhase,
  type LaunchMotion,
  type LaunchReason,
  type LaunchRemoteFlag,
} from "@mobile/launch/launchContract";
import { LaunchGround } from "@mobile/launch/LaunchFrame";
import {
  isLaunchDestinationReady,
  claimLaunchOverlay,
  getLaunchSnapshot,
  getLaunchTimeline,
  markLaunchDone,
  markLaunchPlaying,
  markLaunchRevealed,
  releaseLaunchOverlay,
  updateLaunchTimeline,
  useLaunchSnapshot,
} from "@mobile/launch/launchStore";
import {
  markIntroStarted,
  readIntroStarted,
  readLaunchDeepLink,
  readLaunchRemoteFlag,
  readOnboardingSeenEarly,
} from "@mobile/launch/launchSignals";
import {
  resolveLaunchVariant,
  type LaunchDecision,
} from "@mobile/launch/launchVariant";
import { MinimalLaunch } from "@mobile/launch/MinimalLaunch";
import { hydrateAppChromeCache } from "@mobile/navigation/appChrome";
import { captureHandledException } from "@mobile/observability/client";
import { useConsentPromptBlocker } from "@mobile/pdpa/consentPromptBlockers";

/*
 * Launch V2 host (splash brief §3.3, §15 builder 1).
 *
 * Mounted once by AppProviders as a sibling AFTER `LocaleProvider`, absolute
 * fill at z 9990 — below PrivacyScreenGuard's 9999, above the routed tree. It
 * survives both `AppLaunchScreen` swaps underneath, so an animation never
 * restarts, and it never feeds `appReady`: the routed tree mounts exactly when
 * it does today.
 *
 * Frame 0 is the native splash's own image. While the variant is undecided the
 * user sees exactly what they see today; the decision (usually < 300 ms, capped
 * at 700 ms) picks:
 * - `intro` (variant A, `Intro` from src/launch/intro/**, loaded lazily by
 *   AppProviders through `preloadLaunchIntro`) for a first run;
 * - `minimal` (variant B, `MinimalLaunch`) for everyone else, and for a first
 *   run while no `Intro` is wired or it failed to load in time (the one-shot is
 *   not spent in that case);
 * - `none`: render nothing (build flag off, web, or the remote `launch-v2`
 *   kill switch persisted by the previous launch).
 *
 * The overlay can remount mid-launch (PostHogRoot inserts its survey provider
 * once consent hydrates). Its anchors — first frame, decision, exit — live in
 * the launch store, so a remount resumes the same launch on the same clock; a
 * remount after the reveal renders nothing and ends the launch.
 *
 * It renders no StatusBar (AppLaunchScreen / ThemedStatusBar own it), is hidden
 * from assistive technology throughout, and blocks the native consent alert
 * while it is up. It dismisses at once on a fatal JS error or backgrounding,
 * and an error boundary turns a render error inside it into "no overlay".
 */

export type LaunchOverlayProps = {
  /**
   * fonts + session + hydration + the customer-shell launch hold, from
   * AppProviders: exactly when the routed tree mounts. Never fed BY the overlay.
   */
  appReady: boolean;
  /** `useAuthGuardSession().ready` — passed down, never a fourth mount. */
  sessionReady: boolean;
  /** `useAuthGuardSession().isAuthed`. */
  isAuthed: boolean;
  /** Variant A. Absent → first runs get the minimal launch. */
  Intro?: IntroLaunchComponent;
};

type Finish = {
  capped: boolean;
  skipped: boolean;
  motion: LaunchMotion;
  waitMs: number;
};

type ErrorHandler = (error: unknown, isFatal?: boolean) => void;
type ErrorUtilsLike = {
  getGlobalHandler?: () => ErrorHandler | null | undefined;
  setGlobalHandler?: (handler: ErrorHandler) => void;
};

/** 12.9" iPad Pro landscape diagonal (1366 × 1024 dp), rounded up. */
const FALLBACK_WINDOW_DIAGONAL = 1720;

function nowMs(): number {
  return typeof performance !== "undefined" &&
    typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

function reportLaunchError(error: unknown, stage: string): void {
  try {
    captureHandledException(error, { surface: "launch_overlay", stage });
  } catch {
    // Reporting must never be the thing that breaks the launch.
  }
}

// ── variant A, loaded lazily ────────────────────────────────────────────────

type IntroLoad =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "loaded"; Intro: IntroLaunchComponent }
  | { status: "failed" };

let introLoad: IntroLoad = { status: "idle" };
let introLoadPromise: Promise<IntroLaunchComponent | null> | null = null;
const introLoadListeners = new Set<() => void>();

function setIntroLoad(next: IntroLoad): void {
  introLoad = next;
  for (const listener of [...introLoadListeners]) listener();
}

function subscribeIntroLoad(listener: () => void): () => void {
  introLoadListeners.add(listener);
  return () => {
    introLoadListeners.delete(listener);
  };
}

const getLoadedIntro = (): IntroLaunchComponent | undefined =>
  introLoad.status === "loaded" ? introLoad.Intro : undefined;
const getIntroLoading = (): boolean => introLoad.status === "loading";

/**
 * Start loading variant A. AppProviders calls it at module scope, only in a
 * build whose launch flag is on, with a dynamic `import()` — so a build with
 * the flag off never evaluates the intro's module graph. Idempotent; never
 * rejects. While it loads, a first-run decision holds frame 0 (inside the
 * 700 ms cap); a load that fails or misses the cap gives that first run the
 * minimal launch and keeps its one-shot.
 */
export function preloadLaunchIntro(
  load: () => Promise<IntroLaunchComponent>,
): Promise<IntroLaunchComponent | null> {
  if (introLoadPromise) return introLoadPromise;
  setIntroLoad({ status: "loading" });
  introLoadPromise = new Promise<IntroLaunchComponent>((resolve) =>
    resolve(load()),
  ).then(
    (Intro) => {
      setIntroLoad({ status: "loaded", Intro });
      return Intro;
    },
    (error: unknown) => {
      setIntroLoad({ status: "failed" });
      reportLaunchError(error, "intro_load");
      return null;
    },
  );
  return introLoadPromise;
}

/** The loaded intro, or undefined (never requested, still loading, or failed). */
export function useLaunchIntro(): IntroLaunchComponent | undefined {
  return useSyncExternalStore(
    subscribeIntroLoad,
    getLoadedIntro,
    getLoadedIntro,
  );
}

/** Test hook: forget the intro load. */
export function resetLaunchIntroForTests(): void {
  introLoadPromise = null;
  setIntroLoad({ status: "idle" });
}

// ── containment ─────────────────────────────────────────────────────────────

type BoundaryState = { failed: boolean };

/**
 * A render error anywhere in the launch (the intro, the minimal layer, the
 * host) must never take the app down with it or leave content hidden: the
 * fallback renders nothing and the launch is released, so content reveals.
 */
class LaunchOverlayBoundary extends Component<
  { children: ReactNode },
  BoundaryState
> {
  state: BoundaryState = { failed: false };

  static getDerivedStateFromError(): BoundaryState {
    return { failed: true };
  }

  componentDidCatch(error: unknown): void {
    releaseLaunchOverlay();
    reportLaunchError(error, "render");
  }

  render(): ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}

export function LaunchOverlay(props: LaunchOverlayProps) {
  return (
    <LaunchOverlayBoundary>
      <LaunchOverlayHost {...props} />
    </LaunchOverlayBoundary>
  );
}

// ── host ────────────────────────────────────────────────────────────────────

function LaunchOverlayHost({
  appReady,
  sessionReady,
  isAuthed,
  Intro,
}: LaunchOverlayProps) {
  // Read once per mount. A build with the flag off claims nothing, and neither
  // does a remount after the reveal: the store refuses it.
  const [enabled] = useState(
    () => isLaunchV2Enabled() && Platform.OS !== "web",
  );
  const [claimed] = useState(() => enabled && claimLaunchOverlay());
  // The first mount anchors the clock and the deep-link read in the store (the
  // replay may consume the link later); a remount resumes from them.
  const [anchors] = useState(() => {
    if (!claimed) return { firstFrameAt: nowMs(), deepLink: false };
    const timeline = getLaunchTimeline();
    const firstFrameAt = timeline.firstFrameAt ?? nowMs();
    const deepLink = timeline.deepLink ?? readLaunchDeepLink();
    updateLaunchTimeline({ firstFrameAt, deepLink });
    return { firstFrameAt, deepLink };
  });
  const { firstFrameAt, deepLink } = anchors;

  const reducedMotion = useReducedMotion();
  const [screenReader, setScreenReader] = useState(false);
  const motion: LaunchMotion =
    reducedMotion || screenReader ? "reduced" : "full";

  const [remoteFlag, setRemoteFlag] = useState<LaunchRemoteFlag | null>(null);
  const [onboardingSeen, setOnboardingSeen] = useState<boolean | null>(null);
  const [introStarted, setIntroStarted] = useState<boolean | null>(null);
  const [decisionTimedOut, setDecisionTimedOut] = useState(false);
  const [exiting, setExiting] = useState(false);
  const [revealStarted, setRevealStarted] = useState(false);
  const [breathe, setBreathe] = useState(false);
  const [done, setDone] = useState(!claimed);
  const introLoading = useSyncExternalStore(
    subscribeIntroLoad,
    getIntroLoading,
    getIntroLoading,
  );

  const { width, height } = useWindowDimensions();
  // A window that reports 0×0 (a pre-layout read) must never shrink the ground
  // ring to nothing and show the app through it: fall back to a large tablet.
  const windowDiagonal = Math.hypot(width, height) || FALLBACK_WINDOW_DIAGONAL;
  const destinationReady = useSharedValue(false);
  const snapshot = useLaunchSnapshot();

  // Latched the first render it is decidable, like useOnboardingGate's verdict:
  // nothing that changes afterwards may flip a launch that is already playing.
  // The latch lives in the store so a remount keeps it, and nothing latches
  // once this launch is over — an early dismissal must not start an intro.
  let decision: LaunchDecision | null = claimed
    ? getLaunchTimeline().decision
    : null;
  if (claimed && decision === null && !done && snapshot.phase !== "done") {
    // A link can land after the first frame (iOS hands a universal link over
    // in continueUserActivity; the early-capture buffer holds it), so it is
    // re-read until the decision latches. Once seen it stays seen: the replay
    // may consume the buffer before the decision.
    let linked = getLaunchTimeline().deepLink === true || deepLink;
    if (!linked && readLaunchDeepLink()) {
      linked = true;
      updateLaunchTimeline({ deepLink: true });
    }
    const resolved = resolveLaunchVariant({
      buildFlagEnabled: enabled,
      platform: Platform.OS,
      remoteFlag,
      deepLink: linked,
      decisionTimedOut,
      sessionReady,
      isAuthed,
      onboardingSeen,
      introStarted,
    });
    // Variant A is still loading: hold frame 0 for it inside the decision
    // window rather than spend a first run on the minimal launch.
    const awaitIntro =
      resolved?.variant === "intro" &&
      !Intro &&
      introLoading &&
      !decisionTimedOut;
    if (resolved && !awaitIntro) {
      decision =
        resolved.variant === "intro" && !Intro
          ? { variant: "minimal", reason: resolved.reason }
          : resolved;
      updateLaunchTimeline({ decision });
    }
  }
  const variant = decision === null ? null : decision.variant;
  const reason: LaunchReason | null =
    decision && decision.variant !== "none" ? decision.reason : null;

  const doneRef = useRef(!claimed);
  const motionRef = useRef(motion);
  motionRef.current = motion;

  const finish = useCallback(
    (result: Finish) => {
      if (doneRef.current) return;
      doneRef.current = true;
      markLaunchDone();
      if (reason && (variant === "intro" || variant === "minimal")) {
        trackLaunchVariantCompleted({
          variant,
          reason,
          motion: result.motion,
          durationMs: nowMs() - firstFrameAt,
          waitMs: result.waitMs,
          capped: result.capped,
          skipped: result.skipped,
        });
      }
      setDone(true);
    },
    [firstFrameAt, reason, variant],
  );
  const finishRef = useRef(finish);
  finishRef.current = finish;

  /** Immediate removal: fatal error, backgrounding. Snap to the end state. */
  const dismiss = useCallback(() => {
    if (doneRef.current) return;
    markLaunchRevealed();
    finishRef.current({
      capped: false,
      skipped: getLaunchTimeline().skipped,
      motion: motionRef.current,
      waitMs: 0,
    });
  }, []);

  const startExit = useCallback((capped: boolean) => {
    if (doneRef.current || getLaunchTimeline().exitAt !== null) return;
    updateLaunchTimeline({ exitAt: nowMs(), exitCapped: capped });
    markLaunchRevealed();
    setExiting(true);
  }, []);

  // AppProviders primes the store at module scope when the build flag is on.
  // An overlay that could not claim it — a remount after the reveal — ends the
  // launch at once: content is already showing, and nothing else will end it.
  useEffect(() => {
    if (enabled && !claimed) releaseLaunchOverlay();
  }, [claimed, enabled]);

  // ── inputs ────────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!claimed) return;
    let active = true;
    void readLaunchRemoteFlag().then((value) => {
      if (active) setRemoteFlag(value);
    });
    void readOnboardingSeenEarly().then((value) => {
      if (active) setOnboardingSeen(value);
    });
    void readIntroStarted().then((value) => {
      if (active) setIntroStarted(value);
    });
    // Overlap the first-run chrome read with fonts, so Welcome does not wait.
    void hydrateAppChromeCache();
    const cap = setTimeout(
      () => setDecisionTimedOut(true),
      Math.max(0, LAUNCH_DECISION_CAP_MS - (nowMs() - firstFrameAt)),
    );
    return () => {
      active = false;
      clearTimeout(cap);
    };
  }, [claimed, firstFrameAt]);

  useEffect(() => {
    if (!claimed) return;
    let active = true;
    const enable = (value: boolean) => {
      if (active && value) setScreenReader(true);
    };
    try {
      void AccessibilityInfo.isScreenReaderEnabled()
        .then(enable)
        .catch(() => {});
    } catch {
      // No accessibility module: stay on the OS Reduce Motion answer.
    }
    let subscription: { remove(): void } | undefined;
    try {
      subscription = AccessibilityInfo.addEventListener(
        "screenReaderChanged",
        enable,
      );
    } catch {
      subscription = undefined;
    }
    return () => {
      active = false;
      subscription?.remove();
    };
  }, [claimed]);

  // ── the decision's side effects (once per launch, across remounts) ────────
  useEffect(() => {
    if (!claimed || !decision || doneRef.current) return;
    if (getLaunchTimeline().decidedAt !== null) return;
    const decidedAt = nowMs();
    updateLaunchTimeline({ decidedAt });
    if (decision.variant === "none") {
      doneRef.current = true;
      releaseLaunchOverlay();
      setDone(true);
      return;
    }
    markLaunchPlaying();
    if (decision.variant === "intro") {
      updateLaunchTimeline({ introStartAt: decidedAt });
      void markIntroStarted();
      trackLaunchVariantShown({
        variant: "intro",
        reason: decision.reason,
        motion: motionRef.current,
        decisionMs: decidedAt - firstFrameAt,
      });
    }
  }, [claimed, decision, firstFrameAt]);

  // ── destination readiness ─────────────────────────────────────────────────
  const anyDestinationReady = snapshot.destinations.size > 0;
  useEffect(() => {
    if (anyDestinationReady) destinationReady.value = true;
  }, [anyDestinationReady, destinationReady]);

  // ── minimal: exit triggers, breathe, exit completion ─────────────────────
  useEffect(() => {
    if (variant !== "minimal" || done) return;
    if (anyDestinationReady || isLaunchDestinationReady()) startExit(false);
  }, [anyDestinationReady, done, startExit, variant]);

  useEffect(() => {
    if (variant !== "minimal" || !appReady || done) return;
    const timer = setTimeout(
      () => startExit(false),
      LAUNCH_MINIMAL_APP_READY_GRACE_MS,
    );
    return () => clearTimeout(timer);
  }, [appReady, done, startExit, variant]);

  useEffect(() => {
    if (!claimed || done || variant === "intro") return;
    const timer = setTimeout(
      () => startExit(true),
      Math.max(0, LAUNCH_MINIMAL_FAILSAFE_MS - (nowMs() - firstFrameAt)),
    );
    return () => clearTimeout(timer);
  }, [claimed, done, firstFrameAt, startExit, variant]);

  useEffect(() => {
    if (!claimed || done || exiting || motion !== "full") return;
    const timer = setTimeout(
      () => setBreathe(true),
      Math.max(0, LAUNCH_MINIMAL_BREATHE_DELAY_MS - (nowMs() - firstFrameAt)),
    );
    return () => clearTimeout(timer);
  }, [claimed, done, exiting, firstFrameAt, motion]);

  useEffect(() => {
    if (!exiting) return;
    const exitMs =
      motionRef.current === "full"
        ? LAUNCH_MINIMAL_EXIT_MS
        : LAUNCH_MINIMAL_REDUCED_EXIT_MS;
    const timer = setTimeout(() => {
      const { exitAt, exitCapped } = getLaunchTimeline();
      finishRef.current({
        capped: exitCapped,
        skipped: false,
        motion: motionRef.current,
        waitMs: (exitAt ?? nowMs()) - firstFrameAt,
      });
    }, exitMs);
    return () => clearTimeout(timer);
  }, [exiting, firstFrameAt]);

  // ── intro: hard cap ───────────────────────────────────────────────────────
  useEffect(() => {
    if (variant !== "intro" || done) return;
    const timer = setTimeout(
      () => {
        markLaunchRevealed();
        finishRef.current({
          capped: true,
          skipped: getLaunchTimeline().skipped,
          motion: motionRef.current,
          waitMs: 0,
        });
      },
      Math.max(0, LAUNCH_INTRO_HARD_CAP_MS - (nowMs() - firstFrameAt)),
    );
    return () => clearTimeout(timer);
  }, [done, firstFrameAt, variant]);

  // ── dismissal: backgrounding, fatal JS errors ────────────────────────────
  useEffect(() => {
    if (!claimed || done) return;
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "background") dismiss();
    });
    return () => subscription.remove();
  }, [claimed, dismiss, done]);

  useEffect(() => {
    if (!claimed) return;
    const errorUtils = (globalThis as { ErrorUtils?: ErrorUtilsLike })
      .ErrorUtils;
    if (!errorUtils?.getGlobalHandler || !errorUtils.setGlobalHandler) return;
    const previous = errorUtils.getGlobalHandler();
    let live = true;
    const handler: ErrorHandler = (error, isFatal) => {
      // Never conceal a failed startup (FE-085b): get out of the way first.
      if (live && isFatal) dismiss();
      previous?.(error, isFatal);
    };
    errorUtils.setGlobalHandler(handler);
    return () => {
      // A handler left in the chain belongs to an unmounted overlay: it must
      // only pass through, or a remounted overlay's launch would be finished
      // (and reported) twice on one fatal error.
      live = false;
      // Only unwind if nothing else (a crash reporter or another library) has
      // wrapped us since; otherwise stay in the chain as a pass-through.
      if (errorUtils.getGlobalHandler?.() === handler && previous) {
        errorUtils.setGlobalHandler?.(previous);
      }
    };
  }, [claimed, dismiss]);

  // Unmounted after the reveal: the overlay is off screen, and a remount now
  // renders nothing (the store refuses the claim), so nothing else would
  // complete this launch. Finish it here, once, from the stored anchors. An
  // unmount while it still covers the app finishes nothing: a remount resumes
  // it, and the store's failsafe covers one that never comes back.
  useEffect(
    () => () => {
      if (doneRef.current || getLaunchSnapshot().phase !== "revealed") return;
      const { exitAt, exitCapped, skipped } = getLaunchTimeline();
      finishRef.current({
        capped: exitCapped,
        skipped,
        motion: motionRef.current,
        waitMs: exitAt === null ? 0 : exitAt - firstFrameAt,
      });
    },
    [firstFrameAt],
  );

  // The OS consent alert waits until the launch is off screen.
  useConsentPromptBlocker(claimed && !done);

  // ── intro callbacks ───────────────────────────────────────────────────────
  const onRevealStart = useCallback(() => {
    markLaunchRevealed();
    setRevealStarted(true);
  }, []);
  const onSkip = useCallback((phase: IntroPhase) => {
    const { skipped, introStartAt } = getLaunchTimeline();
    if (skipped) return;
    updateLaunchTimeline({ skipped: true });
    trackLaunchVariantSkipped({
      variant: "intro",
      phase,
      atMs: nowMs() - (introStartAt ?? nowMs()),
    });
  }, []);
  const onDone = useCallback((result: IntroLaunchResult) => {
    markLaunchRevealed();
    finishRef.current({
      capped: result.capped,
      skipped: result.skipped || getLaunchTimeline().skipped,
      motion: result.motion,
      waitMs: result.waitMs,
    });
  }, []);

  if (!claimed || done) return null;

  const interactive = !exiting && !revealStarted;
  // Ms after the intro mounts — or remounts — by which its reveal must start,
  // so the overlay is gone by the hard cap counted from the FIRST frame.
  const revealDeadlineMs = Math.max(
    0,
    LAUNCH_INTRO_HARD_CAP_MS - LAUNCH_INTRO_WASH_MS - (nowMs() - firstFrameAt),
  );

  return (
    <View
      testID="launch-overlay"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      aria-hidden
      style={[styles.root, interactive ? styles.blocking : styles.passThrough]}
    >
      {variant === "intro" && Intro ? (
        <>
          {revealStarted ? null : <LaunchGround />}
          <Intro
            motion={motion}
            destinationReady={destinationReady}
            windowDiagonal={windowDiagonal}
            revealDeadlineMs={revealDeadlineMs}
            onRevealStart={onRevealStart}
            onSkip={onSkip}
            onDone={onDone}
          />
        </>
      ) : (
        <MinimalLaunch
          exiting={exiting}
          motion={motion}
          breathe={breathe && variant === "minimal"}
          windowDiagonal={windowDiagonal}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    ...StyleSheet.absoluteFill,
    zIndex: LAUNCH_OVERLAY_Z_INDEX,
  },
  blocking: { pointerEvents: "auto" },
  passThrough: { pointerEvents: "none" },
});
