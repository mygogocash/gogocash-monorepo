import { describe, expect, it } from "vitest";

import {
  LAUNCH_INTRO_HARD_CAP_MS,
  LAUNCH_INTRO_WASH_MS,
  LAUNCH_LITE_FRAME_MS,
} from "@mobile/launch/launchContract";
import {
  INTRO_BEAT_MS,
  INTRO_COIN_POP,
  INTRO_FRAME_GUARD,
  INTRO_HAPTIC_CUES,
  INTRO_SPARKLE_COUNT,
  INTRO_TWEENS,
  INTRO_ZOOM_MS,
  animatedLayersAt,
  flipScaleX,
  frameHealthVerdict,
  highlightSide,
  introPhaseAt,
  medianMs,
  sparkleAngles,
  zoomScale,
} from "@mobile/launch/intro/introTimeline";

/*
 * The section 4.2 storyboard of the splash brief, pinned. IntroLaunch reads
 * every start, duration, value and easing from introTimeline.ts, so these
 * numbers ARE the choreography.
 */

const tweens = Object.values(INTRO_TWEENS);
const end = (tween: { at: number; ms: number }) => tween.at + tween.ms;

describe("intro timeline: budget (brief §4.2, §15 slice 2.1)", () => {
  it("reveals at 1140 ms and unmounts at 1340 ms", () => {
    expect(INTRO_BEAT_MS.reveal).toBe(1140);
    expect(INTRO_BEAT_MS.unmount).toBe(1340);
    expect(INTRO_BEAT_MS.reveal).toBeLessThanOrEqual(1140);
    expect(INTRO_BEAT_MS.unmount).toBeLessThanOrEqual(1340);
  });

  it("zooms through in at most 240 ms, ending exactly at the reveal", () => {
    expect(INTRO_ZOOM_MS).toBeLessThanOrEqual(240);
    expect(INTRO_TWEENS.discZoom.at).toBe(INTRO_BEAT_MS.zoom);
    expect(INTRO_TWEENS.discZoom.ms).toBe(INTRO_ZOOM_MS);
    expect(end(INTRO_TWEENS.discZoom)).toBe(INTRO_BEAT_MS.reveal);
    expect(INTRO_TWEENS.discZoom.easing).toBe("expIn");
  });

  it("fades the wash for LAUNCH_INTRO_WASH_MS from the reveal to the unmount", () => {
    expect(INTRO_TWEENS.wash.at).toBe(INTRO_BEAT_MS.reveal);
    expect(INTRO_TWEENS.wash.ms).toBe(LAUNCH_INTRO_WASH_MS);
    expect(end(INTRO_TWEENS.wash)).toBe(INTRO_BEAT_MS.unmount);
  });

  it("finishes every tween by the unmount, and the unmount is inside the hard cap", () => {
    for (const tween of tweens) {
      expect(end(tween), `${tween.layer} ${tween.property}`).toBeLessThanOrEqual(
        INTRO_BEAT_MS.unmount,
      );
    }
    expect(INTRO_BEAT_MS.unmount).toBeLessThan(LAUNCH_INTRO_HARD_CAP_MS);
    // Worst allowed decision (700 ms) still lands inside the cap (brief §4.2).
    expect(700 + INTRO_BEAT_MS.unmount).toBeLessThanOrEqual(LAUNCH_INTRO_HARD_CAP_MS);
  });
});

describe("intro timeline: the storyboard beats", () => {
  it("A1 inhale: tile 1.00 → 1.06 and halo bloom over 0–240 ms, footer out over 0–160 ms", () => {
    expect(INTRO_TWEENS.tileInhale).toMatchObject({ from: 1, to: 1.06, at: 0, ms: 240, easing: "out" });
    expect(INTRO_TWEENS.haloBloomOpacity).toMatchObject({ from: 0, to: 1, at: 0, ms: 240, easing: "out" });
    expect(INTRO_TWEENS.haloBloomScale).toMatchObject({ from: 0.7, to: 1, at: 0, ms: 240, easing: "out" });
    expect(INTRO_TWEENS.footerOut).toMatchObject({ from: 1, to: 0, at: 0, ms: 160, easing: "standard" });
  });

  it("A1's halo opacity and scale share one timing, so one value can drive both", () => {
    const { haloBloomOpacity: opacity, haloBloomScale: scale } = INTRO_TWEENS;
    expect([opacity.at, opacity.ms, opacity.easing]).toEqual([scale.at, scale.ms, scale.easing]);
  });

  it("A2 is stillness: nothing starts between 240 and 320 ms", () => {
    expect(INTRO_BEAT_MS.stillness).toBe(240);
    expect(INTRO_BEAT_MS.squeeze).toBe(320);
    expect(tweens.filter((tween) => tween.at > 240 && tween.at < 320)).toEqual([]);
  });

  it("A3 squeeze: tile 1.06 → 0.40 (in) over 320–500, tile becomes the coin over 440–500", () => {
    expect(INTRO_TWEENS.tileSqueeze).toMatchObject({ from: 1.06, to: 0.4, at: 320, ms: 180, easing: "in" });
    expect(INTRO_TWEENS.haloSqueezeScale).toMatchObject({ from: 1, to: 0.55, at: 320, ms: 180, easing: "in" });
    expect(INTRO_TWEENS.haloSqueezeOpacity).toMatchObject({ from: 1, to: 0.6, at: 320, ms: 180, easing: "in" });
    expect(INTRO_TWEENS.tileOut).toMatchObject({ from: 1, to: 0, at: 440, ms: 60, easing: "linear" });
    expect(INTRO_TWEENS.coinIn).toMatchObject({ from: 0, to: 1, at: 440, ms: 60, easing: "linear" });
    // The coin appears at the size the tile squeezed to.
    expect(INTRO_COIN_POP.from).toBe(INTRO_TWEENS.tileSqueeze.to);
  });

  it("A4 flip: scaleX 1 → 0 → 1 over 500–720, the highlight switching sides at 610", () => {
    expect(INTRO_TWEENS.coinFlip).toMatchObject({ at: 500, ms: 220, easing: "standard" });
    expect(INTRO_TWEENS.coinFlip.at + INTRO_TWEENS.coinFlip.ms / 2).toBe(INTRO_BEAT_MS.flipMidpoint);
    expect(flipScaleX(0)).toBe(1);
    expect(flipScaleX(0.5)).toBeLessThan(0.02);
    expect(flipScaleX(1)).toBeCloseTo(1, 6);
    expect(highlightSide(0.49)).toBe(1);
    expect(highlightSide(0.5)).toBe(-1);
    expect(highlightSide(1)).toBe(-1);
  });

  it("A4 pop: coin 0.40 → 0.66 on the bouncy spring from 500", () => {
    expect(INTRO_COIN_POP).toMatchObject({ from: 0.4, to: 0.66, at: 500, spring: "bouncy" });
  });

  it("A5 burst at 720: ring 1.0 → 2.6 and 0.8 → 0 over 240 ms, sparkles out 72 dp in 180 ms", () => {
    expect(INTRO_BEAT_MS.burst).toBe(720);
    expect(INTRO_TWEENS.ringScale).toMatchObject({ from: 1, to: 2.6, at: 720, ms: 240, easing: "out" });
    expect(INTRO_TWEENS.ringOpacity).toMatchObject({ from: 0.8, to: 0, at: 720, ms: 240, easing: "out" });
    expect(INTRO_TWEENS.sparkleTravel).toMatchObject({ from: 0, to: 72, at: 720, ms: 180, easing: "out" });
    expect(INTRO_TWEENS.sparkleScale).toMatchObject({ from: 0.4, to: 1, at: 720, ms: 180, easing: "out" });
    expect(INTRO_TWEENS.sparkleIn).toMatchObject({ from: 0, to: 1, at: 720, ms: 60 });
    expect(INTRO_TWEENS.sparkleOut).toMatchObject({ from: 1, to: 0, at: 840, ms: 60 });
    expect(INTRO_TWEENS.haloFade).toMatchObject({ from: 0.6, to: 0, at: 720, ms: 180, easing: "standard" });
  });

  it("A5 fires eight sparkles at 22.5° + k·45°", () => {
    expect(INTRO_SPARKLE_COUNT).toBe(8);
    expect(sparkleAngles()).toEqual([22.5, 67.5, 112.5, 157.5, 202.5, 247.5, 292.5, 337.5]);
  });

  it("A6 zoom: coin hands over by 980, gold lightens over 960–1140, sparkles fly on to 1.8×", () => {
    expect(INTRO_TWEENS.coinOut).toMatchObject({ from: 1, to: 0, at: 900, ms: 80, easing: "linear" });
    expect(INTRO_TWEENS.discGoldOut).toMatchObject({ from: 1, to: 0, at: 960, easing: "standard" });
    expect(end(INTRO_TWEENS.discGoldOut)).toBe(INTRO_BEAT_MS.reveal);
    expect(INTRO_TWEENS.sparkleParallax).toMatchObject({ from: 72, at: 900, easing: "in" });
    expect(INTRO_TWEENS.sparkleParallax.to).toBeCloseTo(72 * 1.8, 6);
    expect(end(INTRO_TWEENS.sparkleParallax)).toBe(1060);
  });

  it("zoom scale S = 1.1 × diagonal / 60 (about 19 on a 430×932 phone, 31 on a 12.9-inch iPad)", () => {
    expect(zoomScale(Math.hypot(430, 932))).toBeCloseTo(18.8, 1);
    expect(zoomScale(Math.hypot(1024, 1366))).toBeCloseTo(31.3, 1);
    // The 60 dp disc then covers the window from the centre with room to spare.
    const diagonal = Math.hypot(430, 932);
    expect((60 * zoomScale(diagonal)) / 2).toBeGreaterThan(diagonal / 2);
  });
});

describe("intro timeline: one haptic cue", () => {
  it("has exactly one cue, the Light launchIntro moment at the 720 ms burst", () => {
    expect(INTRO_HAPTIC_CUES).toEqual([{ at: 720, moment: "launchIntro" }]);
    expect(INTRO_HAPTIC_CUES[0].at).toBe(INTRO_BEAT_MS.burst);
  });
});

describe("intro timeline: performance guardrails (brief §11)", () => {
  it("animates only transform and opacity", () => {
    const allowed = new Set(["opacity", "scale", "scaleX", "translate"]);
    for (const tween of tweens) {
      expect(allowed.has(tween.property), `${tween.layer} ${tween.property}`).toBe(true);
    }
  });

  it("never has more than 12 layers animating at once (peak is the burst)", () => {
    let peak = 0;
    for (let t = 0; t <= INTRO_BEAT_MS.unmount; t += 5) {
      peak = Math.max(peak, animatedLayersAt(t));
    }
    expect(peak).toBeLessThanOrEqual(12);
    // coin, halo, ring and eight sparkles
    expect(animatedLayersAt(730)).toBe(11);
  });
});

describe("intro timeline: skip phases (analytics)", () => {
  it.each([
    [0, "inhale"],
    [239, "inhale"],
    [300, "inhale"],
    [320, "squeeze"],
    [499, "squeeze"],
    [500, "flip"],
    [719, "flip"],
    [720, "burst"],
    [899, "burst"],
    [900, "zoom"],
    [1500, "zoom"],
  ] as const)("%d ms is %s", (elapsed, phase) => {
    expect(introPhaseAt(elapsed)).toBe(phase);
  });
});

describe("intro timeline: frame-health guard (brief §6.3)", () => {
  it("uses the contract's 22 ms threshold over the first 10 frames of the inhale", () => {
    expect(INTRO_FRAME_GUARD).toEqual({
      samples: 10,
      thresholdMs: LAUNCH_LITE_FRAME_MS,
      windowMs: INTRO_BEAT_MS.stillness,
    });
  });

  it("medianMs takes the middle of an odd list and the mean of the middle pair of an even one", () => {
    expect(medianMs([30, 10, 20])).toBe(20);
    expect(medianMs([16, 40, 17, 18])).toBe(17.5);
    expect(medianMs([])).toBe(0);
  });

  it("is pending until it has 10 deltas, inside the inhale window", () => {
    expect(frameHealthVerdict([], 0)).toBe("pending");
    expect(frameHealthVerdict([16.7, 16.7, 16.7], 50)).toBe("pending");
  });

  it("stays full at 60 fps and at exactly 22 ms", () => {
    expect(frameHealthVerdict(Array(10).fill(16.7), 167)).toBe("healthy");
    expect(frameHealthVerdict(Array(10).fill(22), 220)).toBe("healthy");
  });

  it("goes lite when the median delta is above 22 ms", () => {
    expect(frameHealthVerdict(Array(10).fill(23), 230)).toBe("lite");
    // One long startup frame does not decide it; the median does.
    expect(frameHealthVerdict([120, ...Array(9).fill(16.7)], 270)).toBe("healthy");
    expect(frameHealthVerdict([16, 16, 16, 16, 30, 30, 30, 30, 30, 30], 250)).toBe("lite");
  });

  it("judges on the frames it has when the inhale ends before 10 arrive (that alone means slow frames)", () => {
    expect(frameHealthVerdict([40, 40, 40, 40, 40, 40], 240)).toBe("lite");
    expect(frameHealthVerdict([16, 16, 16], 240)).toBe("healthy");
  });
});
