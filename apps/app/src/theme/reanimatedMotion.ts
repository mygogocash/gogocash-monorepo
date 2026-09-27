import { Easing, ReduceMotion } from "react-native-reanimated";

import { motion } from "@mobile/theme/motion";

/*
 * Reanimated twins of the `motion` tokens.
 *
 * `motion.easing.*` is a plain-JS bezier: right for RN Animated and CSS, but not
 * a worklet, so Reanimated cannot run it on the UI thread. These are built from
 * the SAME control points so the two animation systems cannot drift apart.
 *
 * Every config carries `reduceMotion: ReduceMotion.System` as a safety net; the
 * choreography itself still branches on useReducedMotion (skip loops, snap
 * spatial moves) — see docs/superpowers/plans/2026-09-26-gogocash-2.0-gojek-design-system.md.
 */
export const reanimatedEasing = {
  out: Easing.bezier(0.16, 1, 0.3, 1),
  standard: Easing.bezier(0.4, 0, 0.2, 1),
  in: Easing.bezier(0.4, 0, 1, 1),
} as const;

type SpringName = keyof typeof motion.spring;

export function springConfig(name: SpringName) {
  return { ...motion.spring[name], reduceMotion: ReduceMotion.System };
}

export function timingConfig(
  duration: number,
  easing: keyof typeof reanimatedEasing = "out",
) {
  return {
    duration,
    easing: reanimatedEasing[easing],
    reduceMotion: ReduceMotion.System,
  };
}
