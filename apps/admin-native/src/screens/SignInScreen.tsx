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

export type SignInScreenProps = {
  state: AdminSessionState;
  onSubmit: (email: string, password: string) => void;
};

export function SignInScreen({ state, onSubmit }: SignInScreenProps) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const busy = state.status === "loading";
  const error = state.status === "signed-out" ? state.error : undefined;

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
        secureTextEntry
        style={styles.input}
        testID="sign-in-password"
        value={password}
      />

      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled: busy }}
        disabled={busy || !email.trim() || !password}
        onPress={() => onSubmit(email.trim(), password)}
        style={styles.button}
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

const styles = StyleSheet.create({
  container: { flex: 1, gap: 12, justifyContent: "center", padding: 24 },
  title: { fontSize: 24, fontWeight: "600", marginBottom: 8 },
  input: { borderRadius: 8, borderWidth: 1, padding: 12 },
  button: { alignItems: "center", borderRadius: 8, marginTop: 8, padding: 14 },
  buttonText: { fontSize: 16, fontWeight: "600" },
  error: { fontSize: 14 },
});
