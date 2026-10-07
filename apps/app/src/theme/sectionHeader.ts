import type { TextStyle } from "react-native";

import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { designMixSectionTitle } from "@mobile/design/designMixType";
import { typography } from "@mobile/theme/tokens";

/**
 * The locked section header — the heading that labels a group of content on a page.
 *
 * Values are the founder's reference, "My withdrawal methods" on the Withdraw Method page.
 * Change them HERE and every section header in the app moves together; that is the whole
 * point, so resist copying these numbers back to a call site.
 *
 * `overrides` is for the layout a header needs in its own row (`flex: 1`, `minWidth: 0`,
 * `textAlign`) — not for size, weight or colour.
 */
export function sectionHeaderStyle(
  colors: ThemeColors,
  overrides: TextStyle = {},
): TextStyle {
  return {
    color: pickThemed(colors, "#102217", colors.accent),
    fontFamily: typography.family,
    fontSize: 22,
    fontWeight: "600",
    lineHeight: 31,
    // Local design mix: every section title in the app at 16 Bold (owner, 2026-10-07).
    ...designMixSectionTitle(),
    ...overrides,
  };
}
