/**
 * Tabular figures — one token, zero copy-paste.
 *
 * Proportional digits have per-glyph advance widths, so a column of right-aligned
 * amounts sits ragged and "1,111" is visibly narrower than "8,888". On a screen
 * whose whole job is comparing money down a column, that is a correctness-adjacent
 * defect, not a polish item.
 *
 * `apps/app` has this declaration copy-pasted at 8 production sites and cannot
 * de-duplicate them, because `customer-profile-bar-parity.test.ts` pins the
 * literal string. This app starts with the token instead, and the colour gate
 * asserts `"tabular-nums"` appears in EXACTLY ONE FILE — this one.
 *
 * `heroMetric()` in `typography.ts` composes through `numeric()` unconditionally,
 * so a KPI physically cannot ship without tabular figures.
 */

import type { TextStyle } from "react-native";

/**
 * Typed as `Pick<TextStyle, "fontVariant">` rather than left to inference:
 * `{ fontVariant: ["tabular-nums"] } as const` infers a `readonly` tuple, which
 * is not assignable to RN's mutable `FontVariant[]`.
 *
 * The `import type` above is erased before Vitest's `react-native` alias resolves,
 * so this file is safe under the test stub. A VALUE import from react-native here
 * would not be.
 */
export const numericText: Pick<TextStyle, "fontVariant"> = {
  fontVariant: ["tabular-nums"],
};

/** Compose tabular figures onto a text style. */
export function numeric<T extends TextStyle>(
  style: T,
): T & Pick<TextStyle, "fontVariant"> {
  return { ...style, ...numericText };
}
