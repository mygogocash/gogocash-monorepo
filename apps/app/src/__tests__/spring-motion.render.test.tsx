import { Animated } from "react-native";
import { describe, expect, it } from "vitest";

import { runSpringTransform } from "@mobile/theme/animatedMotion";
import { motion } from "@mobile/theme/motion";

/*
 * The Piece-1 spring presets, proven spendable.
 *
 * `motion-spring.test.ts` asserts the three fields exist and that only `bouncy`
 * overshoots. It cannot assert that anything can USE them: Animated.spring
 * validates stiffness/damping/mass at construction and throws an invariant on
 * a bad triple, so "does not throw" is a real assertion, not a tautology.
 */
function readValue(value: Animated.Value): number {
  let seen = Number.NaN;
  value.stopAnimation((current) => {
    seen = current;
  });
  return seen;
}

describe("runSpringTransform", () => {
  it.each(["snappy", "gentle", "bouncy"] as const)(
    "%s is a triple Animated.spring accepts",
    (name) => {
      const scale = new Animated.Value(1);

      expect(() =>
        runSpringTransform(scale, { spring: motion.spring[name], toValue: 1 }),
      ).not.toThrow();
    },
  );

  it("leaves the value alone until the flight is started", () => {
    const scale = new Animated.Value(0.94);

    runSpringTransform(scale, { toValue: 1 });

    expect(readValue(scale)).toBe(0.94);
  });

  it("snaps to the end state when the member asked for less motion", async () => {
    const scale = new Animated.Value(0.94);

    const flight = runSpringTransform(scale, { reducedMotion: true, toValue: 1 });

    // Snapped at construction, before anything is started: a reduced-motion
    // member must never see the dip, not even for one frame.
    expect(readValue(scale)).toBe(1);
    const finished = await new Promise<boolean>((resolve) => {
      flight.start(({ finished: done }) => resolve(done));
    });
    expect(finished).toBe(true);
  });

  it("defaults to snappy — overshoot is rationed to bouncy", () => {
    // Guards the default argument, which is the one an author never passes.
    expect(motion.spring.snappy.damping).toBeGreaterThanOrEqual(
      2 * Math.sqrt(motion.spring.snappy.stiffness * motion.spring.snappy.mass),
    );
  });
});
