import { useEffect, useSyncExternalStore } from "react";

import {
  LAUNCH_MINIMAL_FAILSAFE_MS,
  type LaunchDestination,
} from "@mobile/launch/launchContract";
import type { LaunchDecision } from "@mobile/launch/launchVariant";

/*
 * Launch V2 shared state (splash brief §15, slice 1.2).
 *
 * One module-level store, read through `useSyncExternalStore`, because the
 * parties that need it live in unrelated parts of the tree: the overlay is a
 * sibling of the routed tree in AppProviders; the screens that report "I have
 * painted" and the entrances that wait for the reveal are deep inside it; the
 * OTA reload hold is not a component at all.
 *
 * The contract that keeps it safe: **`revealed` is true unless an overlay has
 * claimed the launch.** A build with the flag off, a test that never mounts the
 * overlay, web — all read `revealed === true` and behave exactly as before. A
 * claimed launch is released by the overlay, and if the overlay ever fails to
 * release it the store's own failsafe does, so content can never stay hidden.
 */

export type LaunchPhase =
  /** No overlay has claimed this cold start. */
  | "idle"
  /** Overlay up on frame 0, variant not decided yet. */
  | "deciding"
  /** A variant is playing (intro choreography, or minimal waiting / exiting). */
  | "playing"
  /** The reveal started: touches pass through, entrances may play. */
  | "revealed"
  /** The overlay is gone for this cold start. Terminal. */
  | "done";

export type LaunchSnapshot = {
  readonly phase: LaunchPhase;
  /** Entrances and reveal-gated UI may start. */
  readonly revealed: boolean;
  readonly destinations: ReadonlySet<LaunchDestination>;
};

/**
 * Store-level failsafe from the claim: comfortably past the minimal variant's
 * own 6000 ms failsafe, so it only ever fires if the overlay itself is broken.
 */
export const LAUNCH_STORE_FAILSAFE_MS = LAUNCH_MINIMAL_FAILSAFE_MS + 1500;

const INITIAL: LaunchSnapshot = {
  phase: "idle",
  revealed: true,
  destinations: new Set(),
};

/**
 * The overlay's timing anchors for this cold start. They live here, not in the
 * overlay, because the overlay can remount mid-launch: PostHogRoot inserts
 * PostHogSurveyProvider once consent hydrates, which remounts the tree under
 * it. A remounted overlay resumes from these — the same decision, the same
 * first-frame clock for every cap, one `shown`, one completion — instead of
 * starting a second launch. Not reactive: only the overlay reads it.
 */
export type LaunchTimeline = {
  /** When the first overlay rendered frame 0; every cap counts from here. */
  readonly firstFrameAt: number | null;
  /** The deep-link read at the first mount (the replay may consume it later). */
  readonly deepLink: boolean | null;
  /** The latched decision, already resolved against the wired intro. */
  readonly decision: LaunchDecision | null;
  /** When the decision's side effects ran (marking, `shown`). Once per launch. */
  readonly decidedAt: number | null;
  /** When variant A started. */
  readonly introStartAt: number | null;
  /** When the minimal exit started, and whether a failsafe started it. */
  readonly exitAt: number | null;
  readonly exitCapped: boolean;
  /** A tap / back skipped the intro (reported once, carried to completion). */
  readonly skipped: boolean;
};

const INITIAL_TIMELINE: LaunchTimeline = {
  firstFrameAt: null,
  deepLink: null,
  decision: null,
  decidedAt: null,
  introStartAt: null,
  exitAt: null,
  exitCapped: false,
  skipped: false,
};

let snapshot: LaunchSnapshot = INITIAL;
let timeline: LaunchTimeline = INITIAL_TIMELINE;
const listeners = new Set<() => void>();
let failsafe: ReturnType<typeof setTimeout> | null = null;

function publish(next: LaunchSnapshot, notifyListeners = true): void {
  if (
    next.phase === snapshot.phase &&
    next.revealed === snapshot.revealed &&
    next.destinations === snapshot.destinations
  ) {
    return;
  }
  snapshot = next;
  if (next.phase === "done" && failsafe !== null) {
    clearTimeout(failsafe);
    failsafe = null;
  }
  if (!notifyListeners) return;
  for (const listener of [...listeners]) listener();
}

export function getLaunchSnapshot(): LaunchSnapshot {
  return snapshot;
}

export function subscribeLaunchStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getLaunchTimeline(): LaunchTimeline {
  return timeline;
}

/** Record overlay anchors. Does not notify: nothing renders from the timeline. */
export function updateLaunchTimeline(patch: Partial<LaunchTimeline>): void {
  timeline = { ...timeline, ...patch };
}

/**
 * Claim this cold start for the overlay: content waits for the reveal.
 *
 * Idempotent while the launch is still covering the app (`deciding`,
 * `playing`): a remounted overlay gets `true` and resumes from the timeline.
 * Returns false once the reveal has started or the launch is done — content is
 * already showing, so an overlay that remounts then must render nothing and
 * never re-hide the app.
 *
 * Safe to call during render: it does not notify (nothing that reads the store
 * can have mounted before the overlay's first render), and any reader that did
 * would re-read the snapshot on its next render anyway.
 */
export function claimLaunchOverlay(): boolean {
  if (snapshot.phase === "done" || snapshot.phase === "revealed") return false;
  if (snapshot.phase !== "idle") return true;
  publish({ ...snapshot, phase: "deciding", revealed: false }, false);
  failsafe = setTimeout(() => {
    failsafe = null;
    publish({ ...snapshot, phase: "done", revealed: true });
  }, LAUNCH_STORE_FAILSAFE_MS);
  return true;
}

/**
 * Module-scope claim from AppProviders — the earliest JS moment, before any
 * routed screen can render and read `revealed`. `expected` is whether an
 * overlay will mount at all (build flag on, not web).
 */
export function primeLaunchOverlay(expected: boolean): void {
  if (expected) claimLaunchOverlay();
}

/** Decision `none`, or the overlay unmounting early: reveal and end at once. */
export function releaseLaunchOverlay(): void {
  if (snapshot.phase === "idle") return;
  publish({ ...snapshot, phase: "done", revealed: true });
}

export function markLaunchPlaying(): void {
  if (snapshot.phase !== "deciding") return;
  publish({ ...snapshot, phase: "playing" });
}

export function markLaunchRevealed(): void {
  if (snapshot.phase === "done" || snapshot.phase === "idle") return;
  publish({ ...snapshot, phase: "revealed", revealed: true });
}

export function markLaunchDone(): void {
  if (snapshot.phase === "idle") return;
  publish({ ...snapshot, phase: "done", revealed: true });
}

/**
 * A destination painted its first frame under the overlay. Call it from an
 * effect after the frame has committed (see `useLaunchDestinationPainted`).
 * Cheap and harmless when no overlay is up: it records and returns.
 */
export function markLaunchDestinationReady(
  destination: LaunchDestination,
): void {
  if (snapshot.destinations.has(destination)) return;
  const destinations = new Set(snapshot.destinations);
  destinations.add(destination);
  publish({ ...snapshot, destinations });
}

/** Any destination when called without an argument. */
export function isLaunchDestinationReady(
  destination?: LaunchDestination,
): boolean {
  return destination === undefined
    ? snapshot.destinations.size > 0
    : snapshot.destinations.has(destination);
}

/**
 * Resolves when the overlay is gone, or after `maxMs`, whichever is first.
 * Used to hold an OTA `reloadAsync()` so it never cuts the launch mid-motion.
 */
export function waitForLaunchOverlayDone(
  maxMs: number,
): Promise<"done" | "timeout"> {
  if (snapshot.phase === "idle" || snapshot.phase === "done") {
    return Promise.resolve("done");
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: "done" | "timeout") => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsubscribe();
      resolve(result);
    };
    const timer = setTimeout(() => finish("timeout"), maxMs);
    const unsubscribe = subscribeLaunchStore(() => {
      if (snapshot.phase === "done") finish("done");
    });
  });
}

/** Test hook: back to a cold start with no overlay. */
export function resetLaunchStoreForTests(): void {
  if (failsafe !== null) clearTimeout(failsafe);
  failsafe = null;
  snapshot = INITIAL;
  timeline = INITIAL_TIMELINE;
  for (const listener of [...listeners]) listener();
}

// ── React bindings ───────────────────────────────────────────────────────────

const getRevealed = () => snapshot.revealed;

/**
 * True once reveal-gated UI may start: immediately when no overlay claimed the
 * launch (flag off, web, reduced to none), otherwise at the reveal — A7 for the
 * intro, the start of the exit for the minimal launch.
 */
export function useLaunchRevealed(): boolean {
  return useSyncExternalStore(subscribeLaunchStore, getRevealed, getRevealed);
}

export function useLaunchSnapshot(): LaunchSnapshot {
  return useSyncExternalStore(
    subscribeLaunchStore,
    getLaunchSnapshot,
    getLaunchSnapshot,
  );
}

/**
 * Report `destination` once its first frame is on screen: the effect runs after
 * the commit, and one rAF later the frame has been handed to the display.
 * Pass `null` to report nothing (e.g. while a screen still shows a skeleton).
 */
export function useLaunchDestinationPainted(
  destination: LaunchDestination | null,
): void {
  useEffect(() => {
    if (destination === null) return;
    let frame: number | null = requestAnimationFrame(() => {
      frame = null;
      markLaunchDestinationReady(destination);
    });
    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [destination]);
}
