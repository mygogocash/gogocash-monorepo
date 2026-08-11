/**
 * Responsive classification. Pure — no RN import, fully unit-testable.
 *
 * CLASSIFY ON THE SHORT EDGE, NOT ON WIDTH.
 *
 * Once `orientation` is unlocked for tablets, a phone in landscape is 844x390.
 * A naive `width >= 768` check calls that a tablet and renders a two-column grid
 * on a 390pt-tall strip. Keying on `Math.min(width, height)` keeps a rotated
 * phone in the `mobile` class, which is what it still is.
 *
 * Thresholds come from `brandBreakpoints` so admin, the customer app and Learn
 * agree on where a tablet starts.
 */

import { brandBreakpoints } from "@gogocash/brand-shell";

import { space } from "./tokens";

export type DeviceClass = "mobile" | "tablet" | "desktop";

/** Named hero-metric steps. `typography.ts` owns the sizes for each. */
export type HeroScale = "metricSmall" | "metric" | "metricXL";

/** Device class from the SHORT edge; a rotated phone stays "mobile". */
export function classifyDevice(width: number, height: number): DeviceClass {
  const shortEdge = Math.min(width, height);
  if (shortEdge >= brandBreakpoints.desktop) return "desktop";
  if (shortEdge >= brandBreakpoints.tablet) return "tablet";
  return "mobile";
}

export type Layout = {
  /** Metric-tile / card grid columns. */
  readonly columns: number;
  readonly gutter: number;
  readonly screenPadding: number;
  readonly maxContentWidth: number | undefined;
  /**
   * True → a list row renders its columns side by side (a real table).
   * False → label-over-value stack (a row card).
   */
  readonly listColumnsInline: boolean;
  readonly heroScale: HeroScale;
};

export function layoutFor(device: DeviceClass, isLandscape: boolean): Layout {
  if (device === "desktop") {
    return {
      columns: 4,
      gutter: space.lg,
      screenPadding: space.xl,
      maxContentWidth: 1280,
      listColumnsInline: true,
      heroScale: "metric",
    };
  }
  if (device === "tablet") {
    // Portrait tablet is one column: the spec's left-charts / right-queues split
    // needs the landscape width to be readable.
    return {
      columns: isLandscape ? 2 : 1,
      gutter: space.md,
      screenPadding: space.lg,
      maxContentWidth: 960,
      listColumnsInline: isLandscape,
      heroScale: "metric",
    };
  }
  return {
    columns: 1,
    gutter: space.md,
    screenPadding: space.lg,
    maxContentWidth: undefined,
    listColumnsInline: false,
    heroScale: "metricSmall",
  };
}

/**
 * Cascade-up value picker for a one-off that has no `Layout` field.
 *
 * Prefer adding a field to `Layout` if it appears twice — a scatter of inline
 * `pickLayout` calls is how a layout stops being describable in one place.
 */
export function pickLayout<T>(
  device: DeviceClass,
  values: { mobile: T; tablet?: T; desktop?: T },
): T {
  if (device === "desktop") {
    return values.desktop ?? values.tablet ?? values.mobile;
  }
  if (device === "tablet") {
    return values.tablet ?? values.mobile;
  }
  return values.mobile;
}
