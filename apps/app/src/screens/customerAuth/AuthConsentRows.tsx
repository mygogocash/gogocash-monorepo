import { Link } from "expo-router";
import type {
  ComponentProps,
  Dispatch,
  RefObject,
  SetStateAction,
} from "react";
import { Animated, Pressable, View } from "react-native";

import {
  AGE_ATTESTATION_ROW_TEST_ID,
  LEGAL_CONSENT_ROW_TEST_ID,
} from "@mobile/auth/consentFocus";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { webAuthPage } from "@mobile/design/webDesignParity";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { Check } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

import {
  createAuthScreenStyles,
  webConsentCheckboxFocusStyle,
  webConsentCheckboxGlowStyle,
  webConsentCheckboxMotionStyle,
} from "./customerAuthStyles";

type AnimatedViewStyle = ComponentProps<typeof Animated.View>["style"];

/**
 * The privacy notice + terms consent row shared by the phone and email forms.
 * Presentation only: the checked state, focus state and the row ref (used by the
 * blocked-tap scroll) all belong to CustomerAuthScreen.
 */
export function AuthPrivacyConsentRow({
  consentCheckmarkMotion,
  consentRowAccessibilityHint,
  legalConsentAccessibilityLabel,
  legalConsentFocused,
  privacyAccepted,
  privacyConsentError,
  privacyRowRef,
  setLegalConsentFocused,
  togglePrivacyAccepted,
  usesMobileFormLayout,
}: {
  consentCheckmarkMotion: AnimatedViewStyle;
  consentRowAccessibilityHint: string | undefined;
  legalConsentAccessibilityLabel: string;
  legalConsentFocused: boolean;
  privacyAccepted: boolean;
  privacyConsentError: boolean;
  privacyRowRef: RefObject<View | null>;
  setLegalConsentFocused: Dispatch<SetStateAction<boolean>>;
  togglePrivacyAccepted: () => void;
  usesMobileFormLayout: boolean;
}) {
  const styles = useThemedStyles(createAuthScreenStyles);
  const tc = useCopy();
  const { colors } = useTheme();

  return (
    <Pressable
      accessible={false}
      focusable={false}
      onPress={togglePrivacyAccepted}
      style={[
        styles.privacyWrap,
        usesMobileFormLayout ? styles.privacyWrapMobile : null,
        privacyConsentError ? styles.privacyWrapError : null,
      ]}
      ref={privacyRowRef}
      testID={LEGAL_CONSENT_ROW_TEST_ID}
    >
      <MotionPressable
        accessibilityLabel={legalConsentAccessibilityLabel}
        // Native-only. RN has no cross-platform aria-describedby
        // (accessibilityLabelledBy is Android-only and means label),
        // so the hint is how a VoiceOver/TalkBack user on the
        // checkbox learns it gates sign-in.
        accessibilityHint={consentRowAccessibilityHint}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: privacyAccepted }}
        aria-checked={privacyAccepted}
        hoverLift={false}
        onBlur={() => setLegalConsentFocused(false)}
        onFocus={() => setLegalConsentFocused(true)}
        onPress={(event) => {
          event.stopPropagation();
          togglePrivacyAccepted();
        }}
        pressScale={motion.scale.subtlePress}
        style={styles.legalConsentCheckboxControl}
      >
        <View
          style={[
            styles.checkbox,
            webConsentCheckboxMotionStyle,
            privacyAccepted ? styles.checkboxChecked : null,
            privacyAccepted ? webConsentCheckboxGlowStyle : null,
            legalConsentFocused ? styles.checkboxFocused : null,
            legalConsentFocused ? webConsentCheckboxFocusStyle : null,
          ]}
          testID="legal-consent-checkbox-mark"
        >
          <Animated.View style={consentCheckmarkMotion}>
            <Check color={colors.white} size={14} weight="bold" />
          </Animated.View>
        </View>
      </MotionPressable>
      <View
        style={[
          styles.privacyCopy,
          usesMobileFormLayout ? styles.privacyCopyMobile : null,
        ]}
      >
        <Text style={styles.privacyText}>{tc(webAuthPage.privacyLead)} </Text>
        <Link asChild href="/privacy-notice">
          <Pressable
            accessibilityRole="link"
            onPress={(event) => event.stopPropagation()}
          >
            <Text style={styles.privacyLink}>
              {tc(webAuthPage.privacyNoticeLabel)}
            </Text>
          </Pressable>
        </Link>
        <Text style={styles.privacyText}>
          {` ${tc(webAuthPage.legalConsentJoiner)} `}
        </Text>
        <Link asChild href="/terms-of-service">
          <Pressable
            accessibilityRole="link"
            onPress={(event) => event.stopPropagation()}
          >
            <Text style={styles.privacyLink}>
              {tc(webAuthPage.termsOfServiceLabel)}
            </Text>
          </Pressable>
        </Link>
      </View>
    </Pressable>
  );
}

/** Terms §3.1 Thai majority attestation row. Presentation only. */
export function AuthAgeAttestationRow({
  ageAttested,
  ageCheckmarkMotion,
  ageConsentError,
  consentRowAccessibilityHint,
  setAgeAttested,
  usesMobileFormLayout,
}: {
  ageAttested: boolean;
  ageCheckmarkMotion: AnimatedViewStyle;
  ageConsentError: boolean;
  consentRowAccessibilityHint: string | undefined;
  setAgeAttested: Dispatch<SetStateAction<boolean>>;
  usesMobileFormLayout: boolean;
}) {
  const styles = useThemedStyles(createAuthScreenStyles);
  const tc = useCopy();
  const { colors } = useTheme();

  return (
    <MotionPressable
      accessibilityLabel={webAuthPage.ageAttestationLabel}
      accessibilityHint={consentRowAccessibilityHint}
      accessibilityRole="checkbox"
      accessibilityState={{ checked: ageAttested }}
      // RN Web does not map accessibilityState.checked to aria-checked here, so
      // the row announced as a checkbox with NO state. The privacy row already
      // carries the explicit prop; this one was missed. It now gates every
      // sign-in method, so an unreadable state is a dead end for AT users.
      aria-checked={ageAttested}
      hoverLift={false}
      onPress={() => setAgeAttested((attested) => !attested)}
      pressScale={motion.scale.subtlePress}
      style={[
        styles.privacyWrap,
        usesMobileFormLayout ? styles.privacyWrapMobile : null,
        ageConsentError ? styles.privacyWrapError : null,
      ]}
      testID={AGE_ATTESTATION_ROW_TEST_ID}
    >
      <View style={styles.checkboxHitArea}>
        <View
          style={[
            styles.checkbox,
            webConsentCheckboxMotionStyle,
            ageAttested ? styles.checkboxChecked : null,
            ageAttested ? webConsentCheckboxGlowStyle : null,
          ]}
        >
          <Animated.View style={ageCheckmarkMotion}>
            <Check color={colors.white} size={14} weight="bold" />
          </Animated.View>
        </View>
      </View>
      <View
        style={[
          styles.privacyCopy,
          usesMobileFormLayout ? styles.privacyCopyMobile : null,
        ]}
      >
        <Text style={styles.privacyText}>
          {tc(webAuthPage.ageAttestationLabel)}
        </Text>
      </View>
    </MotionPressable>
  );
}
