import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE } from "@mobile/design/guide/guideTokens";
import { useCopy } from "@mobile/i18n/useCopy";
import { TextInput } from "@mobile/theme/AppText";
import { Eye, EyeSlash } from "@mobile/theme/icons";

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
  const tc = useCopy();
  const [focus, setFocus] = useState<"email" | "password" | null>(null);
  const [shown, setShown] = useState(false);
  const edge = (lit: boolean) => ({
    borderColor: lit ? GUIDE.greenText : GUIDE.line,
  });

  return (
    <View style={styles.fields}>
      <View style={styles.field}>
        <GText bold size={14}>
          {tc("Email address")}
        </GText>
        <View
          style={[
            styles.box,
            edge(focus === "email" || email.value.length > 0),
          ]}
        >
          <TextInput
            accessibilityLabel={tc("Email address")}
            autoCapitalize="none"
            autoComplete="email"
            editable={!email.disabled}
            inputMode="email"
            keyboardType="email-address"
            onBlur={() => setFocus(null)}
            onChangeText={email.onChangeText}
            onFocus={() => setFocus("email")}
            placeholder={tc("Email address")}
            placeholderTextColor={GUIDE.ink3}
            // The box's own edge turns green; the browser's focus ring stays off (as GuideSearch).
            style={[styles.input, { outlineStyle: "none" } as never]}
            testID="guide-signin-email"
            textContentType="emailAddress"
            value={email.value}
          />
        </View>
      </View>
      <View style={styles.field}>
        <GText bold size={14}>
          {tc("Password")}
        </GText>
        <View
          style={[
            styles.box,
            edge(focus === "password" || email.password.length > 0),
          ]}
        >
          <TextInput
            accessibilityLabel={tc("Password")}
            autoCapitalize="none"
            autoComplete={email.signUp ? "new-password" : "current-password"}
            editable={!email.disabled}
            onBlur={() => setFocus(null)}
            onChangeText={email.onPasswordChange}
            onFocus={() => setFocus("password")}
            placeholder={tc("Password")}
            placeholderTextColor={GUIDE.ink3}
            secureTextEntry={!shown}
            style={[styles.input, { outlineStyle: "none" } as never]}
            testID="guide-signin-password"
            textContentType={email.signUp ? "newPassword" : "password"}
            value={email.password}
          />
          <Pressable
            accessibilityLabel={tc(shown ? "Hide password" : "Show password")}
            accessibilityRole="button"
            onPress={() => setShown((value) => !value)}
            style={styles.eye}
          >
            {shown ? (
              <EyeSlash color={GUIDE.ink3} size={20} />
            ) : (
              <Eye color={GUIDE.ink3} size={20} />
            )}
          </Pressable>
        </View>
      </View>
      {email.signUp ? null : (
        <Pressable
          accessibilityRole="link"
          disabled={email.disabled}
          onPress={email.onForgotPassword}
          style={styles.forgot}
        >
          <GText
            bold
            color={GUIDE.greenText}
            size={14}
            style={styles.underline}
          >
            {tc("Forgot password?")}
          </GText>
        </Pressable>
      )}
      {email.errorText ? (
        <GText accessibilityRole="alert" color={GUIDE.red} size={12}>
          {email.errorText}
        </GText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    alignItems: "center",
    backgroundColor: GUIDE.white,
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
    color: GUIDE.ink,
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
