import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";

import { Text } from "@mobile/theme/AppText";
import { v2Shape } from "@mobile/theme/v2Tokens";

import {
  FLASH_SALE_CHIP_GROUND,
  FLASH_SALE_CHIP_INK,
  formatFlashSaleCountdown,
  msUntilNextCountdownTick,
} from "./flashSaleModel";

/** A timer may wake a hair early; land just past the boundary instead. */
const TICK_PAD_MS = 10;
const MINUTE_MS = 60_000;

/**
 * Server-clock time left until `endsAtMs`, re-rendering the caller exactly
 * when the displayed unit changes: every second for the chip, every minute
 * for accessibility labels (a screen reader should not hear a ticking clock).
 *
 * Derived from `Date.now() + offsetMs` on every render, never from a count of
 * fired timers, so a backgrounded app or a paused screen is correct the moment
 * it renders again. `paused` (unfocused screen, backgrounded app) stops the
 * timer entirely.
 */
export function useFlashSaleRemainingMs(
  endsAtMs: number | null,
  offsetMs: number,
  unit: "second" | "minute",
  paused: boolean,
): number {
  const [, setTick] = useState(0);
  const remainingMs = endsAtMs === null ? 0 : endsAtMs - (Date.now() + offsetMs);

  useEffect(() => {
    if (endsAtMs === null || paused) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      const left = endsAtMs - (Date.now() + offsetMs);
      if (left <= 0) return;
      const into = unit === "second" ? msUntilNextCountdownTick(left) : left % MINUTE_MS || MINUTE_MS;
      timer = setTimeout(() => {
        setTick((tick) => tick + 1);
        schedule();
      }, into + TICK_PAD_MS);
    };
    schedule();
    return () => {
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [endsAtMs, offsetMs, paused, unit]);

  return remainingMs;
}

/**
 * The live `HH:MM:SS` chip: white tabular numerals on a deep deals red that
 * clears AA. Hidden from assistive tech — the surrounding control carries a
 * minute-precise label instead of a clock that changes every second.
 */
export function FlashSaleCountdown({
  endsAtMs,
  offsetMs,
  paused,
  size = "bar",
  testID,
}: {
  readonly endsAtMs: number;
  readonly offsetMs: number;
  readonly paused: boolean;
  /** `bar` 13pt on Home, `hero` 15pt on the page. */
  readonly size?: "bar" | "hero";
  readonly testID?: string;
}) {
  const remainingMs = useFlashSaleRemainingMs(endsAtMs, offsetMs, "second", paused);
  return (
    <View
      accessibilityElementsHidden
      aria-hidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.chip, size === "hero" ? styles.chipHero : null]}
      testID={testID}
    >
      <Text
        numberOfLines={1}
        style={[styles.text, size === "hero" ? styles.textHero : null]}
      >
        {formatFlashSaleCountdown(remainingMs)}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  chip: {
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: v2Shape.pill,
    backgroundColor: FLASH_SALE_CHIP_GROUND,
  },
  chipHero: {
    paddingHorizontal: 12,
    paddingVertical: 4,
  },
  text: {
    color: FLASH_SALE_CHIP_INK,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  textHero: {
    fontSize: 15,
    lineHeight: 20,
  },
});
