import {
  LAUNCH_INTRO_WASH_MS,
  LAUNCH_LITE_FRAME_MS,
  type IntroPhase,
} from "@mobile/launch/launchContract";

/*
 * Variant A, "Coin Drop" (splash brief §4.2), as data.
 *
 * The single source of truth for the choreography: IntroLaunch and introMotion
 * read every start, duration, value and easing from here, and
 * introTimeline.test.ts pins the budget. T is ms since the intro started (the
 * variant decision). A6 and A7 are written on the no-hold timeline; waiting
 * for the destination shifts them later, as one block.
 *
 * Pure data plus worklet-safe arithmetic: no React, no Reanimated, so the unit
 * suite reads it directly and the UI thread can call the helpers.
 *
 * One reading to know about. A5 says the sparkles fade "0 → 1 (first 60 ms)
 * then 1 → 0 (120–180 ms)". Read with the same window syntax as "first 60 ms",
 * that is 840–900 ms, so they are already transparent when A6 flies them on to
 * 1.8×. The parallax is kept (it is cheap, and it is in the storyboard) but it
 * is not visible. If the designer meant it to show, only `sparkleOut` changes.
 */

/** Names map to `src/theme/reanimatedMotion.ts`; `expIn` is local to the zoom. */
export type IntroEasing = "out" | "in" | "standard" | "expIn" | "linear";

/** bezier(0.7, 0, 0.84, 0): exponential-in, used by the zoom-through only. */
export const INTRO_EXP_IN = [0.7, 0, 0.84, 0] as const;

export type IntroLayer =
  | "tile"
  | "halo"
  | "footer"
  | "coin"
  | "ring"
  | "sparkle"
  | "disc"
  | "discGold"
  | "wash";

/** Transform and opacity only (brief §11.3). */
export type IntroProperty = "opacity" | "scale" | "scaleX" | "translate";

export type IntroTween = {
  readonly beat: "A1" | "A3" | "A4" | "A5" | "A6" | "A7";
  readonly layer: IntroLayer;
  readonly property: IntroProperty;
  readonly from: number;
  /** `cover`: the zoom scale for this window, see `zoomScale`. */
  readonly to: number | "cover";
  /** Start, ms since the intro started. */
  readonly at: number;
  readonly ms: number;
  readonly easing: IntroEasing;
};

/** Beat boundaries, ms since the intro started. */
export const INTRO_BEAT_MS = {
  inhale: 0,
  /** A2: stillness, anticipation. Nothing starts until the squeeze. */
  stillness: 240,
  squeeze: 320,
  /** The tile hands over to the coin. */
  swap: 440,
  flip: 500,
  flipMidpoint: 610,
  burst: 720,
  zoom: 900,
  /** A7: the CTA underneath is tappable from here. */
  reveal: 1140,
  unmount: 1340,
} as const;

export const INTRO_ZOOM_MS = INTRO_BEAT_MS.reveal - INTRO_BEAT_MS.zoom;

/** Skip: coin, halo and sparkles fade out over this long (brief §4.4). */
export const INTRO_SKIP_FADE_MS = 120;

/** Reduce Motion, screen reader and lite: one crossfade to the destination (brief §6). */
export const INTRO_CROSSFADE_MS = LAUNCH_INTRO_WASH_MS;

/**
 * A capped reveal starts this long before the host's deadline. The fade only
 * starts once the reveal render has committed (a frame or two later), and the
 * host cuts the overlay at its hard cap: without the margin the last frames of
 * the wash would be cut and the host, not the intro, would report the launch.
 */
export const INTRO_DEADLINE_MARGIN_MS = 50;

export const INTRO_SPARKLE_COUNT = 8;
export const INTRO_SPARKLE_SIZE_DP = 16;
export const INTRO_COIN_SIZE_DP = 96;
export const INTRO_HALO_SIZE_DP = 176;
export const INTRO_RING_SIZE_DP = 96;
export const INTRO_ZOOM_DISC_DP = 60;
/** The disc grows until its diameter is 1.1 window diagonals. */
export const INTRO_ZOOM_COVER = 1.1;

/** Waiting for the destination at the end of A5: the coin floats. */
export const INTRO_HOLD_FLOAT = { amplitudeDp: 3, periodMs: 900 } as const;

/** A4: cashback lands with one overshoot. `settleMs` is the storyboard's "~900". */
export const INTRO_COIN_POP = {
  from: 0.4,
  to: 0.66,
  at: 500,
  spring: "bouncy",
  settleMs: 400,
} as const;

/** Exactly one haptic, full motion only, never after a skip before it. */
export const INTRO_HAPTIC_CUES = [{ at: 720, moment: "launchIntro" }] as const;

/** Frame-health guard: the first frames of A1 decide `lite`. */
export const INTRO_FRAME_GUARD = {
  samples: 10,
  thresholdMs: LAUNCH_LITE_FRAME_MS,
  windowMs: INTRO_BEAT_MS.stillness,
} as const;

/** The section 4.2 table. Keys are what introMotion schedules. */
export const INTRO_TWEENS = {
  // A1 inhale
  tileInhale: tween("A1", "tile", "scale", 1, 1.06, 0, 240, "out"),
  haloBloomOpacity: tween("A1", "halo", "opacity", 0, 1, 0, 240, "out"),
  haloBloomScale: tween("A1", "halo", "scale", 0.7, 1, 0, 240, "out"),
  footerOut: tween("A1", "footer", "opacity", 1, 0, 0, 160, "standard"),
  // A3 squeeze
  tileSqueeze: tween("A3", "tile", "scale", 1.06, 0.4, 320, 180, "in"),
  haloSqueezeScale: tween("A3", "halo", "scale", 1, 0.55, 320, 180, "in"),
  haloSqueezeOpacity: tween("A3", "halo", "opacity", 1, 0.6, 320, 180, "in"),
  tileOut: tween("A3", "tile", "opacity", 1, 0, 440, 60, "linear"),
  coinIn: tween("A3", "coin", "opacity", 0, 1, 440, 60, "linear"),
  // A4 flip (progress 0 → 1; scaleX = |cos(π·p)|, see flipScaleX). The pop is
  // a spring: INTRO_COIN_POP.
  coinFlip: tween("A4", "coin", "scaleX", 0, 1, 500, 220, "standard"),
  // A5 burst
  ringScale: tween("A5", "ring", "scale", 1, 2.6, 720, 240, "out"),
  ringOpacity: tween("A5", "ring", "opacity", 0.8, 0, 720, 240, "out"),
  sparkleTravel: tween("A5", "sparkle", "translate", 0, 72, 720, 180, "out"),
  sparkleScale: tween("A5", "sparkle", "scale", 0.4, 1, 720, 180, "out"),
  sparkleIn: tween("A5", "sparkle", "opacity", 0, 1, 720, 60, "out"),
  sparkleOut: tween("A5", "sparkle", "opacity", 1, 0, 840, 60, "out"),
  haloFade: tween("A5", "halo", "opacity", 0.6, 0, 720, 180, "standard"),
  // A6 zoom-through
  discZoom: tween("A6", "disc", "scale", 1, "cover", 900, 240, "expIn"),
  coinOut: tween("A6", "coin", "opacity", 1, 0, 900, 80, "linear"),
  discGoldOut: tween("A6", "discGold", "opacity", 1, 0, 960, 180, "standard"),
  sparkleParallax: tween("A6", "sparkle", "translate", 72, 72 * 1.8, 900, 160, "in"),
  // A7 reveal
  wash: tween("A7", "wash", "opacity", 1, 0, 1140, LAUNCH_INTRO_WASH_MS, "out"),
} as const satisfies Record<string, IntroTween>;

/** Keeps a numeric `to` numeric in the type, so callers need no cast. */
function tween<To extends number | "cover">(
  beat: IntroTween["beat"],
  layer: IntroLayer,
  property: IntroProperty,
  from: number,
  to: To,
  at: number,
  ms: number,
  easing: IntroEasing,
): IntroTween & { readonly to: To } {
  return { beat, layer, property, from, to, at, ms, easing };
}

/** S = 1.1 × diagonal / 60: the 60 dp disc then covers the window. */
export function zoomScale(windowDiagonal: number): number {
  return (INTRO_ZOOM_COVER * windowDiagonal) / INTRO_ZOOM_DISC_DP;
}

/** Radial directions of the burst, degrees clockwise from east. */
export function sparkleAngles(): number[] {
  return Array.from(
    { length: INTRO_SPARKLE_COUNT },
    (_, index) => 22.5 + index * (360 / INTRO_SPARKLE_COUNT),
  );
}

/**
 * The beat a skip landed in, for `launch_variant_skipped`. A2's stillness is
 * the tail of the inhale. `hold` is decided by the caller: it is a state (the
 * destination is late), not a time.
 */
export function introPhaseAt(elapsedMs: number): Exclude<IntroPhase, "hold"> {
  if (elapsedMs < INTRO_BEAT_MS.squeeze) return "inhale";
  if (elapsedMs < INTRO_BEAT_MS.flip) return "squeeze";
  if (elapsedMs < INTRO_BEAT_MS.burst) return "flip";
  if (elapsedMs < INTRO_BEAT_MS.zoom) return "burst";
  return "zoom";
}

export function lerp(from: number, to: number, progress: number): number {
  "worklet";
  return from + (to - from) * progress;
}

/** Edge-on is a sliver, never a singular transform. */
const FLIP_EDGE_MIN = 0.01;

/** A4: a real coin flip is fastest edge-on, so scaleX follows cos, not the easing. */
export function flipScaleX(progress: number): number {
  "worklet";
  return Math.max(FLIP_EDGE_MIN, Math.abs(Math.cos(Math.PI * progress)));
}

/** The specular arc changes sides at the flip's midpoint (610 ms). */
export function highlightSide(progress: number): 1 | -1 {
  "worklet";
  return progress < 0.5 ? 1 : -1;
}

export function medianMs(values: readonly number[]): number {
  "worklet";
  if (values.length === 0) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

export type FrameVerdict = "pending" | "healthy" | "lite";

/**
 * Brief §6.3: the median of the first 10 frame deltas of A1, above 22 ms, means
 * lite. If the inhale ends before 10 frames arrive, judge on the frames there
 * are: fewer than 10 frames in 240 ms already means slow ones, and deciding
 * before the squeeze starts (320 ms) keeps lite a clean "finish the inhale,
 * skip A3–A6".
 */
export function frameHealthVerdict(
  deltas: readonly number[],
  elapsedMs: number,
): FrameVerdict {
  "worklet";
  if (deltas.length === 0) return "pending";
  if (
    deltas.length < INTRO_FRAME_GUARD.samples &&
    elapsedMs < INTRO_FRAME_GUARD.windowMs
  ) {
    return "pending";
  }
  const sample = deltas.slice(0, INTRO_FRAME_GUARD.samples);
  return medianMs(sample) > INTRO_FRAME_GUARD.thresholdMs ? "lite" : "healthy";
}

/**
 * How many views animate at `t` (brief §11.4: at most 12). A layer counts once
 * however many of its properties move; the sparkle layer is eight views.
 */
export function animatedLayersAt(t: number): number {
  const active = new Set<IntroLayer>();
  for (const entry of Object.values(INTRO_TWEENS) as IntroTween[]) {
    if (t >= entry.at && t < entry.at + entry.ms) active.add(entry.layer);
  }
  if (t >= INTRO_COIN_POP.at && t < INTRO_COIN_POP.at + INTRO_COIN_POP.settleMs) {
    active.add("coin");
  }
  let count = 0;
  for (const layer of active) {
    count += layer === "sparkle" ? INTRO_SPARKLE_COUNT : 1;
  }
  return count;
}
