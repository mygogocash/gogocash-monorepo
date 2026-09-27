import { ActivityIndicator, StyleSheet } from "react-native";

import { SpringPressable } from "@mobile/components/SpringPressable";
import { Text } from "@mobile/theme/AppText";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape } from "@mobile/theme/v2Tokens";

/*
 * The v2 sign-in pill (Gojek P4, SEEN gojek-onboarding-06: a full-width pill
 * directly under the field, grey while it cannot be pressed). 52dp tall.
 *
 * Enabled: brand green fill with the dark on-primary label (#04231B, 7.5:1 or
 * better in both themes; white on #00CC99 is only 2.08:1). Disabled: the
 * shared disabled-action pair.
 *
 * Pure presentation. It never decides whether it can be pressed; `disabled`
 * and `busy` come from the screen's existing rules. While busy a spinner
 * replaces the visible label, and the accessible name stays the label so a
 * screen reader keeps hearing "Sign in", not "busy".
 */

const HEIGHT = 52;

export type AuthPrimaryButtonV2Props = {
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
}: AuthPrimaryButtonV2Props) {
  const { colors } = useTheme();
  const fill = disabled ? colors.disabledAction : colors.primary;
  const ink = disabled ? colors.onDisabledAction : colors.onPrimaryDark;

  return (
    <SpringPressable
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ busy, disabled }}
      // react-native-web reads the busy state from aria-busy.
      aria-busy={busy}
      contentStyle={[styles.surface, { backgroundColor: fill }]}
      disabled={disabled}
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
