import type { Transition, Variants } from "motion/react";

/**
 * The kit's motion tokens for the `motion` library (#5709 M2). They are the M1
 * tokens (tokens.json's `motion` group, the `--duration-ggc-*` and
 * `--easing-ggc-*` variables in globals.css) read as numbers, never values of
 * their own: motionTokens.test.ts fails if either side changes alone. To tune
 * the feel, change tokens.json (both copies), globals.css and this file
 * together.
 */

/** A CSS cubic-bezier's four numbers: x1, y1, x2, y2. */
export type Bezier = readonly [number, number, number, number];

/** tokens.json's durations, in milliseconds. */
export const DURATION_MS = {
  micro: 120,
  small: 200,
  medium: 280,
  page: 360,
} as const;

/** tokens.json's curves, as CSS writes them. */
export const EASING = {
  enter: "cubic-bezier(0.05, 0.7, 0.1, 1)",
  exit: "cubic-bezier(0.3, 0, 1, 1)",
  spring: "cubic-bezier(0.34, 1.3, 0.64, 1)",
} as const;

/** A CSS `cubic-bezier(…)` as its four numbers, for motion's `ease`. */
export function cubicBezier(css: string): Bezier {
  const m =
    /^cubic-bezier\(\s*([\d.-]+)\s*,\s*([\d.-]+)\s*,\s*([\d.-]+)\s*,\s*([\d.-]+)\s*\)$/.exec(
      css.trim(),
    );
  if (!m) throw new Error(`not a CSS cubic-bezier: ${css}`);
  return [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
}

/**
 * How far past its end a curve goes, as a share of the move: about 0.03 for
 * `ease-spring`, 0 for a curve that never passes the end. Read off the curve's
 * progress, sampled finely enough for three decimals.
 */
export function bezierOvershoot([, y1, , y2]: Bezier): number {
  let peak = 1;
  for (let i = 0; i <= 1000; i += 1) {
    const t = i / 1000;
    const y = 3 * (1 - t) ** 2 * t * y1 + 3 * (1 - t) * t ** 2 * y2 + t ** 3;
    peak = Math.max(peak, y);
  }
  return peak - 1;
}

/**
 * The spring `bounce` that passes the end by `overshoot`. motion turns a
 * bounce into a damping ratio of 1 - bounce, and a spring let go from rest
 * with damping ratio z passes its end by exp(-z * pi / sqrt(1 - z^2)).
 */
export function bounceForOvershoot(overshoot: number): number {
  if (overshoot <= 0) return 0;
  const decay = -Math.log(overshoot) / Math.PI;
  const dampingRatio = decay / Math.sqrt(1 + decay * decay);
  return 1 - dampingRatio;
}

/**
 * The kit's spring: it lands in `duration-medium` and passes the end by as
 * much as the `ease-spring` curve does (about 3%), then settles. A dialog's
 * scale rides it, and the dock indicator rides it from M3. List rows ride it
 * from M4. The spring's visual duration stays `duration-medium`; retuning it
 * would change the dialog.
 */
export const KIT_SPRING = {
  type: "spring",
  visualDuration: DURATION_MS.medium / 1000,
  bounce: bounceForOvershoot(bezierOvershoot(cubicBezier(EASING.spring))),
} as const;

/** Arriving: `duration-medium` on `ease-enter`. */
const ENTER: Transition = {
  duration: DURATION_MS.medium / 1000,
  ease: cubicBezier(EASING.enter),
};

/** Leaving: `duration-small` on `ease-exit`, quicker than the arrival. */
const EXIT: Transition = {
  duration: DURATION_MS.small / 1000,
  ease: cubicBezier(EASING.exit),
};

/** Reduced motion: `duration-micro` on a straight line, as M1's utilities do. */
const REDUCED: Transition = {
  duration: DURATION_MS.micro / 1000,
  ease: "linear",
};

/**
 * The surfaces M2 moves. A sheet rises on a phone (`sheet-up`) and slides in
 * from its start edge from 768px (`sheet-side`), where it is a side sheet.
 */
export type SurfaceKind =
  "panel" | "scrim" | "dialog" | "sheet-up" | "sheet-side";

/** Where each surface comes from, and leaves to. */
const AWAY: Record<SurfaceKind, Record<string, number | string>> = {
  // From its right edge, fading as it slides.
  panel: { x: "100%", opacity: 0 },
  // The scrim's fade carries the dialog or sheet on it, so they fade too.
  scrim: { opacity: 0 },
  dialog: { scale: 0.98 },
  "sheet-up": { y: "100%" },
  "sheet-side": { x: "-100%" },
};

/** Where each surface rests. */
const HOME: Record<SurfaceKind, Record<string, number>> = {
  panel: { x: 0, opacity: 1 },
  scrim: { opacity: 1 },
  dialog: { scale: 1 },
  "sheet-up": { y: 0 },
  "sheet-side": { x: 0 },
};

/** Only what fades: the opacity of a part, never its place or size. */
const fadeOnly = (values: Record<string, number | string>) =>
  "opacity" in values ? { opacity: values.opacity } : {};

/**
 * A surface's two variants for motion: `hidden`, where it comes from and
 * leaves to (with the exit transition), and `shown`, where it rests (with the
 * enter transition). Only transform and opacity move. With `reduced` nothing
 * moves: a part with an opacity fades on `duration-micro`, linear, and the
 * rest is simply there.
 */
export function surfaceMotion(kind: SurfaceKind, reduced: boolean): Variants {
  return reduced ? reducedVariants(kind) : fullVariants(kind);
}

/**
 * The props an `m` part takes to arrive, rest and leave as `kind`: it starts
 * hidden, moves to shown, and leaves hidden when an AnimatePresence around it
 * lets it go.
 */
export function surfaceMotionProps(kind: SurfaceKind, reduced: boolean) {
  return {
    variants: surfaceMotion(kind, reduced),
    initial: "hidden",
    animate: "shown",
    exit: "hidden",
  } as const;
}

function reducedVariants(kind: SurfaceKind): Variants {
  return {
    hidden: { ...fadeOnly(AWAY[kind]), transition: REDUCED },
    shown: { ...fadeOnly(HOME[kind]), transition: REDUCED },
  };
}

function fullVariants(kind: SurfaceKind): Variants {
  return {
    hidden: { ...AWAY[kind], transition: EXIT },
    shown: {
      ...HOME[kind],
      transition: kind === "dialog" ? KIT_SPRING : ENTER,
    },
  };
}
