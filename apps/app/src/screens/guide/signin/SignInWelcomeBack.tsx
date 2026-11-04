import { StyleSheet, View } from "react-native";

import type { RememberedSignInMethod } from "@mobile/auth/rememberedSignIn";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { GuideButton } from "@mobile/design/guide/GuideControls";
import { GText } from "@mobile/design/guide/GuideText";
import { type GuidePalette } from "@mobile/design/guide/guideTokens";
import { useGuide, useGuideStyles } from "@mobile/design/guide/useGuide";
import { useCopy } from "@mobile/i18n/useCopy";
import type { AuthV2Provider } from "@mobile/screens/v2/auth/authV2ViewModel";
import { User } from "@mobile/theme/icons";

import { welcomeInitial } from "./signInB1";
import { SIGN_IN_B1_COPY as COPY } from "./signInB1Copy";

/** What the screen hands the guide when this phone remembers a member (flag `signin-b1-v1`). */
export type SignInReturning = {
  /** First name only; null when none was kept. */
  name: string | null;
  method: RememberedSignInMethod;
  /** "Not <name>? Use another account": take it off the phone. */
  onForget(): void;
};

/**
 * Welcome back (B1, owner 2026-10-24; canvas "B1-WelcomeBack"): the Sign in
 * tab of a phone that remembers its last member opens on this instead of the
 * form. The member's initial, "Welcome back, <first name>", the way they used
 * last time, and one button to use it again; "Use another way" opens the
 * normal form, and "Not <name>?" forgets them. No Face ID: biometric unlock
 * only guards a session still stored on the phone, and after a sign-out there
 * is none. Presentation only: what each tap does is the guide's to decide.
 */
export function SignInWelcomeBack({
  agreed,
  busy,
  disabled,
  onAnotherWay,
  onContinue,
  onNotYou,
  provider,
  returning,
}: {
  /** Both ticks already given: the note about the sheet is not needed. */
  agreed: boolean;
  busy: boolean;
  disabled: boolean;
  onAnotherWay(): void;
  onContinue(): void;
  onNotYou(): void;
  /** The provider to use again, when the method is one; null for phone or email. */
  provider: AuthV2Provider | null;
  returning: SignInReturning;
}) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const { method, name } = returning;

  const lastTime = provider
    ? tc(COPY.lastProvider, { provider: provider.label })
    : tc(method === "email" ? COPY.lastEmail : COPY.lastPhone);
  const continueLabel = provider
    ? tc("Continue with {provider}", { provider: provider.label })
    : tc(method === "email" ? COPY.continueEmail : COPY.continuePhone);

  return (
    <View style={styles.root} testID="guide-signin-welcome">
      <View style={styles.avatar} testID="guide-signin-welcome-avatar">
        {name ? (
          <GText bold color={g.greenText} size={28}>
            {welcomeInitial(name)}
          </GText>
        ) : (
          <User color={g.greenText} size={36} />
        )}
      </View>
      <GText accessibilityRole="header" bold size={22} style={styles.centre}>
        {name ? tc(COPY.welcomeNamed, { name }) : tc("Welcome back")}
      </GText>
      <GText color={g.ink2} size={14} style={[styles.centre, styles.lastTime]}>
        {lastTime}
      </GText>
      <GuideButton
        disabled={disabled}
        label={continueLabel}
        loading={busy}
        onPress={onContinue}
        style={styles.continue}
        testID="guide-signin-welcome-continue"
      />
      {agreed ? null : (
        <GText color={g.ink3} size={12} style={[styles.centre, styles.note]}>
          {tc("Next, we'll ask you to tick 2 terms to accept")}
        </GText>
      )}
      <WelcomeLink label={tc(COPY.anotherWay)} onPress={onAnotherWay} />
      <WelcomeLink
        label={name ? tc(COPY.notYouNamed, { name }) : tc(COPY.notYou)}
        onPress={onNotYou}
      />
      <GText color={g.ink3} size={12} style={[styles.centre, styles.kept]}>
        {tc(COPY.keptOnPhone)}
      </GText>
    </View>
  );
}

/** A green underlined link, as "Use email instead" on the form. */
function WelcomeLink({ label, onPress }: { label: string; onPress(): void }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  return (
    <MotionPressable
      accessibilityRole="link"
      hoverLift={false}
      onPress={onPress}
      style={styles.link}
    >
      <GText bold color={g.greenText} size={14} style={styles.underline}>
        {label}
      </GText>
    </MotionPressable>
  );
}

const createStyles = (g: GuidePalette) =>
  StyleSheet.create({
    avatar: {
      alignItems: "center",
      alignSelf: "center",
      backgroundColor: g.tint,
      borderRadius: 40,
      height: 80,
      justifyContent: "center",
      marginBottom: 16,
      width: 80,
    },
    centre: { textAlign: "center" },
    continue: { marginTop: 24 },
    kept: { marginTop: 16 },
    lastTime: { marginTop: 4 },
    link: {
      alignItems: "center",
      alignSelf: "center",
      justifyContent: "center",
      marginTop: 8,
      minHeight: 44,
    },
    note: { marginTop: 12 },
    root: { marginTop: 24 },
    underline: { textDecorationLine: "underline" },
  });
