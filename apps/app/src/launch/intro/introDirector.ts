import type {
  IntroLaunchResult,
  IntroPhase,
  LaunchMotion,
} from "@mobile/launch/launchContract";
import {
  INTRO_BEAT_MS,
  INTRO_DEADLINE_MARGIN_MS,
  INTRO_HAPTIC_CUES,
  INTRO_SKIP_FADE_MS,
  INTRO_ZOOM_MS,
  introPhaseAt,
} from "@mobile/launch/intro/introTimeline";

/*
 * The intro's JS side: WHEN things happen, never how they look.
 *
 * The choreography itself runs on the UI thread. `play()` schedules A1–A5 in
 * one go at mount, so a JS thread busy mounting the app underneath cannot make
 * a beat stutter. The director only makes the decisions that need JS, at beat
 * boundaries: the haptic (720 ms), zoom or hold (900 ms), the reveal, done,
 * skip, the deadline, and the Reduce Motion / lite fallbacks. It uses a
 * handful of timers and a slow poll while holding, and never touches a frame.
 *
 * No React and no Reanimated here, so the unit suite drives it with fake time.
 */

/**
 * `wash`: full motion. The pale-mint wash is fully opaque (the zoom disc, or
 * the skip fade, covered the window) and fades off the destination.
 * `crossfade`: Reduce Motion, screen reader and lite. Everything still on
 * screen (tile, footer, white ground) fades straight to the destination.
 */
export type IntroRevealStyle = "wash" | "crossfade";

/** The UI-thread schedules, implemented by introMotion. */
export type IntroMotionPort = {
  /** A1–A5, plus the hold float from 900 ms, scheduled in one go. */
  play(): void;
  /** Lite: drop A3–A6 back to rest. The inhale keeps running to its end. */
  liteReset(): void;
  /** A6. */
  zoom(): void;
  /** Skip with the destination ready: cast out, wash in, 120 ms. */
  skipFade(): void;
  /** Skip before the destination: the coin, floating, alone. */
  holdPose(): void;
  /** Reduced arrived mid-intro before the destination: back to the still frame. */
  settle(): void;
};

export type IntroDirectorDeps = {
  now(): number;
  /** Ms after `start` by which the reveal must start (the host's hard cap). */
  revealDeadlineMs: number;
  isDestinationReady(): boolean;
  motion: IntroMotionPort;
  haptic(): void;
  /**
   * A7. The host drops its ground and stops taking touches. The caller starts
   * the reveal fade once that render has committed, then calls
   * `revealPainted()`.
   */
  revealStart(style: IntroRevealStyle): void;
  skip(phase: IntroPhase): void;
  done(result: IntroLaunchResult): void;
  /** UI-thread flag: the component's reaction watches the destination while true. */
  setWaiting(waiting: boolean): void;
  disarmFrameGuard(): void;
};

export type IntroDirector = {
  start(motion: LaunchMotion): void;
  /** The host's motion prop changed. Only full → reduced does anything. */
  setMotion(motion: LaunchMotion): void;
  /** A tap or Android back. True while the intro should swallow back. */
  requestSkip(): boolean;
  /** The destination may have painted (reaction, poll). */
  checkDestination(): void;
  frameVerdict(verdict: "healthy" | "lite"): void;
  /** The reveal fade has started on screen: done follows its 200 ms. */
  revealPainted(): void;
  dispose(): void;
};

/** Belt and braces behind the UI-thread reaction while holding; bounded by the cap. */
export const INTRO_DESTINATION_POLL_MS = 100;

/** The wash fade and the crossfade are both 200 ms (LAUNCH_INTRO_WASH_MS). */
const REVEAL_FADE_MS = INTRO_BEAT_MS.unmount - INTRO_BEAT_MS.reveal;

type Stage =
  | "idle"
  | "playing"
  | "holding"
  | "zooming"
  | "exiting"
  | "revealing"
  | "done";

export function createIntroDirector(deps: IntroDirectorDeps): IntroDirector {
  let stage: Stage = "idle";
  let motion: LaunchMotion = "full";
  let skipped = false;
  let capped = false;
  let startedAt = 0;
  /** Elapsed ms at which the intro was ready to reveal but had to wait. */
  let readyAt: number | null = null;
  let waitMs = 0;
  let doneScheduled = false;
  let disposed = false;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let poll: ReturnType<typeof setInterval> | null = null;

  const elapsed = () => deps.now() - startedAt;

  function later(ms: number, run: () => void) {
    const timer = setTimeout(() => {
      timers.delete(timer);
      if (!disposed) run();
    }, Math.max(0, ms));
    timers.add(timer);
  }

  /** At `ms` since start. */
  function at(ms: number, run: () => void) {
    later(ms - elapsed(), run);
  }

  function clearTimers() {
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
  }

  function stopWaiting() {
    if (poll !== null) {
      clearInterval(poll);
      poll = null;
    }
    deps.setWaiting(false);
  }

  const inIntro = () => stage === "playing" || stage === "holding";

  function hold(readyAtMs: number) {
    stage = "holding";
    readyAt = readyAtMs;
    deps.setWaiting(true);
    if (poll === null) {
      poll = setInterval(checkDestination, INTRO_DESTINATION_POLL_MS);
    }
    checkDestination();
  }

  function checkDestination() {
    if (disposed || stage !== "holding") return;
    if (deps.isDestinationReady()) proceed(false);
  }

  /** Leave A1–A5 or the hold, by the route the current mode takes. */
  function proceed(byDeadline: boolean) {
    stopWaiting();
    deps.disarmFrameGuard();
    capped = byDeadline;
    waitMs = readyAt === null ? 0 : Math.max(0, elapsed() - readyAt);
    if (motion !== "full") {
      reveal("crossfade");
    } else if (skipped) {
      stage = "exiting";
      deps.motion.skipFade();
      later(INTRO_SKIP_FADE_MS, () => reveal("wash"));
    } else {
      stage = "zooming";
      deps.motion.zoom();
      later(INTRO_ZOOM_MS, () => reveal("wash"));
    }
  }

  function reveal(style: IntroRevealStyle) {
    if (stage === "revealing" || stage === "done") return;
    stage = "revealing";
    clearTimers();
    stopWaiting();
    deps.disarmFrameGuard();
    deps.revealStart(style);
  }

  function finish() {
    if (stage === "done") return;
    stage = "done";
    deps.done({ motion, skipped, capped, waitMs });
  }

  /**
   * The reveal must START by the deadline (less the commit margin); each route
   * needs its own lead to get there.
   */
  const revealBy = () => deps.revealDeadlineMs - INTRO_DEADLINE_MARGIN_MS;

  function onDeadline() {
    if (!inIntro()) return;
    const remaining = revealBy() - elapsed();
    const lead =
      motion !== "full" ? 0 : skipped ? INTRO_SKIP_FADE_MS : INTRO_ZOOM_MS;
    // Timers never fire early; the millisecond absorbs clock rounding.
    if (remaining <= lead + 1) proceed(true);
  }

  function armDeadline() {
    for (const lead of [INTRO_ZOOM_MS, INTRO_SKIP_FADE_MS, 0]) {
      at(revealBy() - lead, onDeadline);
    }
  }

  return {
    start(initial) {
      if (stage !== "idle") return;
      startedAt = deps.now();
      stage = "playing";
      motion = initial;
      armDeadline();
      if (motion === "reduced") {
        hold(0);
        return;
      }
      deps.motion.play();
      if (motion === "lite") {
        deps.motion.liteReset();
        at(INTRO_BEAT_MS.stillness, () => {
          if (stage === "playing") hold(INTRO_BEAT_MS.stillness);
        });
        return;
      }
      for (const cue of INTRO_HAPTIC_CUES) {
        at(cue.at, () => {
          if (stage === "playing" && motion === "full" && !skipped) {
            deps.haptic();
          }
        });
      }
      at(INTRO_BEAT_MS.zoom, () => {
        if (stage === "playing" && motion === "full" && !skipped) {
          hold(INTRO_BEAT_MS.zoom);
        }
      });
    },

    setMotion(next) {
      if (next !== "reduced" || motion === "reduced") return;
      if (stage === "idle" || stage === "revealing" || stage === "done") return;
      motion = "reduced";
      deps.disarmFrameGuard();
      if (stage === "zooming" || stage === "exiting") {
        reveal("crossfade");
        return;
      }
      if (deps.isDestinationReady()) {
        if (readyAt === null) readyAt = elapsed();
        proceed(false);
        return;
      }
      deps.motion.settle();
      if (stage === "playing") hold(elapsed());
    },

    requestSkip() {
      if (disposed) return false;
      if (stage === "zooming" || stage === "exiting") return true;
      if (!inIntro()) return false;
      // Reduced and lite are already a still frame waiting to crossfade:
      // there is nothing to skip, so no skip is reported.
      if (skipped || motion !== "full") return true;
      skipped = true;
      deps.skip(stage === "holding" ? "hold" : introPhaseAt(elapsed()));
      deps.disarmFrameGuard();
      if (stage === "holding") {
        checkDestination();
        return true;
      }
      if (deps.isDestinationReady()) {
        proceed(false);
        return true;
      }
      deps.motion.holdPose();
      hold(elapsed());
      return true;
    },

    checkDestination,

    frameVerdict(verdict) {
      deps.disarmFrameGuard();
      if (verdict !== "lite") return;
      if (stage !== "playing" || motion !== "full" || skipped) return;
      motion = "lite";
      deps.motion.liteReset();
      at(INTRO_BEAT_MS.stillness, () => {
        if (stage === "playing") {
          hold(Math.max(INTRO_BEAT_MS.stillness, elapsed()));
        }
      });
    },

    revealPainted() {
      if (stage !== "revealing" || doneScheduled) return;
      doneScheduled = true;
      later(REVEAL_FADE_MS, finish);
    },

    dispose() {
      disposed = true;
      clearTimers();
      if (poll !== null) {
        clearInterval(poll);
        poll = null;
      }
    },
  };
}
