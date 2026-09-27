/*
 * Every piece of the intro is decoration: the overlay carries brand only, and
 * `AppLaunchScreen` underneath announces the app once (brief §8). Hidden from
 * assistive technology on every platform, the SparkleField / ArtSvg way.
 */
export const DECORATIVE = {
  accessible: false,
  accessibilityElementsHidden: true,
  importantForAccessibility: "no-hide-descendants",
  "aria-hidden": true,
} as const;
