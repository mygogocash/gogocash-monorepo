import { describe, expect, it } from "vitest";

import { motionPressPlan } from "@mobile/theme/motionPressModel";

// The menu-bar feel (founder picked option B, 2026-10-23): the press lands on
// the micro duration, the release rides the press spring, the tint crossfades
// on the base duration. Reduce Motion snaps all three.
describe("motionPressPlan", () => {
  it("motionPressPlan > given an ordinary control > then it presses in fast, springs back and crossfades its tint", () => {
    expect(motionPressPlan({ disabled: false, pressScale: 0.97, reducedMotion: false })).toEqual({
      inMs: 90,
      release: "press",
      scale: 0.97,
      tintMs: 220,
    });
  });

  it("motionPressPlan > given a tile's deeper press > then the scale follows the caller", () => {
    expect(motionPressPlan({ disabled: false, pressScale: 0.94, reducedMotion: false }).scale).toBe(0.94);
  });

  it("motionPressPlan > given Reduce Motion > then nothing moves and the tint swaps at once", () => {
    expect(motionPressPlan({ disabled: false, pressScale: 0.97, reducedMotion: true })).toEqual({
      inMs: 0,
      release: null,
      scale: 1,
      tintMs: 0,
    });
  });

  it("motionPressPlan > given a disabled control > then it does not shrink but keeps the tint timing", () => {
    const plan = motionPressPlan({ disabled: true, pressScale: 0.97, reducedMotion: false });
    expect(plan.scale).toBe(1);
    expect(plan.tintMs).toBe(220);
  });
});
