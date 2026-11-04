import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { GText } from "@mobile/design/guide/GuideText";
import { type GuidePalette } from "@mobile/design/guide/guideTokens";
import { useCopy } from "@mobile/i18n/useCopy";
import { TextInput } from "@mobile/theme/AppText";
import { Eye, EyeSlash } from "@mobile/theme/icons";
import { useGuide, useGuideStyles } from "@mobile/design/guide/useGuide";

export type SignInEmailProps = {
  value: string;
  onChangeText(value: string): void;
  password: string;
  onPasswordChange(value: string): void;
  /** The screen's own email mode: true on email sign-up. */
  signUp: boolean;
  onModeChange(signUp: boolean): void;
  /** Already translated. */
  errorText: string | null;
  /** Both boxes filled: the ticks are asked for on the sheet. */
  canSubmit: boolean;
  busy: boolean;
  disabled: boolean;
  onSubmit(): void;
  onForgotPassword(): void;
  onUsePhone(): void;
};

/**
 * Email instead of phone (owner picked A, 2026-10-09; canvas "อีเมล ·
 * เข้าสู่ระบบ / สมัครสมาชิก" A1–A2): the same page, only the phone box swaps
 * for an email box and a password box with an eye. "Forgot password?" sits
 * under them on the Sign in tab only.
 */
export function SignInEmailFields({ email }: { email: SignInEmailProps }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();

  return (
    <View style={styles.fields}>
      <SignInEmailBox
        disabled={email.disabled}
        onChangeText={email.onChangeText}
        value={email.value}
      />
      <SignInPasswordBox
        disabled={email.disabled}
        label={tc("Password")}
        newPassword={email.signUp}
        onChangeText={email.onPasswordChange}
        value={email.password}
      />
      {email.signUp ? null : (
        <MotionPressable
          hoverLift={false}
          accessibilityRole="link"
          disabled={email.disabled}
          onPress={email.onForgotPassword}
          style={styles.forgot}
        >
          <GText
            bold
            color={g.greenText}
            size={14}
            style={styles.underline}
          >
            {tc("Forgot password?")}
          </GText>
        </MotionPressable>
      )}
      {email.errorText ? (
        <GText accessibilityRole="alert" color={g.red} size={12}>
          {email.errorText}
        </GText>
      ) : null}
    </View>
  );
}

/** The email box with its label (also the reset step's only box). */
export function SignInEmailBox({
  disabled,
  onChangeText,
  value,
}: {
  disabled: boolean;
  onChangeText(value: string): void;
  value: string;
}) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const [focused, setFocused] = useState(false);
  return (
    <View style={styles.field}>
      <GText bold size={14}>
        {tc("Email address")}
      </GText>
      <View style={[styles.box, edge(g, focused || value.length > 0)]}>
        <TextInput
          accessibilityLabel={tc("Email address")}
          autoCapitalize="none"
          autoComplete="email"
          editable={!disabled}
          inputMode="email"
          keyboardType="email-address"
          onBlur={() => setFocused(false)}
          onChangeText={onChangeText}
          onFocus={() => setFocused(true)}
          placeholder={tc("Email address")}
          placeholderTextColor={g.ink3}
          // The box's own edge turns green; the browser's focus ring stays off (as GuideSearch).
          style={[styles.input, { outlineStyle: "none" } as never]}
          testID="guide-signin-email"
          textContentType="emailAddress"
          value={value}
        />
      </View>
    </View>
  );
}

/** A 52 password box with its label and an eye to show what was typed. */
export function SignInPasswordBox({
  disabled,
  label,
  newPassword,
  onChangeText,
  value,
}: {
  disabled: boolean;
  /** Already translated. */
  label: string;
  /** Lets the phone offer a strong password instead of the saved one. */
  newPassword: boolean;
  onChangeText(value: string): void;
  value: string;
}) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const [focused, setFocused] = useState(false);
  const [shown, setShown] = useState(false);
  return (
    <View style={styles.field}>
      <GText bold size={14}>
        {label}
      </GText>
      <View style={[styles.box, edge(g, focused || value.length > 0)]}>
        <TextInput
          accessibilityLabel={label}
          autoCapitalize="none"
          autoComplete={newPassword ? "new-password" : "current-password"}
          editable={!disabled}
          onBlur={() => setFocused(false)}
          onChangeText={onChangeText}
          onFocus={() => setFocused(true)}
          placeholder={label}
          placeholderTextColor={g.ink3}
          secureTextEntry={!shown}
          style={[styles.input, { outlineStyle: "none" } as never]}
          testID="guide-signin-password"
          textContentType={newPassword ? "newPassword" : "password"}
          value={value}
        />
        <MotionPressable
          hoverLift={false}
          accessibilityLabel={tc(shown ? "Hide password" : "Show password")}
          accessibilityRole="button"
          onPress={() => setShown((visible) => !visible)}
          style={styles.eye}
        >
          {shown ? (
            <EyeSlash color={g.ink3} size={20} />
          ) : (
            <Eye color={g.ink3} size={20} />
          )}
        </MotionPressable>
      </View>
    </View>
  );
}

const edge = (g: GuidePalette, lit: boolean) => ({
  borderColor: lit ? g.greenText : g.line,
});

const createStyles = (g: GuidePalette) =>
  StyleSheet.create({
    box: {
      alignItems: "center",
      backgroundColor: g.card,
      borderRadius: 12,
      borderWidth: 1,
      flexDirection: "row",
      height: 52,
    },
    eye: {
      alignItems: "center",
      height: 44,
      justifyContent: "center",
      marginRight: 4,
      width: 44,
    },
    field: {
      gap: 8,
    },
    fields: {
      gap: 16,
      marginTop: 24,
    },
    forgot: {
      alignItems: "center",
      alignSelf: "flex-end",
      justifyContent: "center",
      marginTop: -16,
      minHeight: 44,
    },
    input: {
      color: g.ink,
      flex: 1,
      fontSize: 16,
      height: 50,
      minWidth: 0,
      paddingHorizontal: 16,
    },
    underline: {
      textDecorationLine: "underline",
    },
  });
