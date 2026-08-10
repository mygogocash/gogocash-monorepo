import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";

import type { AdminSessionState } from "@admin/auth/useAdminSession";

export type ProfileScreenProps = {
  state: AdminSessionState;
  onSignOut: () => void;
};

/**
 * Shows the ACTUAL signed-in admin, not placeholders.
 *
 * The web /profile renders hardcoded strings — it never reads the session, so
 * every operator sees the same fictional name and email. Porting that verbatim
 * would carry the bug across, so this binds to useAdminSession instead, which
 * already holds the identity returned by native/login.
 *
 * Only identity is shown. The hook deliberately does not expose the access or
 * refresh token, so there is nothing here that could leak one into a screenshot
 * or a support ticket.
 */
export function ProfileScreen({ state, onSignOut }: ProfileScreenProps) {
  if (state.status === "loading") {
    return <ActivityIndicator accessibilityLabel="Loading profile" />;
  }

  if (state.status === "signed-out") {
    return (
      <View style={styles.container}>
        <Text style={styles.meta}>Not signed in.</Text>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <Text style={styles.label}>Admin ID</Text>
      <Text style={styles.value}>{state.identity._id || "—"}</Text>

      <Text style={styles.label}>Role</Text>
      <Text style={styles.value}>{state.identity.role || "—"}</Text>

      <Text style={styles.note}>
        Role is enforced by the API on every request. What you can see here is
        display only.
      </Text>

      {state.error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {state.error}
        </Text>
      ) : null}

      <Pressable
        accessibilityLabel="Sign out of the admin app"
        accessibilityRole="button"
        onPress={onSignOut}
        style={styles.button}
      >
        <Text style={styles.buttonText}>Sign out</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, gap: 6, padding: 16 },
  label: { fontSize: 12, marginTop: 10 },
  value: { fontSize: 16, fontWeight: "500" },
  meta: { fontSize: 14 },
  note: { fontSize: 12, marginTop: 16 },
  error: { color: "#B42318", fontSize: 14, marginTop: 16 },
  button: { alignItems: "center", borderRadius: 8, marginTop: 24, padding: 14 },
  buttonText: { fontSize: 16, fontWeight: "600" },
});
