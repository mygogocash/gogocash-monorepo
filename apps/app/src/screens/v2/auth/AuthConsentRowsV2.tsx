import { Link } from "expo-router";
import { useEffect, useRef, type RefObject } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";

import { AGE_ATTESTATION_ROW_TEST_ID, LEGAL_CONSENT_ROW_TEST_ID } from "@mobile/auth/consentFocus";
import { SpringPressable } from "@mobile/components/SpringPressable";
import { webAuthPage } from "@mobile/design/webDesignParity";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { AlertCircle, Check } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { springConfig } from "@mobile/theme/reanimatedMotion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape, v2Space, v2StatusTone, v2Surfaces } from "@mobile/theme/v2Tokens";

import { AuthDecorative } from "./authV2Parts";

/*
 * Explicit consent, restyled for v2 and nothing else. The structure is the
 * legacy one on purpose, because the consent-focus scroll, the #1477 refusal
 * flow and the e2e suites find these rows by it:
 *
 * - The privacy row is a Pressable that is NOT itself focusable (the row is a
 *   big tap target); the checkbox inside it is the one accessible control and
 *   stops propagation so a tap on it toggles once.
 * - Both documents keep their own links; a link tap never toggles consent.
 * - The age row (create-account surfaces only) is one checkbox row.
 * - The standing hint is plain text (present before any interaction, so not
 *   an alert); the refusal message is an alert.
 *
 * The rows never decide anything: checked, error and visibility flags all
 * arrive from the screen's existing consent state.
 */

const MARK = 22;
const MARK_RING = 30;
const CONTROL = 44;

export type AuthConsentRowsV2Props = {
  privacyAccepted: boolean;
  onTogglePrivacy(): void;
  privacyError: boolean;
  privacyAccessibilityLabel: string;
  privacyFocused: boolean;
  onPrivacyFocus(): void;
  onPrivacyBlur(): void;
  privacyRowRef: RefObject<View | null>;
  showsAgeRow: boolean;
  ageAttested: boolean;
  onToggleAge(): void;
  ageError: boolean;
  rowAccessibilityHint: string | undefined;
  standingHintVisible: boolean;
  errorVisible: boolean;
  message: string;
  /**
   * Welcome v2: plain rows (no card fill or edge) so two legal cards no longer
   * sit above the fold. The 44pt control, the red refusal state and every
   * label stay exactly as they are.
   */
  compact?: boolean;
};

export function AuthConsentRowsV2({
  privacyAccepted,
  onTogglePrivacy,
  privacyError,
  privacyAccessibilityLabel,
  privacyFocused,
  onPrivacyFocus,
  onPrivacyBlur,
  privacyRowRef,
  showsAgeRow,
  ageAttested,
  onToggleAge,
  ageError,
  rowAccessibilityHint,
  standingHintVisible,
  errorVisible,
  message,
  compact = false,
}: AuthConsentRowsV2Props) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const danger = v2StatusTone(colors, "danger");
  const tc = useCopy();

  const rowTone = (error: boolean) =>
    error
      ? { backgroundColor: danger.tint, borderColor: danger.fg, borderWidth: 1.5 }
      : compact
        ? { backgroundColor: "transparent", borderColor: "transparent", borderWidth: 1.5 }
        : { backgroundColor: colors.card, borderColor: surfaces.borderSubtle, borderWidth: 1 };
  const copyStyle = [styles.copyText, { color: colors.ink }];
  const linkStyle = { ...styles.linkText, color: colors.accentSoft };

  return (
    <View style={styles.stack}>
      <Pressable
        accessible={false}
        focusable={false}
        onPress={() => onTogglePrivacy()}
        ref={privacyRowRef}
        style={[styles.row, rowTone(privacyError)]}
        testID={LEGAL_CONSENT_ROW_TEST_ID}
      >
        <SpringPressable
          accessibilityHint={rowAccessibilityHint}
          accessibilityLabel={privacyAccessibilityLabel}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: privacyAccepted }}
          aria-checked={privacyAccepted}
          onBlur={() => onPrivacyBlur()}
          onFocus={() => onPrivacyFocus()}
          onPress={(event) => {
            event.stopPropagation();
            onTogglePrivacy();
          }}
          pressScale={motion.scale.subtlePress}
          style={styles.checkboxControl}
        >
          <ConsentMark
            checked={privacyAccepted}
            focused={privacyFocused}
            testID="legal-consent-checkbox-mark"
          />
        </SpringPressable>
        <View style={styles.copy}>
          <Text style={copyStyle}>{`${tc(webAuthPage.privacyLead)} `}</Text>
          <Link asChild href="/privacy-notice">
            <Pressable
              accessibilityRole="link"
              onPress={(event) => event.stopPropagation()}
              style={styles.linkPressable}
            >
              <Text style={linkStyle}>{tc(webAuthPage.privacyNoticeLabel)}</Text>
            </Pressable>
          </Link>
          <Text style={copyStyle}>{` ${tc(webAuthPage.legalConsentJoiner)} `}</Text>
          <Link asChild href="/terms-of-service">
            <Pressable
              accessibilityRole="link"
              onPress={(event) => event.stopPropagation()}
              style={styles.linkPressable}
            >
              <Text style={linkStyle}>{tc(webAuthPage.termsOfServiceLabel)}</Text>
            </Pressable>
          </Link>
        </View>
      </Pressable>

      {showsAgeRow ? (
        <SpringPressable
          accessibilityHint={rowAccessibilityHint}
          accessibilityLabel={tc(webAuthPage.ageAttestationLabel)}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: ageAttested }}
          aria-checked={ageAttested}
          contentStyle={[styles.row, rowTone(ageError)]}
          onPress={() => onToggleAge()}
          pressScale={motion.scale.subtlePress}
          style={styles.ageOuter}
          testID={AGE_ATTESTATION_ROW_TEST_ID}
        >
          <View style={styles.markSlot}>
            <ConsentMark checked={ageAttested} focused={false} />
          </View>
          <View style={styles.copy}>
            <Text style={copyStyle}>{tc(webAuthPage.ageAttestationLabel)}</Text>
          </View>
        </SpringPressable>
      ) : null}

      {standingHintVisible ? (
        <Text
          style={[styles.hint, { color: colors.muted }]}
          testID="legal-consent-hint"
        >
          {message}
        </Text>
      ) : null}

      {errorVisible ? (
        <View style={styles.errorRow}>
          <AuthDecorative>
            <AlertCircle color={danger.fg} size={16} />
          </AuthDecorative>
          <Text
            accessibilityRole="alert"
            style={[styles.error, { color: danger.fg }]}
            testID="legal-consent-error"
          >
            {message}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

/**
 * 22dp box with a 2dp focus ring around it. The check glyph pops in on check
 * (spring.snappy, 0.6 to 1); instant under Reduce Motion. A box that loads
 * already checked (restored consent) does not pop.
 */
function ConsentMark({
  checked,
  focused,
  testID,
}: {
  checked: boolean;
  focused: boolean;
  testID?: string;
}) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const reducedMotion = useReducedMotion();
  const scale = useSharedValue(1);
  const wasChecked = useRef(checked);

  useEffect(() => {
    const turnedOn = checked && !wasChecked.current;
    wasChecked.current = checked;
    if (!turnedOn || reducedMotion) {
      scale.value = 1;
      return;
    }
    scale.value = 0.6;
    scale.value = withSpring(1, springConfig("snappy"));
  }, [checked, reducedMotion, scale]);

  const glyphStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
  }));

  return (
    <View
      style={[
        styles.markRing,
        { borderColor: focused ? colors.accentSoft : "transparent" },
      ]}
    >
      <View
        style={[
          styles.mark,
          checked
            ? { backgroundColor: colors.accentSoft, borderColor: colors.accentSoft }
            : { backgroundColor: colors.card, borderColor: colors.controlLine },
        ]}
        testID={testID}
      >
        {checked ? (
          <Animated.View style={glyphStyle}>
            <AuthDecorative>
              <Check
                color={colors.isDark ? surfaces.page : colors.white}
                size={14}
                weight="bold"
              />
            </AuthDecorative>
          </Animated.View>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  stack: {
    gap: v2Space.sm,
  },
  row: {
    alignItems: "flex-start",
    borderRadius: v2Shape.card,
    columnGap: v2Space.sm,
    flexDirection: "row",
    justifyContent: "flex-start",
    minHeight: 56,
    padding: v2Space.sm,
  },
  ageOuter: {
    alignSelf: "stretch",
  },
  checkboxControl: {
    alignItems: "center",
    height: CONTROL,
    justifyContent: "center",
    // The box is 22dp; the control is 44dp so the tap target clears the floor
    // without pushing the copy away (same geometry as the legacy row).
    marginHorizontal: -(CONTROL - MARK) / 2,
    marginVertical: -(CONTROL - MARK) / 2,
    // Web: the drawn 2dp ring below is the focus indicator, so the browser's
    // own outline (OS-accent tinted) would be a second, off-brand ring.
    outlineColor: "transparent",
    outlineWidth: 0,
    width: CONTROL,
  },
  markSlot: {
    alignItems: "center",
    height: MARK,
    justifyContent: "center",
    width: MARK,
  },
  markRing: {
    alignItems: "center",
    borderRadius: 10,
    borderWidth: 2,
    height: MARK_RING,
    justifyContent: "center",
    margin: -(MARK_RING - MARK) / 2,
    width: MARK_RING,
  },
  mark: {
    alignItems: "center",
    borderRadius: 7,
    borderWidth: 1.5,
    height: MARK,
    justifyContent: "center",
    width: MARK,
  },
  copy: {
    alignItems: "center",
    flex: 1,
    flexDirection: "row",
    flexWrap: "wrap",
    minWidth: 0,
  },
  copyText: {
    fontSize: 13,
    lineHeight: 18,
  },
  linkPressable: {
    borderRadius: 4,
  },
  linkText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
    textDecorationLine: "underline",
  },
  hint: {
    fontSize: 13,
    lineHeight: 18,
  },
  errorRow: {
    alignItems: "flex-start",
    flexDirection: "row",
    gap: 6,
  },
  error: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
  },
});
