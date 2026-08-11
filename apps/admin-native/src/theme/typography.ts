/**
 * Type scale. The ONLY file allowed a `fontSize` or `fontWeight` literal.
 *
 * NO CUSTOM FONT, deliberately. `expo-font` is not a dependency here and the
 * DM Sans / Anuphan families in `brandTypography` need it plus the .ttf assets.
 * Leaving `fontFamily` undefined resolves to SF Pro / Roboto / system-ui, whose
 * metrics are tighter at 12–14pt and whose tabular figures are properly drawn —
 * and 12–14pt is this entire scale. A divergence from the customer app, and the
 * right one for a data surface.
 *
 * ADMIN BODY IS 13/18, not the customer app's 15/23. 13 is already the most-used
 * size in this app (47 sites). At 15/23 a 44pt row cannot hold a label-over-value
 * stack; at 13/18 it can, which is where the requested density actually comes
 * from — not from shrinking tap targets.
 */

import type { DeviceClass, HeroScale } from "./breakpoints";
import { numeric } from "./numeric";

export const type = {
  /** UPPERCASE column heads and status chips. */
  micro: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: "700",
    letterSpacing: 0.5,
  },
  caption: { fontSize: 12, lineHeight: 16, fontWeight: "400" },
  /** Cell label above a value. */
  label: { fontSize: 12, lineHeight: 16, fontWeight: "600" },
  /** Admin body. */
  body: { fontSize: 13, lineHeight: 18, fontWeight: "400" },
  bodyStrong: { fontSize: 13, lineHeight: 18, fontWeight: "600" },
  /** Cell value. */
  value: { fontSize: 14, lineHeight: 20, fontWeight: "500" },
  /** Button and pager labels. */
  action: { fontSize: 15, lineHeight: 20, fontWeight: "600" },
  subtitle: { fontSize: 16, lineHeight: 22, fontWeight: "600" },
  sectionTitle: { fontSize: 20, lineHeight: 26, fontWeight: "700" },
  screenTitle: { fontSize: 24, lineHeight: 30, fontWeight: "700" },
} as const;

/**
 * Pre-composed tabular variants. A screen never re-derives these, and never
 * writes `fontVariant` itself — the colour gate asserts `"tabular-nums"` appears
 * only in `numeric.ts`.
 */
export const numericType = {
  micro: numeric(type.micro),
  caption: numeric(type.caption),
  body: numeric(type.body),
  value: numeric(type.value),
} as const;

/**
 * Oversized hero metrics, stepped per breakpoint.
 *
 * mobile → tablet → desktop. The XL step exists for a single dominant KPI; the
 * small step for a tile inside a 3-or-4-up grid.
 */
const HERO: Readonly<
  Record<HeroScale, Readonly<Record<DeviceClass, readonly [number, number]>>>
> = {
  metricSmall: { mobile: [22, 26], tablet: [26, 30], desktop: [28, 32] },
  metric: { mobile: [28, 32], tablet: [34, 38], desktop: [40, 44] },
  metricXL: { mobile: [34, 38], tablet: [44, 48], desktop: [56, 60] },
};

/**
 * Always numeric by construction — there is no non-numeric variant, so a KPI
 * cannot ship with proportional digits.
 *
 * Negative tracking is safe here precisely because the figures are tabular: the
 * advance width is uniform, so tightening does not create the ragged digit
 * rhythm proportional figures get.
 */
export function heroMetric(scale: HeroScale, device: DeviceClass) {
  const [fontSize, lineHeight] = HERO[scale][device];
  return numeric({
    fontSize,
    lineHeight,
    fontWeight: "700" as const,
    letterSpacing: fontSize >= 40 ? -1 : fontSize >= 28 ? -0.5 : 0,
  });
}
