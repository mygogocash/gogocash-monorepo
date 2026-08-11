/**
 * Build a screen's StyleSheet from the current theme, memoised.
 *
 * The pattern a screen uses:
 *
 *   const styles = useThemedStyles(createUsersStyles);
 *   ...
 *   function createUsersStyles(t: AdminTheme) {
 *     return StyleSheet.create({
 *       row:  { minHeight: control.minTouch, borderBottomColor: t.colors.divider },
 *       name: { ...type.value, color: t.colors.ink },
 *       kpi:  heroMetric(t.layout.heroScale, t.device),
 *     });
 *   }
 *
 * The factory receives the whole `AdminTheme`, not just colours, which is what
 * removes prop-drilling for responsive layout: a component reads
 * `t.layout.columns` in the same place it reads `t.colors.ink`, and no JSX
 * branches on a breakpoint.
 *
 * DECLARE THE FACTORY AT MODULE SCOPE, never inline. An inline arrow is a new
 * identity every render, so the memo never hits and every render rebuilds the
 * sheet.
 */

import { useMemo } from "react";

import { useTheme, type AdminTheme } from "./ThemeProvider";

export function useThemedStyles<T>(factory: (theme: AdminTheme) => T): T {
  const { colors, device, isLandscape, layout } = useTheme();
  return useMemo(
    () =>
      factory({ colors, isDark: colors.isDark, device, isLandscape, layout }),
    [factory, colors, device, isLandscape, layout],
  );
}
