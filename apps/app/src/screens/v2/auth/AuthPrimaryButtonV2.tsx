import { ActivityIndicator, StyleSheet } from "react-native";

import { SpringPressable } from "@mobile/components/SpringPressable";
import { buttonHaptic, type ButtonHapticProps } from "@mobile/lib/buttonHaptic";
import { Text } from "@mobile/theme/AppText";
import { lightColors } from "@mobile/theme/colorPalettes";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape } from "@mobile/theme/v2Tokens";

/*
 * The v2 sign-in pill (Gojek P4, SEEN gojek-onboarding-06: a full-width pill
 * directly under the field, grey while it cannot be pressed). 52dp tall.
 *
 * Enabled: deep brand green (#007D5E) with a white label, 5.13:1 in both
 * themes (owner call 2026-09-30). Disabled: the shared disabled-action pair.
 *
 * Pure presentation. It never decides whether it can be pressed; `disabled`
 * and `busy` come from the screen's existing rules. While busy a spinner
 * replaces the visible label, and the accessible name stays the label so a
 * screen reader keeps hearing "Sign in", not "busy".
 *
 * A primary button: a tap plays `primaryPress` unless the caller says
 * otherwise (`lib/buttonHaptic`). A screen whose submit plays its own answer
 * on the tap passes `haptic={undefined}`.
 */

const HEIGHT = 52;

export type AuthPrimaryButtonV2Props = ButtonHapticProps & {
  label: string;
  onPress(): void;
  disabled: boolean;
  busy?: boolean;
  testID?: string;
};

export function AuthPrimaryButtonV2({
  label,
  onPress,
  disabled,
  busy = false,
  testID,
  ...hapticProps
}: AuthPrimaryButtonV2Props) {
  const { colors } = useTheme();
  // Owner call 2026-09-30: white label, Gojek-style. White on the bright
  // #00CC99 is only 2.08:1, so the fill is the deep brand green instead:
  // white on #007D5E is 5.13:1 (WCAG AA). Taken from the light palette in both
  // themes, like the v2 illustration cards, so it reads the same in dark mode.
  const fill = disabled ? colors.disabledAction : lightColors.accentSoft;
  const ink = disabled ? colors.onDisabledAction : colors.onPrimary;

  return (
    <SpringPressable
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ busy, disabled }}
      // react-native-web reads the busy state from aria-busy.
      aria-busy={busy}
      contentStyle={[styles.surface, { backgroundColor: fill }]}
      disabled={disabled}
      haptic={buttonHaptic(hapticProps, "primary")}
      onPress={() => onPress()}
      style={styles.outer}
      testID={testID}
    >
      {busy ? (
        <ActivityIndicator color={ink} size="small" />
      ) : (
        <Text numberOfLines={1} style={[styles.label, { color: ink }]}>
          {label}
        </Text>
      )}
    </SpringPressable>
  );
}

const styles = StyleSheet.create({
  outer: {
    alignSelf: "stretch",
    width: "100%",
  },
  surface: {
    alignItems: "center",
    borderRadius: v2Shape.pill,
    height: HEIGHT,
    justifyContent: "center",
    paddingHorizontal: 24,
  },
  label: {
    fontSize: 17,
    lineHeight: 24,
    fontWeight: "700",
  },
});
