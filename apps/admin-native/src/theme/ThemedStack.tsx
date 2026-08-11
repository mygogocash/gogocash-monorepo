/**
 * The expo-router Stack with its native chrome pinned to OUR theme.
 *
 * WHY THIS IS NOT OPTIONAL once `userInterfaceStyle` is `"automatic"`:
 *
 * `"automatic"` is what lets `useColorScheme()` report the operator's real OS
 * preference — without it the value is pinned to "light" forever and the theme
 * can never follow the system. But it ALSO hands the native header, keyboard
 * appearance and scroll indicators to the OS. So on a dark-mode phone the header
 * would render dark while the app body is still clamped to day by
 * `DARK_MODE_ENABLED` — a dark bar above light content.
 *
 * The same mismatch appears later for a different reason: an operator who picks
 * "light" explicitly while their phone is dark would get a dark header over a
 * light app. Pinning the header from `useTheme()` fixes both cases with one rule —
 * the header always matches the body, whatever the OS is doing.
 */

import { Stack } from "expo-router";

import { useTheme } from "./ThemeProvider";
import { type } from "./typography";

export function ThemedStack() {
  const { colors } = useTheme();

  return (
    <Stack
      screenOptions={{
        headerShown: true,
        headerStyle: { backgroundColor: colors.card },
        headerTintColor: colors.accentText,
        headerTitleStyle: {
          color: colors.ink,
          fontSize: type.subtitle.fontSize,
          fontWeight: type.subtitle.fontWeight,
        },
        // The canvas behind every screen, so a short screen does not reveal a
        // white gap under a themed body.
        contentStyle: { backgroundColor: colors.canvas },
      }}
    />
  );
}
