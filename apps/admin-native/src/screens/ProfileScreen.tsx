import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";

import type { AdminSessionState } from "@admin/auth/useAdminSession";
import { ThemePicker } from "@admin/settings/ThemePicker";
import {
  buttonStyle,
  buttonTextStyle,
  screenContentStyle,
  screenStyle,
  space,
  type as typeScale,
  useThemedStyles,
  type AdminTheme,
} from "@admin/theme";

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
  const styles = useThemedStyles(createProfileStyles);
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

      <ThemePicker />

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

function createProfileStyles(t: AdminTheme) {
  return StyleSheet.create({
    container: {
      ...screenContentStyle(t.layout.screenPadding, t.layout.maxContentWidth),
      ...screenStyle(t.colors),
      gap: space.xs,
    },
    label: { ...typeScale.label, color: t.colors.inkMuted, marginTop: space.sm },
    value: { ...typeScale.subtitle, color: t.colors.ink },
    meta: { ...typeScale.value, color: t.colors.inkMuted },
    note: {
      ...typeScale.caption,
      color: t.colors.inkSubtle,
      marginTop: space.lg,
    },
    // Was a hardcoded crimson literal — the last real one outside the palette.
    error: {
      ...typeScale.value,
      color: t.colors.dangerText,
      marginTop: space.lg,
    },
    // Sign out is a 44pt control, not a 14pt-padded box.
    button: { ...buttonStyle(t.colors, "secondary"), marginTop: space.xl },
    buttonText: buttonTextStyle(t.colors, "secondary"),
  });
}
