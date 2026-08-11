import * as Linking from "expo-linking";
import { Link } from "expo-router";
import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text } from "react-native";

import { webAdminUrl } from "@admin/migration/migrationGate";
import {
  buttonStyle,
  buttonTextStyle,
  control,
  space,
  type as typeScale,
  useThemedStyles,
  type AdminTheme,
} from "@admin/theme";

export type WebFallbackScreenProps = {
  /** Registry pattern the gate refused, e.g. "/withdraw/[id]". */
  pattern: string;
  /** The resolver's reason, shown verbatim so the gate is auditable in the field. */
  reason: string;
  /** Resolved pathname for the outbound URL, e.g. "/withdraw/abc123". */
  pathname: string;
  /** Test/profile override; production reads EXPO_PUBLIC_ADMIN_WEB_URL. */
  webAdminBaseUrl?: string;
};

/**
 * Rendered in place of the navigator when the migration gate resolves a route
 * to the web admin. The handoff goes to the system browser on purpose: the
 * operator signs in with the web admin's own session there, and no session
 * material ever rides on the URL.
 */
export function WebFallbackScreen({
  pattern,
  reason,
  pathname,
  webAdminBaseUrl,
}: WebFallbackScreenProps) {
  const styles = useThemedStyles(createWebFallbackStyles);
  const [openFailed, setOpenFailed] = useState(false);
  const url = webAdminUrl(pathname, webAdminBaseUrl);
  const handleOpenWebAdmin = async () => {
    setOpenFailed(false);
    try {
      await Linking.openURL(url);
    } catch {
      setOpenFailed(true);
    }
  };

  return (
    <ScrollView
      contentContainerStyle={styles.container}
      testID="web-fallback-screen"
    >
      <Text accessibilityRole="header" style={styles.title}>
        This screen opens in the web admin
      </Text>
      <Text style={styles.body}>
        {pattern}: {reason}.
      </Text>
      <Pressable
        accessibilityRole="button"
        onPress={handleOpenWebAdmin}
        style={styles.button}
        testID="web-fallback-open"
      >
        <Text style={styles.buttonLabel}>Open in web admin</Text>
      </Pressable>
      {openFailed ? (
        <Text style={styles.body}>
          Could not open a browser. Visit this address:
        </Text>
      ) : null}
      <Text selectable style={styles.url}>
        {url}
      </Text>
      <Link href="/" style={styles.back}>
        Back to directory
      </Link>
    </ScrollView>
  );
}

function createWebFallbackStyles(t: AdminTheme) {
  return StyleSheet.create({
    container: {
      backgroundColor: t.colors.canvas,
      flexGrow: 1,
      gap: space.lg,
      padding: t.layout.screenPadding,
    },
    title: { ...typeScale.sectionTitle, color: t.colors.ink },
    body: { ...typeScale.value, color: t.colors.inkMuted },
    // Was a hardcoded #111 slab with #fff text — the app's only styled button,
    // and the last colour literal outside the palette.
    button: { ...buttonStyle(t.colors, "primary"), alignSelf: "flex-start" },
    buttonLabel: buttonTextStyle(t.colors, "primary"),
    // Selectable so an operator can copy it when the browser handoff fails.
    url: { ...typeScale.body, color: t.colors.inkMuted },
    // An expo-router <Link> is a tap target even though it renders as text. This
    // was ~27pt (15pt type + 6pt padding); the floor is 44.
    back: {
      ...typeScale.action,
      color: t.colors.accentText,
      minHeight: control.minTouch,
      paddingVertical: space.md,
      textDecorationLine: "underline",
    },
  });
}
