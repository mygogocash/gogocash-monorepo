import { describe, expect, it } from "vitest";

import { motion } from "@mobile/theme/motion";

/*
 * `motion.easing.spring` is a cubic-bezier — right for CSS and `Animated`, and
 * unusable by reanimated's `withSpring`, which takes physics. A bezier cannot
 * express damping. Without a token every author invents their own numbers and
 * nothing in the app feels related to anything else.
 */
describe("motion.spring", () => {
  it.each(["snappy", "gentle", "bouncy"] as const)(
    "%s carries the three fields withSpring reads",
    (name) => {
      const spring = motion.spring[name];
      expect(typeof spring.damping).toBe("number");
      expect(typeof spring.stiffness).toBe("number");
      expect(typeof spring.mass).toBe("number");
    },
  );

  it("keeps the bezier easings untouched for the web and Animated paths", () => {
    // Additive: `MotionPressable` and every CSS transition still read these.
    expect(typeof motion.easing.spring).toBe("function");
    expect(motion.cssTransition.property).toBe("transform, opacity");
  });

  it("only bouncy overshoots", () => {
    /*
     * Overshoot on an ordinary control is the clearest tell of an app imitating
     * premium rather than being it. Under-damped means damping below the
     * critical point for its stiffness — 2*sqrt(k*m).
     */
    const critical = (s: { stiffness: number; mass: number }) =>
      2 * Math.sqrt(s.stiffness * s.mass);
    expect(motion.spring.snappy.damping).toBeGreaterThanOrEqual(
      critical(motion.spring.snappy),
    );
    expect(motion.spring.gentle.damping).toBeGreaterThanOrEqual(
      critical(motion.spring.gentle),
    );
    expect(motion.spring.bouncy.damping).toBeLessThan(
      critical(motion.spring.bouncy),
    );
    for (const name of ["press", "indicator", "sheet"] as const) {
      expect(motion.spring[name].damping).toBeGreaterThanOrEqual(
        critical(motion.spring[name]),
      );
    }
  });
});
