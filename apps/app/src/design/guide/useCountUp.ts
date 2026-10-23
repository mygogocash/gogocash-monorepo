import { useEffect, useRef, useState } from "react";
import { useSharedValue, withTiming, type SharedValue } from "react-native-reanimated";

import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { timingConfig } from "@mobile/theme/reanimatedMotion";

import { COUNT_UP_MAX_MS, COUNT_UP_PAINT_MS, countUpDurationFor, countUpGain, countUpValueAt } from "./countUpModel";

/**
 * The last value each remembered figure showed, for this app session. A figure
 * that unmounts (a Quest tab switch) and comes back starts where it was, so it
 * only moves when the number really changed.
 */
const lastShown = new Map<string, number>();

const now = () => globalThis.performance?.now?.() ?? Date.now();

export type CountUpGain = { amount: number; id: number };
export type CountUp = {
  /** The whole number to show this frame. */
  value: number;
  /** The latest rise from a figure the member already saw (`id` changes each time), or null. */
  gain: CountUpGain | null;
};

/**
 * A number that counts to `target` instead of jumping: ease-out over 600–900 ms,
 * from 0 the first time (or from `memoryKey`'s last value), from wherever it is
 * when the target moves mid-count. Reduce Motion shows the target at once.
 * A `null` target means "not known yet" (still loading): the figure holds, and
 * the first real value counts in without a "+N", as on first sight.
 *
 * Text cannot ride the native driver, so the count runs on frames from JS —
 * bounded (under a second, only when the value changes) and throttled to
 * ~30 paints a second (`paintMs` for a short count that needs every frame);
 * nothing runs while the number sits still. `instant` shows each new target at
 * once, as Reduce Motion does: a figure the member is typing never counts, and
 * the next count starts from what they typed.
 */
export function useCountUp(
  target: number | null,
  options: { durationMs?: number; instant?: boolean; memoryKey?: string; paintMs?: number } = {},
): CountUp {
  const { durationMs: chosenMs, instant = false, memoryKey, paintMs = COUNT_UP_PAINT_MS } = options;
  const reducedMotion = useReducedMotion();
  const [initial] = useState(() => (memoryKey === undefined ? undefined : lastShown.get(memoryKey)));
  const [shown, setShown] = useState(initial ?? 0);
  const [gain, setGain] = useState<CountUpGain | null>(null);
  const shownRef = useRef(initial ?? 0);
  /** The last value the count settled on — what the member has seen; null before the first. */
  const seenRef = useRef<number | null>(initial ?? null);

  useEffect(() => {
    if (target === null) return;
    const show = (value: number) => {
      shownRef.current = value;
      setShown(value);
    };
    const settle = () => {
      show(target);
      seenRef.current = target;
      if (memoryKey !== undefined) lastShown.set(memoryKey, target);
    };
    const from = shownRef.current;
    const durationMs = countUpDurationFor(from, target, chosenMs);
    if (reducedMotion || instant || durationMs === 0) {
      settle();
      return;
    }
    const rise = countUpGain(seenRef.current, target);
    if (rise !== null) setGain((last) => ({ amount: rise, id: (last?.id ?? 0) + 1 }));
    const startedAt = now();
    let paintedAt = Number.NEGATIVE_INFINITY;
    let frame = requestAnimationFrame(function step() {
      const at = now();
      const value = countUpValueAt(from, target, at - startedAt, durationMs);
      if (value === target) {
        settle();
        return;
      }
      if (at - paintedAt >= paintMs && value !== shownRef.current) {
        paintedAt = at;
        show(value);
      }
      frame = requestAnimationFrame(step);
    });
    return () => {
      cancelAnimationFrame(frame);
      if (memoryKey !== undefined) lastShown.set(memoryKey, shownRef.current);
    };
  }, [chosenMs, instant, memoryKey, paintMs, reducedMotion, target]);

  return (reducedMotion || instant) && target !== null ? { gain: null, value: target } : { gain: reducedMotion ? null : gain, value: shown };
}

/**
 * A 0–1 fraction (a progress bar, the round line) that eases to `target` on the
 * UI thread: from `from` on mount (or `memoryKey`'s last value), then to each
 * new target. Drive transforms from it; Reduce Motion snaps it.
 */
export function useAnimatedFraction(target: number, options: { durationMs?: number; from?: number; memoryKey?: string } = {}): SharedValue<number> {
  const { durationMs = COUNT_UP_MAX_MS, from = 0, memoryKey } = options;
  const reducedMotion = useReducedMotion();
  const [start] = useState(() => (memoryKey === undefined ? undefined : lastShown.get(memoryKey)) ?? from);
  const value = useSharedValue(start);
  useEffect(() => {
    value.value = reducedMotion ? target : withTiming(target, timingConfig(durationMs));
    if (memoryKey !== undefined) lastShown.set(memoryKey, target);
  }, [durationMs, memoryKey, reducedMotion, target, value]);
  return value;
}
