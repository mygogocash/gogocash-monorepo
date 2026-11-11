import type { ReactNode } from "react";
import { ActivityIndicator, Image, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { KeyboardAwareScreen } from "@mobile/components/KeyboardAwareScreen";
import { GuideButton } from "@mobile/design/guide/GuideControls";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE_EDGE, type GuidePalette } from "@mobile/design/guide/guideTokens";
import { authEmailErrorMessages } from "@mobile/i18n/toastMessages";
import { useCopy } from "@mobile/i18n/useCopy";
import {
  SignInEmailBox,
  SignInPasswordBox,
} from "@mobile/screens/guide/signin/SignInEmailFields";
import { CheckCircle, Lock } from "@mobile/theme/icons";
import { useGuide, useGuideStyles } from "@mobile/design/guide/useGuide";

import logoMarkImage from "../../../../assets/nav/logo.png";
import { isLongEnough } from "./resetLinkModel";

export type ResetLinkView =
  | { state: "checking" }
  | {
      state: "form";
      email: string;
      password: string;
      onPasswordChange(value: string): void;
      /** Already translated (a failed save); null otherwise. */
      errorText: string | null;
      busy: boolean;
      onSubmit(): void;
    }
  | { state: "done"; onSignIn(): void }
  | {
      state: "dead";
      email: string;
      onEmailChange(value: string): void;
      onAskAgain(): void;
    };

/**
 * The page a reset email's button opens, design A (owner picked 2026-10-09;
 * canvas "ลิงก์ตั้งรหัสผ่านใหม่ · แบบใหม่" A1–A2 and the shared old-link page).
 * Our look in place of Google's page: logo, lock, title, who it is for, one
 * password box with the 6-character rule ticking green, Save; then a check,
 * "Password updated" and Sign in. Presentation only (ResetLinkRoute decides).
 */
export function ResetLinkGuide({ view }: { view: ResetLinkView }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const insets = useSafeAreaInsets();
  return (
    <View style={styles.root} testID="reset-link-screen">
      <KeyboardAwareScreen
        contentContainerStyle={[
          styles.page,
          { paddingBottom: insets.bottom + 40, paddingTop: insets.top + 32 },
        ]}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.column}>
          <Image
            accessibilityIgnoresInvertColors
            accessibilityLabel="GoGoCash"
            alt="GoGoCash"
            source={logoMarkImage}
            style={styles.logo}
          />
          {view.state === "checking" ? (
            <ActivityIndicator
              color={g.greenText}
              style={styles.spinner}
              testID="reset-link-checking"
            />
          ) : view.state === "form" ? (
            <FormStep view={view} />
          ) : view.state === "done" ? (
            <DoneStep onSignIn={view.onSignIn} />
          ) : (
            <DeadStep view={view} />
          )}
        </View>
      </KeyboardAwareScreen>
    </View>
  );
}

function FormStep({ view }: { view: Extract<ResetLinkView, { state: "form" }> }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const met = isLongEnough(view.password);
  const [forBefore, forAfter = ""] = tc("For {email}").split("{email}");
  return (
    <>
      <Disc>
        <Lock color={g.green} size={28} />
      </Disc>
      <GText accessibilityRole="header" bold size={22} style={styles.centre}>
        {tc("Reset your password")}
      </GText>
      <GText
        color={g.ink2}
        size={14}
        style={[styles.centre, styles.under]}
        testID="reset-link-for"
      >
        {forBefore}
        <GText bold size={14}>
          {view.email}
        </GText>
        {forAfter}
      </GText>
      <View style={styles.field}>
        <SignInPasswordBox
          disabled={view.busy}
          label={tc("Your new password")}
          newPassword
          onChangeText={view.onPasswordChange}
          value={view.password}
        />
        <View
          // @ts-expect-error RN Web dataSet → data-met (green once 6 characters are in)
          dataSet={{ met: met ? "true" : "false" }}
          style={styles.rule}
          testID="reset-link-rule"
        >
          <CheckCircle
            color={met ? g.greenText : g.ink3}
            size={16}
            weight={met ? "fill" : "regular"}
          />
          <GText color={met ? g.greenText : g.ink3} size={12}>
            {tc(authEmailErrorMessages.weakPassword)}
          </GText>
        </View>
        {view.errorText ? (
          <GText accessibilityRole="alert" color={g.red} size={12}>
            {view.errorText}
          </GText>
        ) : null}
      </View>
      <GuideButton
        disabled={!met}
        label={tc("Save new password")}
        loading={view.busy}
        onPress={view.onSubmit}
        style={styles.button}
        testID="reset-link-save"
      />
    </>
  );
}

function DoneStep({ onSignIn }: { onSignIn(): void }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  return (
    <>
      <Disc>
        <CheckCircle color={g.green} size={28} />
      </Disc>
      <GText accessibilityRole="header" bold size={22} style={styles.centre}>
        {tc("Password updated")}
      </GText>
      <GText
        color={g.ink2}
        size={14}
        style={[styles.centre, styles.under]}
      >
        {tc("Use it next time you sign in.")}
      </GText>
      <GuideButton
        haptic="navigate"
        label={tc("Sign in")}
        onPress={onSignIn}
        style={styles.button}
        testID="reset-link-sign-in"
      />
    </>
  );
}

function DeadStep({ view }: { view: Extract<ResetLinkView, { state: "dead" }> }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  return (
    <>
      <Disc top={32}>
        <Lock color={g.green} size={28} />
      </Disc>
      <GText accessibilityRole="header" bold size={20} style={styles.centre}>
        {tc("This link has expired or was already used")}
      </GText>
      <GText
        color={g.ink2}
        size={14}
        style={[styles.centre, styles.under]}
      >
        {tc(
          "Enter the email address for your account and we will send you a link to set a new password.",
        )}
      </GText>
      <View style={styles.field}>
        <SignInEmailBox
          disabled={false}
          onChangeText={view.onEmailChange}
          value={view.email}
        />
      </View>
      <GuideButton
        disabled={view.email.trim().length === 0}
        haptic="navigate"
        label={tc("Request a new link")}
        onPress={view.onAskAgain}
        style={styles.button}
        testID="reset-link-ask-again"
      />
    </>
  );
}

function Disc({ children, top = 24 }: { children: ReactNode; top?: number }) {
  const styles = useGuideStyles(createStyles);
  return <View style={[styles.disc, { marginTop: top }]}>{children}</View>;
}

const createStyles = (g: GuidePalette) =>
  StyleSheet.create({
    button: { marginTop: 24 },
    centre: { alignSelf: "center", textAlign: "center" },
    column: { alignSelf: "center", maxWidth: 480, width: "100%" },
    disc: {
      alignItems: "center",
      alignSelf: "center",
      backgroundColor: g.tint,
      borderRadius: 999,
      height: 56,
      justifyContent: "center",
      marginBottom: 16,
      width: 56,
    },
    field: { gap: 8, marginTop: 24 },
    logo: { alignSelf: "center", borderRadius: 12, height: 48, width: 48 },
    page: { paddingHorizontal: GUIDE_EDGE },
    root: { backgroundColor: g.page, flex: 1 },
    rule: { alignItems: "center", flexDirection: "row", gap: 8 },
    spinner: { marginTop: 48 },
    under: { marginTop: 8 },
  });
