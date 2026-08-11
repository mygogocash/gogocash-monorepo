/**
 * Depth. One of two files allowed a colour literal (the other is `palette.ts`).
 *
 * NIGHT MODE HAS NO SHADOW TOKEN AT ALL.
 *
 * The customer app's card shadow is `0 4px 16px rgba(0,0,0,0.05)`. Over `#090D16`
 * that is 5% black on near-black: mathematically invisible. The fix is not a
 * stronger shadow — it is `shadowOpacity: 0, elevation: 0`, stated explicitly,
 * because leaving Android's `elevation` on paints a grey scrim that reads as
 * smudge rather than lift.
 *
 * Night depth is built from three things instead:
 *   1. a LIGHTER SURFACE   card #111827 → raised #172033 → floating #1E2536
 *   2. a BRIGHTER BORDER   border → borderStrong as the level rises
 *   3. a 1px TOP RIM       `borderTopColor`, because RN has no inset shadow but
 *                          does have per-side border colours — free, and it
 *                          works on react-native-web too
 *
 * The night ladder keeps its surfaces close (1.10 → 1.19 → 1.27 against the
 * canvas). Big jumps read as "a different section of the app", not "closer to
 * you". Ink stays above 14:1 on every step, so promoting a card never costs
 * legibility.
 */

import type { ViewStyle } from "react-native";

import type { AdminColors } from "./palette";
import { control } from "./tokens";

export type ElevationLevel = "flat" | "raised" | "floating" | "modal";

/** Day shadows: [offsetY, opacity, radius, androidElevation]. */
const DAY_SHADOW: Readonly<
  Record<
    Exclude<ElevationLevel, "flat">,
    readonly [number, number, number, number]
  >
> = {
  raised: [1, 0.06, 3, 1],
  floating: [6, 0.1, 16, 6],
  modal: [12, 0.16, 28, 12],
};

function surfaceFor(colors: AdminColors, level: ElevationLevel): string {
  if (level === "raised") return colors.card;
  if (level === "floating") return colors.cardRaised;
  return colors.cardFloating;
}

export function getElevation(
  colors: AdminColors,
  level: ElevationLevel,
): ViewStyle {
  if (level === "flat") {
    return {};
  }

  const backgroundColor = surfaceFor(colors, level);

  if (colors.isDark) {
    return {
      backgroundColor,
      borderWidth: control.hairline,
      borderColor: level === "raised" ? colors.border : colors.borderStrong,
      // The rim IS the elevation.
      borderTopColor: colors.rimHighlight,
      // Explicit: Android must not paint a scrim over a near-black canvas.
      shadowOpacity: 0,
      elevation: 0,
    };
  }

  const [offsetY, opacity, radius, androidElevation] = DAY_SHADOW[level];
  return {
    backgroundColor,
    borderWidth: control.hairline,
    borderColor: colors.border,
    shadowColor: "#0F172A",
    shadowOffset: { width: 0, height: offsetY },
    shadowOpacity: opacity,
    shadowRadius: radius,
    elevation: androidElevation,
  };
}

/**
 * Scrim behind a modal or sheet. Heavier in night mode because the surfaces it
 * separates are already close together.
 */
export function getScrim(colors: AdminColors): string {
  return colors.isDark ? "rgba(0, 0, 0, 0.65)" : "rgba(15, 23, 42, 0.45)";
}
