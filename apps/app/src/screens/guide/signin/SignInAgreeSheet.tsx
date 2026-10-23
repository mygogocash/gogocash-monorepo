import { Link } from "expo-router";
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { motion } from "@mobile/theme/motion";
import { GuideButton } from "@mobile/design/guide/GuideControls";
import { GuideSheet } from "@mobile/design/guide/GuideSheet";
import { GText } from "@mobile/design/guide/GuideText";
import { type GuidePalette } from "@mobile/design/guide/guideTokens";
import { webAuthPage } from "@mobile/design/webDesignParity";
import { useCopy } from "@mobile/i18n/useCopy";
import { Check } from "@mobile/theme/icons";
import { useGuide, useGuideStyles } from "@mobile/design/guide/useGuide";

import type { SignInGuideProps } from "./SignInGuide";
import { acceptAllFlips, isSignInAgreed } from "./signInGuideModel";

/**
 * The sheet that asks for the 2 required ticks (canvas B2–B3): "Accept all",
 * the privacy notice + terms line and the age line, then "Accept and sign in"
 * (or "… sign up" on the Sign up tab), which stays off until both are ticked.
 * The boxes are the screen's own consent state, so the evidence sent at
 * sign-up is what the old page sent.
 */
export function SignInAgreeSheet({
  consent,
  onAccept,
  onClose,
  onDismissed,
  signUp,
  visible,
}: {
  consent: SignInGuideProps["consent"];
  onAccept(): void;
  onClose(): void;
  /** iOS: the sheet has finished closing, so a held native sign-in can present. */
  onDismissed(): void;
  signUp: boolean;
  visible: boolean;
}) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const agreed = isSignInAgreed(consent);
  const acceptAll = () => {
    const flips = acceptAllFlips(consent);
    if (flips.privacy) consent.onTogglePrivacy();
    if (flips.age) consent.onToggleAge();
  };
  const privacyLabel = [
    tc(webAuthPage.privacyLead),
    tc(webAuthPage.privacyNoticeLabel),
    tc(webAuthPage.legalConsentJoiner),
    tc(webAuthPage.termsOfServiceLabel),
  ].join(" ");

  return (
    <GuideSheet
      gap={0}
      headGap={12}
      onClose={onClose}
      onDismissed={onDismissed}
      testID="guide-signin-agree-sheet"
      title={tc(signUp ? "Before you sign up" : "Before you sign in")}
      // Mounted while a sign-in is held; on iOS it stays mounted through its fade-out.
      visible={visible}
    >
      <GText color={g.ink2} size={14}>
        {tc(
          signUp
            ? "Please tick both to sign up"
            : "Please tick both to sign in",
        )}
      </GText>
      <View style={styles.card}>
        <TickRow
          checked={agreed}
          label={tc("Accept all")}
          onPress={acceptAll}
          pad={14}
        >
          <GText bold size={16} style={styles.rowText}>
            {tc("Accept all")}
          </GText>
        </TickRow>
        <View style={styles.rule} />
        <TickRow
          checked={consent.privacyAccepted}
          label={privacyLabel}
          onPress={consent.onTogglePrivacy}
        >
          <GText size={14} style={styles.rowText}>
            {`${tc(webAuthPage.privacyLead)} `}
            <LegalLink href="/privacy-notice" onPress={onClose}>
              {tc(webAuthPage.privacyNoticeLabel)}
            </LegalLink>
            {` ${tc(webAuthPage.legalConsentJoiner)} `}
            <LegalLink href="/terms-of-service" onPress={onClose}>
              {tc(webAuthPage.termsOfServiceLabel)}
            </LegalLink>
          </GText>
        </TickRow>
        <TickRow
          checked={consent.ageAttested}
          label={tc(webAuthPage.ageAttestationLabel)}
          onPress={consent.onToggleAge}
        >
          <GText size={14} style={styles.rowText}>
            {tc(webAuthPage.ageAttestationLabel)}
          </GText>
        </TickRow>
      </View>
      <GuideButton
        disabled={!agreed}
        label={tc(signUp ? "Accept and sign up" : "Accept and sign in")}
        onPress={onAccept}
        testID="guide-signin-accept"
      />
    </GuideSheet>
  );
}

/** One tick row: a 24 box (6 corners) and its words; the whole row is the checkbox. */
function TickRow({
  checked,
  children,
  label,
  onPress,
  pad = 12,
}: {
  checked: boolean;
  children: ReactNode;
  label: string;
  onPress(): void;
  pad?: number;
}) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  return (
    <MotionPressable
      hoverLift={false}
      pressScale={motion.scale.subtlePress}
      accessibilityLabel={label}
      accessibilityRole="checkbox"
      accessibilityState={{ checked }}
      aria-checked={checked}
      onPress={onPress}
      style={[styles.row, { paddingVertical: pad }]}
    >
      <View style={[styles.box, checked ? styles.boxOn : styles.boxOff]}>
        {checked ? <Check color={g.white} size={16} weight="bold" /> : null}
      </View>
      {children}
    </MotionPressable>
  );
}

/** The privacy notice and terms open their own pages (closing the sheet first). */
function LegalLink({
  children,
  href,
  onPress,
}: {
  children: string;
  href: "/privacy-notice" | "/terms-of-service";
  onPress(): void;
}) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  return (
    <Link asChild href={href}>
      <GText
        accessibilityRole="link"
        bold
        color={g.greenText}
        onPress={(event) => {
          // A link inside the tick row must not tick the box as well.
          event.stopPropagation();
          onPress();
        }}
        size={14}
        style={styles.link}
      >
        {children}
      </GText>
    </Link>
  );
}

const createStyles = (g: GuidePalette) =>
  StyleSheet.create({
    box: {
      alignItems: "center",
      borderRadius: 6,
      borderWidth: 2,
      height: 24,
      justifyContent: "center",
      width: 24,
    },
    boxOff: { backgroundColor: g.card, borderColor: g.lineStrong },
    boxOn: { backgroundColor: g.button, borderColor: g.button },
    card: {
      borderColor: g.line,
      borderRadius: 16,
      borderWidth: 1,
      marginBottom: 24,
      marginTop: 16,
      paddingHorizontal: 16,
      paddingVertical: 4,
    },
    link: { textDecorationLine: "underline" },
    row: {
      alignItems: "flex-start",
      flexDirection: "row",
      gap: 12,
      minHeight: 44,
    },
    rowText: { flex: 1, paddingTop: 2 },
    rule: { backgroundColor: g.line, height: 1 },
  });
