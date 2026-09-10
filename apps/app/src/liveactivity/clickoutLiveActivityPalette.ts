import { darkColors } from "@mobile/theme/colorPalettes";

/**
 * Fixed palette for the click-out Live Activity.
 *
 * WHY IT IS FIXED RATHER THAN THEME-AWARE
 * ---------------------------------------
 * expo/expo#47166 (open): inside a Live Activity, `environment.colorScheme` is
 * ALWAYS `"light"`, regardless of the device's appearance. This app sets
 * `userInterfaceStyle: "automatic"`, so branching on that value would silently
 * render the light palette on a dark device forever. Reading `colorScheme` in
 * the widget is therefore banned, and a test asserts the absence.
 *
 * WHY WE SUPPLY OUR OWN GROUND
 * ----------------------------
 * No colour in `colorPalettes.ts` clears WCAG AA 4.5:1 against BOTH a white and
 * a near-black backdrop, so no clever token choice survives an unknown
 * background. Instead we paint an opaque GoGoCash surface with
 * `activityBackgroundTint` and pick text colours against THAT known ground,
 * which makes the contrast deterministic rather than dependent on wallpaper.
 *
 * Dark, not light: Lock Screen activities composite over wallpaper with a dark
 * vibrancy material, and #8815df16 already established a designed GoGoCash dark
 * surface. Measured against `#1A1F1D`:
 *
 *   ink   #E8ECEA -> 14.0:1   (AA + AAA body)
 *   muted #9AA3A0 ->  6.5:1   (AA)
 *   step  #33D9AD ->  9.3:1   (AA + non-text 1.4.11)
 *   chip label #04231B on #33D9AD -> 9.3:1
 *
 * Values are re-exported from `darkColors` rather than hardcoded so a palette
 * retune moves this surface too; a test pins that derivation.
 */
export const LIVE_ACTIVITY_PALETTE = {
  /** Opaque card ground, applied via activityBackgroundTint. */
  background: darkColors.card,
  /** Headline. */
  text: darkColors.ink,
  /** Body copy and the not-yet-reached step labels. */
  mutedText: darkColors.muted,
  /** Completed step marker and the rate chip fill. */
  accent: darkColors.primaryDark,
  /** Label drawn on top of `accent`. */
  onAccent: darkColors.onPrimaryDark,
} as const;
