import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { spring, type Transition, type Variant } from "motion/react";
import { describe, expect, it } from "vitest";

import {
  APP_SPRING,
  DURATION_MS,
  EASING,
  KIT_SPRING,
  bezierOvershoot,
  bounceForOvershoot,
  cubicBezier,
  surfaceMotion,
  type SurfaceKind,
} from "./motionTokens";

/**
 * The kit's motion for the `motion` library (#5709 M2): the M1 tokens read as
 * numbers, the spring derived from them, and the moves each surface makes.
 * The tokens stay the one source: these values equal tokens.json (both
 * copies) and the ggc block of globals.css, so a hand edit on any side fails.
 */

type Named = { name: string; value: string };
type TokenFile = { motion: { tokens: Named[] } };

const adminRoot = resolve(__dirname, "../../..");
const repoRoot = resolve(adminRoot, "../..");
const tokenFiles = [
  "docs/design/admin-redesign/canvas/project/ds/ggcadmin/tokens.json",
  "docs/design/admin-redesign/guide/tokens.json",
].map((path) => ({
  path,
  tokens: Object.fromEntries(
    (
      JSON.parse(readFileSync(resolve(repoRoot, path), "utf8")) as TokenFile
    ).motion.tokens.map((t) => [t.name, t.value]),
  ),
}));
const globals = readFileSync(resolve(adminRoot, "src/app/globals.css"), "utf8");
const cssVar = (name: string) => {
  const m = new RegExp(`--${name}:\\s*([^;]+);`).exec(globals);
  if (!m) throw new Error(`globals.css has no --${name}`);
  return m[1].trim();
};
/** One spelling: single spaces, `0.10` as `0.1`. */
// Prettier may wrap a long curve over several lines in globals.css.
const norm = (value: string) =>
  value
    .replace(/\s+/g, " ")
    .replace(/\( | \)/g, (m) => m.trim())
    .replace(/\d*\.\d+/g, (n) => String(Number(n)));

const KINDS: SurfaceKind[] = [
  "panel",
  "scrim",
  "dialog",
  "sheet-up",
  "sheet-side",
];

/** The values a variant moves, without its transition. */
const moved = (variant: Variant | undefined) => {
  const { transition: _, ...values } = (variant ?? {}) as Record<
    string,
    unknown
  >;
  return values;
};
const transitionOf = (variant: Variant | undefined) =>
  (variant as { transition?: Transition } | undefined)?.transition;

describe("the motion tokens as numbers", () => {
  it.each(Object.entries(DURATION_MS))(
    "given duration-%s > then it is the tokens' and globals.css's value",
    (name, value) => {
      for (const file of tokenFiles) {
        expect(file.tokens[`duration-${name}`], file.path).toBe(`${value}ms`);
      }
      expect(cssVar(`duration-ggc-${name}`)).toBe(`${value}ms`);
    },
  );

  it.each(Object.entries(EASING))(
    "given ease-%s > then it is the tokens' and globals.css's curve",
    (name, value) => {
      for (const file of tokenFiles) {
        expect(norm(file.tokens[`ease-${name}`]), file.path).toBe(norm(value));
      }
      expect(norm(cssVar(`easing-ggc-${name}`))).toBe(norm(value));
    },
  );

  it("given the token files > then no motion token is left out here", () => {
    for (const file of tokenFiles) {
      expect(Object.keys(file.tokens).sort(), file.path).toEqual(
        [
          ...Object.keys(DURATION_MS).map((n) => `duration-${n}`),
          ...Object.keys(EASING).map((n) => `ease-${n}`),
        ].sort(),
      );
    }
  });

  it("given a CSS cubic-bezier > then its four numbers, and anything else is refused", () => {
    expect(cubicBezier("cubic-bezier(0.05, 0.7, 0.1, 1)")).toEqual([
      0.05, 0.7, 0.1, 1,
    ]);
    expect(cubicBezier("cubic-bezier(.34,1.3,.64,1)")).toEqual([
      0.34, 1.3, 0.64, 1,
    ]);
    expect(() => cubicBezier("ease-out")).toThrow(/cubic-bezier/);
  });

  it("given a curve > then its overshoot is how far past the end it goes, 0 for one that never does", () => {
    expect(bezierOvershoot(cubicBezier(EASING.spring))).toBeCloseTo(0.0299, 3);
    expect(bezierOvershoot(cubicBezier(EASING.enter))).toBe(0);
    expect(bezierOvershoot(cubicBezier(EASING.exit))).toBe(0);
  });
});

describe("the kit spring", () => {
  /** The highest a spring from 0 to 1 goes, sampled every millisecond. */
  function springPeak(transition: { visualDuration: number; bounce: number }) {
    const generator = spring({ keyframes: [0, 1], ...transition });
    let peak = 0;
    for (let t = 0; t <= 2000; t += 1) {
      const { value, done } = generator.next(t);
      peak = Math.max(peak, value);
      if (done) break;
    }
    return peak;
  }

  it("given the spring > then it lands in duration-medium, the time panels, dialogs and sheets take", () => {
    expect(KIT_SPRING.type).toBe("spring");
    expect(KIT_SPRING.visualDuration).toBe(DURATION_MS.medium / 1000);
  });

  it("given the spring > then it passes the end by as much as the ease-spring token does (about 3%), then settles", () => {
    const tokenOvershoot = bezierOvershoot(cubicBezier(EASING.spring));
    expect(springPeak(KIT_SPRING) - 1).toBeCloseTo(tokenOvershoot, 3);
    const generator = spring({ keyframes: [0, 1], ...KIT_SPRING });
    expect(generator.next(3000).value).toBeCloseTo(1, 3);
  });

  it("given an overshoot > then the bounce that gives it, 0 for none", () => {
    expect(bounceForOvershoot(0)).toBe(0);
    for (const overshoot of [0.01, 0.03, 0.1]) {
      const bounce = bounceForOvershoot(overshoot);
      expect(bounce).toBeGreaterThan(0);
      expect(bounce).toBeLessThan(1);
      expect(springPeak({ visualDuration: 0.28, bounce }) - 1).toBeCloseTo(
        overshoot,
        3,
      );
    }
  });
});

describe("what each surface does", () => {
  const EXIT = cubicBezier(EASING.exit);

  it.each([
    ["panel", { x: "100%" }, { x: 0 }],
    ["scrim", { opacity: 0 }, { opacity: 1 }],
    [
      "dialog",
      { scale: 0.96, opacity: 0, y: "6%" },
      { scale: 1, opacity: 1, y: 0 },
    ],
    ["sheet-up", { y: "100%" }, { y: 0 }],
    ["sheet-side", { x: "-100%" }, { x: 0 }],
  ] as const)(
    "given the %s > then it moves from %o to %o",
    (kind, hidden, shown) => {
      const variants = surfaceMotion(kind, false);
      expect(moved(variants.hidden)).toEqual(hidden);
      expect(moved(variants.shown)).toEqual(shown);
    },
  );

  // Owner's pick of 14 Nov 2026, "Like the app": the customer app's own feel.
  it.each(["panel", "sheet-up", "sheet-side"] as const)(
    "given the %s arriving > then it glides in on the app's sheet spring",
    (kind) => {
      expect(transitionOf(surfaceMotion(kind, false).shown)).toEqual(
        APP_SPRING.sheet,
      );
    },
  );

  it("given the scrim arriving > then it dims on duration-glide and ease-glide", () => {
    expect(transitionOf(surfaceMotion("scrim", false).shown)).toEqual({
      duration: DURATION_MS.glide / 1000,
      ease: cubicBezier(EASING.glide),
    });
  });

  it("given a dialog arriving > then it rises gently from 96% on the app's gentle spring", () => {
    expect(transitionOf(surfaceMotion("dialog", false).shown)).toEqual(
      APP_SPRING.gentle,
    );
  });

  it("given the app's springs > then they are the customer app's own numbers (apps/app/src/theme/motion.ts)", () => {
    const appMotion = readFileSync(
      resolve(repoRoot, "apps/app/src/theme/motion.ts"),
      "utf8",
    );
    for (const name of ["sheet", "gentle"] as const) {
      const m = new RegExp(
        `\\b${name}: \\{ damping: (\\d+), stiffness: (\\d+), mass: ([\\d.]+) \\}`,
      ).exec(appMotion);
      expect(m, name).not.toBeNull();
      expect(APP_SPRING[name]).toEqual({
        type: "spring",
        damping: Number(m![1]),
        stiffness: Number(m![2]),
        mass: Number(m![3]),
      });
    }
  });

  it("given the app's timings > then the press, glide and fold tokens are the app's numbers", () => {
    expect(DURATION_MS.press).toBe(90);
    expect(DURATION_MS.glide).toBe(220);
    expect(DURATION_MS.fold).toBe(300);
    expect(norm(EASING.glide)).toBe(norm("cubic-bezier(0.16, 1, 0.3, 1)"));
  });

  it.each(KINDS)(
    "given the %s leaving > then ease-exit, never slower than its arrival",
    (kind) => {
      const exit = transitionOf(surfaceMotion(kind, false).hidden) as {
        duration: number;
        ease: unknown;
      };
      expect(exit.ease).toEqual(EXIT);
      expect(exit.duration).toBe(DURATION_MS.small / 1000);
      expect(exit.duration).toBeLessThanOrEqual(DURATION_MS.medium / 1000);
    },
  );

  it.each(KINDS)(
    "given the %s > then it moves transform and opacity only, never layout",
    (kind) => {
      for (const reduced of [false, true]) {
        const variants = surfaceMotion(kind, reduced);
        for (const variant of [variants.hidden, variants.shown]) {
          for (const key of Object.keys(moved(variant))) {
            expect(["x", "y", "scale", "opacity"]).toContain(key);
          }
        }
      }
    },
  );

  it.each(KINDS)(
    "given reduced motion and the %s > then a fade only: no movement, duration-micro on a straight line",
    (kind) => {
      const variants = surfaceMotion(kind, true);
      for (const variant of [variants.hidden, variants.shown]) {
        for (const key of Object.keys(moved(variant))) {
          expect(key).toBe("opacity");
        }
        expect(transitionOf(variant)).toEqual({
          duration: DURATION_MS.micro / 1000,
          ease: "linear",
        });
      }
    },
  );

  it("given reduced motion > then the panel and the scrim still fade, so something shows the change", () => {
    for (const kind of ["panel", "scrim"] as const) {
      const variants = surfaceMotion(kind, true);
      expect(moved(variants.hidden)).toEqual({ opacity: 0 });
      expect(moved(variants.shown)).toEqual({ opacity: 1 });
    }
  });
});
