import { motion } from "@mobile/theme/motion";

/*
 * A figure that counts to its new value instead of jumping (owner ask,
 * 2026-10-18: "when points update or change please add animation to it").
 * Pure numbers here; `useCountUp` drives them frame by frame.
 */

/** A +10 ticks over quickly; 0 → 1,250 takes its time. Never longer than this. */
export const COUNT_UP_MIN_MS = 600;
export const COUNT_UP_MAX_MS = 900;

/**
 * Paint at most every other 60 Hz frame. Digits read just as smooth at ~30
 * steps a second, and the JS thread does half the renders.
 */
export const COUNT_UP_PAINT_MS = 32;

/** How long a count from one figure to another runs: 0 when nothing changed, longer for bigger jumps. */
export function countUpDurationMs(from: number, to: number): number {
  const delta = Math.abs(to - from);
  if (!Number.isFinite(delta) || delta === 0) return 0;
  const ms = COUNT_UP_MIN_MS + 100 * Math.log10(delta);
  return Math.round(Math.min(COUNT_UP_MAX_MS, Math.max(COUNT_UP_MIN_MS, ms)));
}

/**
 * How long a count runs when the caller picks the length (a chip-set Withdraw
 * amount, founder option B, 2026-10-23): still 0 when nothing changed, else the
 * caller's duration, or the points figures' own length when none is given.
 */
export function countUpDurationFor(from: number, to: number, durationMs?: number): number {
  const natural = countUpDurationMs(from, to);
  if (natural === 0) return 0;
  return durationMs ?? natural;
}

/**
 * The whole number shown `elapsedMs` into a count: the motion tokens' ease-out
 * (fast, then settling), exactly `to` at the end, counting down as readily as up.
 */
export function countUpValueAt(from: number, to: number, elapsedMs: number, durationMs: number): number {
  if (durationMs <= 0 || elapsedMs >= durationMs) return to;
  if (elapsedMs <= 0) return from;
  return Math.round(from + (to - from) * motion.easing.out(elapsedMs / durationMs));
}

/** Every step of a count reads like the app's points figures: whole and grouped ("1,250"). */
export function formatCountUp(value: number): string {
  return Math.round(value).toLocaleString("en-US");
}

/** "+N" is worth showing only when a figure the member already saw went up — never on first sight. */
export function countUpGain(from: number | null, to: number): number | null {
  return from !== null && to > from ? to - from : null;
}
