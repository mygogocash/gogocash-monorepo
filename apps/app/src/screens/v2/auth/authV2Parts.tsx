import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import { SpringPressable } from "@mobile/components/SpringPressable";
import { Text } from "@mobile/theme/AppText";
import { AlertCircle, Clock3 } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Space, v2StatusTone } from "@mobile/theme/v2Tokens";

/*
 * Small pieces the v2 sign-in steps share (phone, OTP, email). Presentation
 * only: every string arrives translated and every enabled flag arrives from
 * the screen's existing rules.
 */

/** Underline field geometry (Gojek P4: a line that darkens on focus). */
export const AUTH_V2_FIELD = {
  rowHeight: 52,
  inputHeight: 48,
  lineIdle: 1,
  lineActive: 2,
} as const;

/** Tap-target floor for every v2 sign-in control. */
export const AUTH_V2_TARGET = 44;

/** The form column cap on tablets and web (phones use the full width); the welcome band shares it. */
export const AUTH_V2_COLUMN_MAX_WIDTH = 480;

/** Hides a decorative glyph from assistive tech on every platform. */
export function AuthDecorative({ children }: { children: ReactNode }) {
  return (
    <View
      accessible={false}
      accessibilityElementsHidden
      aria-hidden
      importantForAccessibility="no-hide-descendants"
      style={styles.decorative}
    >
      {children}
    </View>
  );
}

export type AuthMessageLineProps = {
  /** `alert` for errors (spoken at once); `timer` for a counting lock. */
  kind: "alert" | "timer";
  text: string;
  testID?: string;
};

/**
 * One message under a control: an icon plus text, so colour is never the only
 * cue. Errors carry role alert, a counting lock carries role timer, matching
 * the legacy notices they replace.
 */
export function AuthMessageLine({ kind, text, testID }: AuthMessageLineProps) {
  const { colors } = useTheme();
  const tone = v2StatusTone(colors, kind === "alert" ? "danger" : "pending");
  const Icon = kind === "alert" ? AlertCircle : Clock3;

  return (
    <View style={styles.messageRow}>
      <AuthDecorative>
        <Icon color={tone.fg} size={16} />
      </AuthDecorative>
      <Text
        accessibilityRole={kind}
        style={[
          kind === "alert" ? styles.messageAlert : styles.messageTimer,
          { color: tone.fg },
        ]}
        testID={testID}
      >
        {text}
      </Text>
    </View>
  );
}

export type AuthTextButtonV2Props = {
  label: string;
  onPress(): void;
  disabled: boolean;
  align?: "center" | "flex-start";
  testID?: string;
  /** A disclosure (More options): announces its expanded state. */
  expanded?: boolean;
};

/** A text action ("Use email instead", "Change phone number"): 44dp tall, accent ink. */
export function AuthTextButtonV2({
  label,
  onPress,
  disabled,
  align = "center",
  testID,
  expanded,
}: AuthTextButtonV2Props) {
  const { colors } = useTheme();

  return (
    <SpringPressable
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={expanded === undefined ? { disabled } : { disabled, expanded }}
      // react-native-web reads the expanded state from aria-expanded.
      {...(expanded === undefined ? null : { "aria-expanded": expanded })}
      contentStyle={[styles.textButtonSurface, disabled ? styles.dimmed : null]}
      disabled={disabled}
      onPress={() => onPress()}
      pressScale={motion.scale.subtlePress}
      style={{ alignSelf: align }}
      testID={testID}
    >
      <Text style={[styles.textButtonLabel, { color: colors.accentSoft }]}>{label}</Text>
    </SpringPressable>
  );
}

const styles = StyleSheet.create({
  decorative: {
    alignItems: "center",
    justifyContent: "center",
    pointerEvents: "none",
  },
  messageRow: {
    alignItems: "flex-start",
    flexDirection: "row",
    gap: 6,
    marginTop: v2Space.xs,
  },
  messageAlert: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
  },
  messageTimer: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "700",
  },
  textButtonSurface: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: AUTH_V2_TARGET,
    paddingHorizontal: v2Space.xs,
  },
  textButtonLabel: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "600",
    textAlign: "center",
  },
  dimmed: {
    opacity: 0.5,
  },
});
