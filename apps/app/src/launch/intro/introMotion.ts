import {
  cancelAnimation,
  Easing,
  makeMutable,
  ReduceMotion,
  withDelay,
  withRepeat,
  withSequence,
  withSpring,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";

import type { IntroMotionPort, IntroRevealStyle } from "@mobile/launch/intro/introDirector";
import {
  INTRO_BEAT_MS,
  INTRO_COIN_POP,
  INTRO_CROSSFADE_MS,
  INTRO_EXP_IN,
  INTRO_HOLD_FLOAT,
  INTRO_SKIP_FADE_MS,
  INTRO_TWEENS,
  zoomScale,
  type IntroEasing,
  type IntroTween,
} from "@mobile/launch/intro/introTimeline";
import { reanimatedEasing, springConfig } from "@mobile/theme/reanimatedMotion";

/*
 * The intro's UI-thread schedules: every value is a shared value, every change
 * is withTiming / withSpring / withSequence / withDelay / withRepeat, and every
 * number comes from introTimeline. Transform and opacity only.
 *
 * Two reduce-motion policies, on purpose:
 * - the choreography carries `ReduceMotion.System`, the safety net: with the OS
 *   setting on, a move that slipped through snaps to its end (brief §6.1);
 * - dissolves (skip fade, reveal wash, crossfade) carry `ReduceMotion.Never`.
 *   A crossfade IS the Reduce Motion treatment; under System it would be a cut.
 */

export type IntroValues = {
  // A1. The frame guard never cancels these: lite finishes the inhale.
  tileInhale: SharedValue<number>;
  /** 0 → 1 drives halo opacity AND scale 0.70 → 1.00 (same timing, see the table). */
  haloBloom: SharedValue<number>;
  footer: SharedValue<number>;
  // A3–A6
  /** Factor on top of the inhale: effective tile scale = tileInhale × tileSqueeze. */
  tileSqueeze: SharedValue<number>;
  tileOpacity: SharedValue<number>;
  haloSqueeze: SharedValue<number>;
  /** Factor on halo opacity: 1 → 0.6 (A3) → 0 (A5). */
  haloDim: SharedValue<number>;
  coinOpacity: SharedValue<number>;
  coinScale: SharedValue<number>;
  /** Flip progress 0 → 1; see flipScaleX / highlightSide. */
  coinFlip: SharedValue<number>;
  /** Hold float, translateY in dp. */
  coinFloat: SharedValue<number>;
  ringScale: SharedValue<number>;
  ringOpacity: SharedValue<number>;
  /** Radial distance in dp. */
  sparkleTravel: SharedValue<number>;
  sparkleScale: SharedValue<number>;
  sparkleOpacity: SharedValue<number>;
  discOpacity: SharedValue<number>;
  discScale: SharedValue<number>;
  discGold: SharedValue<number>;
  // Reveal layers
  /** The intro's own white ground: frame 0's, and the crossfade's. */
  ground: SharedValue<number>;
  /** Wrapper over the whole cast. */
  cast: SharedValue<number>;
  wash: SharedValue<number>;
};

type ValueName = keyof IntroValues;

/** Rest value of each: frame 0 of the intro. */
const REST: { readonly [Name in ValueName]: number } = {
  tileInhale: 1,
  haloBloom: 0,
  footer: 1,
  tileSqueeze: 1,
  tileOpacity: 1,
  haloSqueeze: 1,
  haloDim: 1,
  coinOpacity: 0,
  coinScale: INTRO_COIN_POP.from,
  coinFlip: 0,
  coinFloat: 0,
  ringScale: 1,
  ringOpacity: 0,
  sparkleTravel: 0,
  sparkleScale: INTRO_TWEENS.sparkleScale.from,
  sparkleOpacity: 0,
  discOpacity: 0,
  discScale: 1,
  discGold: 1,
  ground: 1,
  cast: 1,
  wash: 0,
};

const VALUE_NAMES = Object.keys(REST) as ValueName[];

/** A3–A6: what lite drops (brief §6.3, "finish the inhale, skip A3–A6"). */
const CHOREOGRAPHY: readonly ValueName[] = [
  "tileSqueeze",
  "tileOpacity",
  "haloSqueeze",
  "haloDim",
  "coinOpacity",
  "coinScale",
  "coinFlip",
  "coinFloat",
  "ringScale",
  "ringOpacity",
  "sparkleTravel",
  "sparkleScale",
  "sparkleOpacity",
  "discOpacity",
  "discScale",
  "discGold",
];

/** Everything drawn on the stage (not the ground, cast wrapper or wash). */
const ELEMENTS: readonly ValueName[] = [
  "tileInhale",
  "haloBloom",
  "footer",
  ...CHOREOGRAPHY,
];

/** Created once per mount (the component holds them in state). */
export function createIntroValues(): IntroValues {
  const values = {} as IntroValues;
  for (const name of VALUE_NAMES) values[name] = makeMutable(REST[name]);
  return values;
}

export function cancelIntroValues(values: IntroValues): void {
  for (const name of VALUE_NAMES) cancelAnimation(values[name]);
}

/**
 * Lite, on the UI thread, from the frame guard: stop A3–A6 where they are and
 * put them back to rest. They are all still at rest (or a frame in) when the
 * guard decides, which it does before the 320 ms squeeze.
 */
export function resetChoreography(values: IntroValues): void {
  "worklet";
  const names = CHOREOGRAPHY;
  for (let index = 0; index < names.length; index += 1) {
    const value = values[names[index]];
    cancelAnimation(value);
    value.value = REST[names[index]];
  }
}

const EASING = {
  out: reanimatedEasing.out,
  in: reanimatedEasing.in,
  standard: reanimatedEasing.standard,
  expIn: Easing.bezier(...INTRO_EXP_IN),
  linear: Easing.linear,
} as const satisfies Record<IntroEasing, unknown>;

/** easeOutSine / easeInOutSine: a sine float without Easing.sin on the UI thread. */
const SINE_OUT = Easing.bezier(0.61, 1, 0.88, 1);
const SINE_IN_OUT = Easing.bezier(0.37, 0, 0.63, 1);

function choreo(ms: number, easing: IntroEasing) {
  return { duration: ms, easing: EASING[easing], reduceMotion: ReduceMotion.System };
}

function dissolve(ms: number, easing: IntroEasing = "standard") {
  return { duration: ms, easing: EASING[easing], reduceMotion: ReduceMotion.Never };
}

const instant = { duration: 0 } as const;

type TrackOptions = {
  /** Ms since the intro started at which this schedule is assigned. */
  origin?: number;
  /** Storyboard value → this shared value's unit. */
  map?: (value: number) => number;
  /** Where `cover` resolves to. */
  cover?: number;
  /**
   * Insert an instant step to a tween's `from` when the value is elsewhere
   * (the ring appears at 0.8 and fades). Off for the zoom, which starts from
   * wherever a hold or an early deadline left things.
   */
  snapFrom?: boolean;
};

/** One value's tweens from the table, as a single UI-thread schedule. */
function track(tweens: readonly IntroTween[], rest: number, options: TrackOptions = {}) {
  const { origin = 0, map = (value: number) => value, cover = 1, snapFrom = true } = options;
  const steps: number[] = [];
  let cursor = origin;
  let current = rest;
  for (const tween of tweens) {
    const delay = Math.max(0, tween.at - cursor);
    const from = map(tween.from);
    const to = map(tween.to === "cover" ? cover : tween.to);
    if (snapFrom && from !== current) {
      steps.push(withDelay(delay, withTiming(from, instant)));
      steps.push(withTiming(to, choreo(tween.ms, tween.easing)));
    } else {
      steps.push(withDelay(delay, withTiming(to, choreo(tween.ms, tween.easing))));
    }
    cursor = tween.at + tween.ms;
    current = to;
  }
  return steps.length === 1 ? steps[0] : withSequence(...steps);
}

/** ±3 dp, one 900 ms sine period, until cancelled. */
function floatLoop() {
  const { amplitudeDp, periodMs } = INTRO_HOLD_FLOAT;
  return withSequence(
    withTiming(-amplitudeDp, {
      duration: periodMs / 4,
      easing: SINE_OUT,
      reduceMotion: ReduceMotion.System,
    }),
    withRepeat(
      withTiming(amplitudeDp, {
        duration: periodMs / 2,
        easing: SINE_IN_OUT,
        reduceMotion: ReduceMotion.System,
      }),
      -1,
      true,
    ),
  );
}

function cancelAll(values: IntroValues, names: readonly ValueName[]) {
  for (const name of names) cancelAnimation(values[name]);
}

/**
 * The director's motion port over one mount's values. `windowDiagonal` is read
 * when the zoom starts, so a rotation before then is honoured.
 */
export function createIntroMotion(
  values: IntroValues,
  windowDiagonal: () => number,
): IntroMotionPort {
  const T = INTRO_TWEENS;
  return {
    play() {
      values.tileInhale.value = track([T.tileInhale], REST.tileInhale);
      values.haloBloom.value = track([T.haloBloomOpacity], REST.haloBloom);
      values.footer.value = track([T.footerOut], REST.footer);
      values.tileSqueeze.value = track([T.tileSqueeze], REST.tileSqueeze, {
        map: (scale) => scale / T.tileSqueeze.from,
      });
      values.tileOpacity.value = track([T.tileOut], REST.tileOpacity);
      values.haloSqueeze.value = track([T.haloSqueezeScale], REST.haloSqueeze);
      values.haloDim.value = track([T.haloSqueezeOpacity, T.haloFade], REST.haloDim);
      values.coinOpacity.value = track([T.coinIn], REST.coinOpacity);
      values.coinScale.value = withDelay(
        INTRO_COIN_POP.at,
        withSpring(INTRO_COIN_POP.to, springConfig(INTRO_COIN_POP.spring)),
      );
      values.coinFlip.value = track([T.coinFlip], REST.coinFlip);
      values.ringScale.value = track([T.ringScale], REST.ringScale);
      values.ringOpacity.value = track([T.ringOpacity], REST.ringOpacity);
      values.sparkleTravel.value = track([T.sparkleTravel], REST.sparkleTravel);
      values.sparkleScale.value = track([T.sparkleScale], REST.sparkleScale);
      values.sparkleOpacity.value = track([T.sparkleIn, T.sparkleOut], REST.sparkleOpacity);
      // Scheduled now, on the UI thread: if the JS thread is late deciding at
      // 900 ms, the coin is already floating, which is exactly the hold.
      values.coinFloat.value = withDelay(INTRO_BEAT_MS.zoom, floatLoop());
    },

    liteReset() {
      resetChoreography(values);
    },

    zoom() {
      const options = {
        origin: INTRO_BEAT_MS.zoom,
        snapFrom: false,
        cover: zoomScale(windowDiagonal()),
      };
      // `snapFrom: false`, so the rest argument is never compared: no JS-thread
      // reads of UI values here.
      cancelAnimation(values.coinFloat);
      values.discOpacity.value = 1;
      values.discScale.value = track([T.discZoom], REST.discScale, options);
      values.coinOpacity.value = track([T.coinOut], REST.coinOpacity, options);
      values.discGold.value = track([T.discGoldOut], REST.discGold, options);
      values.sparkleTravel.value = track([T.sparkleParallax], REST.sparkleTravel, options);
    },

    skipFade() {
      cancelAll(values, ELEMENTS);
      values.cast.value = withTiming(0, dissolve(INTRO_SKIP_FADE_MS));
      values.wash.value = withTiming(1, dissolve(INTRO_SKIP_FADE_MS));
    },

    holdPose() {
      cancelAll(values, ELEMENTS);
      const fade = choreo(INTRO_SKIP_FADE_MS, "standard");
      values.tileOpacity.value = withTiming(0, fade);
      values.footer.value = withTiming(0, fade);
      values.haloDim.value = withTiming(0, fade);
      values.ringOpacity.value = withTiming(0, fade);
      values.sparkleOpacity.value = withTiming(0, fade);
      values.coinOpacity.value = withTiming(1, fade);
      values.coinScale.value = withTiming(INTRO_COIN_POP.to, fade);
      values.coinFlip.value = withTiming(1, fade);
      values.coinFloat.value = floatLoop();
    },

    settle() {
      cancelAll(values, ELEMENTS);
      const fade = choreo(INTRO_SKIP_FADE_MS, "standard");
      for (const name of ELEMENTS) {
        values[name].value = withTiming(REST[name], fade);
      }
      values.cast.value = withTiming(REST.cast, dissolve(INTRO_SKIP_FADE_MS));
      values.wash.value = withTiming(REST.wash, dissolve(INTRO_SKIP_FADE_MS));
    },
  };
}

/**
 * A7, started by the component once the reveal render (host ground gone) has
 * committed. `wash`: the wash is opaque over everything, so the ground and cast
 * go at once and the wash fades. `crossfade`: whatever is on screen fades.
 */
export function startRevealFade(values: IntroValues, style: IntroRevealStyle): void {
  if (style === "wash") {
    cancelAll(values, ELEMENTS);
    // Direct sets land together, in this order, in one UI batch: the wash is
    // opaque in the same frame the ground and cast go, so the destination can
    // never flash through for a frame before the fade starts from 1.
    values.wash.value = 1;
    values.ground.value = 0;
    values.cast.value = 0;
    values.wash.value = withTiming(
      0,
      dissolve(INTRO_TWEENS.wash.ms, INTRO_TWEENS.wash.easing),
    );
    return;
  }
  cancelAll(values, ELEMENTS);
  const fade = dissolve(INTRO_CROSSFADE_MS);
  values.ground.value = withTiming(0, fade);
  values.cast.value = withTiming(0, fade);
  values.wash.value = withTiming(0, fade);
}
