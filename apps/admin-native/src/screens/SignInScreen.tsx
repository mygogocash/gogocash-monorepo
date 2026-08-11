import { useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";

import type { AdminSessionState } from "@admin/auth/useAdminSession";
import {
  buttonStyle,
  buttonTextStyle,
  inputStyle,
  screenContentStyle,
  screenStyle,
  space,
  type as typeScale,
  useThemedStyles,
  type AdminTheme,
} from "@admin/theme";

export type SignInScreenProps = {
  state: AdminSessionState;
  onSubmit: (email: string, password: string) => void;
};

export function SignInScreen({ state, onSubmit }: SignInScreenProps) {
  const styles = useThemedStyles(createSignInStyles);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const busy = state.status === "loading";
  const error = state.status === "signed-out" ? state.error : undefined;
  // Recomputed here so the button can LOOK dead, not only behave dead. The
  // condition is the same expression `disabled` already used.
  const blocked = busy || !email.trim() || !password;

  return (
    <View style={styles.container} testID="sign-in-screen">
      <Text style={styles.title}>GoGoCash Admin</Text>

      {error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      ) : null}

      <TextInput
        accessibilityLabel="Email"
        autoCapitalize="none"
        autoComplete="email"
        editable={!busy}
        inputMode="email"
        onChangeText={setEmail}
        placeholder="you@gogocash.co"
        placeholderTextColor={styles.placeholderColor.color}
        style={styles.input}
        testID="sign-in-email"
        value={email}
      />
      <TextInput
        accessibilityLabel="Password"
        autoCapitalize="none"
        editable={!busy}
        onChangeText={setPassword}
        placeholder="Password"
        placeholderTextColor={styles.placeholderColor.color}
        secureTextEntry
        style={styles.input}
        testID="sign-in-password"
        value={password}
      />

      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled: busy }}
        disabled={blocked}
        onPress={() => onSubmit(email.trim(), password)}
        style={blocked ? styles.buttonOff : styles.button}
        testID="sign-in-submit"
      >
        {busy ? (
          <ActivityIndicator />
        ) : (
          <Text style={styles.buttonText}>Sign in</Text>
        )}
      </Pressable>
    </View>
  );
}

/**
 * The button had a radius, padding and `alignItems` but NO `backgroundColor`, so
 * the only control on the only screen an operator can reach while signed out
 * rendered as unframed text on the canvas. Both inputs declared `borderWidth: 1`
 * with no `borderColor`, which React Native resolves to BLACK.
 *
 * It was also `disabled` with no visual change: with an empty email the control
 * looked identical to a live one and simply ignored taps, which reads as a
 * broken app rather than as an incomplete form. `buttonOff` dims it — the same
 * 0.45 the money-path pager uses, where this defect was found first.
 *
 * `justifyContent: "center"` is kept: this screen is a centred card, not a
 * top-aligned list, and `screenContentStyle` does not own vertical placement.
 */
function createSignInStyles(t: AdminTheme) {
  return StyleSheet.create({
    container: {
      ...screenContentStyle(t.layout.screenPadding, t.layout.maxContentWidth),
      ...screenStyle(t.colors),
      gap: space.md,
      justifyContent: "center",
    },
    title: {
      ...typeScale.screenTitle,
      color: t.colors.ink,
      marginBottom: space.sm,
    },
    input: inputStyle(t.colors),
    placeholderColor: { color: t.colors.placeholder },
    button: { ...buttonStyle(t.colors, "primary"), marginTop: space.sm },
    /** A dead button must look dead; `disabled` alone is invisible. */
    buttonOff: {
      ...buttonStyle(t.colors, "primary"),
      marginTop: space.sm,
      opacity: 0.45,
    },
    buttonText: buttonTextStyle(t.colors, "primary"),
    error: { ...typeScale.body, color: t.colors.dangerText },
  });
}
