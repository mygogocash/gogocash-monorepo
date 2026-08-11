/**
 * One StyleSheet for every paged read-only list screen.
 *
 * WHY THIS EXISTS: seven screens declared a local `StyleSheet.create` whose
 * contents were BYTE-IDENTICAL —
 *
 *   container: { flex: 1, gap: 8, padding: 16 }
 *   input:     { borderRadius: 8, borderWidth: 1, padding: 10 }
 *   row:       { gap: 2, paddingVertical: 10 }
 *   name:      { fontSize: 15, fontWeight: "500" }
 *   meta:      { fontSize: 12 }
 *   empty:     { fontSize: 14, paddingVertical: 12 }
 *   error:     { fontSize: 13 }
 *
 * — across `UsersScreen`, `AdminUsersScreen`, `MyCashbackScreen`,
 * `ReferralScreen`, `CreditScoreScreen`, `RolesScreen` (minus `input`) and
 * `ActivityScreen` (plus a pager). Seven copies of one design is seven places a
 * fix has to land, and the missing `borderColor` below proves the point: it was
 * wrong in all seven at once.
 *
 * Screens whose rows are cards or key/value pairs (`PartnersScreen`,
 * `PartnerDetailScreen`, `ProfileScreen`, `StaticInfoScreen`) are deliberately
 * NOT forced through this — a shared sheet that needs a flag per caller has
 * stopped being shared.
 */

import { StyleSheet } from "react-native";

import {
  buttonStyle,
  buttonTextStyle,
  inputStyle,
  listRowStyle,
} from "./surfaces";
import type { AdminTheme } from "./ThemeProvider";
import { control, space } from "./tokens";
import { numericType, type as typeScale } from "./typography";

export function createListScreenStyles(t: AdminTheme) {
  return StyleSheet.create({
    container: {
      backgroundColor: t.colors.canvas,
      flex: 1,
      gap: space.sm,
      padding: t.layout.screenPadding,
    },
    /**
     * `borderColor` was absent in all seven copies, and React Native resolves an
     * unset border colour to BLACK — so every one of these search fields drew an
     * opaque black frame on a white page.
     */
    input: inputStyle(t.colors),
    placeholderColor: { color: t.colors.placeholder },
    /** Non-interactive by default: these bands are read-only, so rows may be dense. */
    row: listRowStyle(t.colors, { interactive: false }),
    /** A row that navigates. Always 44pt — docs/UI_DESIGN_SYSTEM.md §1. */
    rowPressable: listRowStyle(t.colors, { interactive: true }),
    /** The row's headline. Was `name` in six screens and `summary` in Activity. */
    primary: { ...typeScale.value, color: t.colors.ink },
    meta: { ...typeScale.caption, color: t.colors.inkMuted },
    empty: {
      ...typeScale.value,
      color: t.colors.inkMuted,
      paddingVertical: space.md,
    },
    error: { ...typeScale.body, color: t.colors.dangerText },
    pager: {
      alignItems: "center",
      flexDirection: "row",
      gap: space.sm,
      justifyContent: "space-between",
      minHeight: control.minTouch,
    },
    pagerButton: buttonStyle(t.colors, "secondary"),
    pagerButtonText: buttonTextStyle(t.colors, "secondary"),
    /** A dead pager button must look dead; `disabled` alone is invisible. */
    pagerOff: { opacity: 0.45 },
    /** Tabular: "3 · 4,318 total" is a number an operator reads down a column. */
    pagerText: { ...numericType.caption, color: t.colors.inkMuted },
  });
}
