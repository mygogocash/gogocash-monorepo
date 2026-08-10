import * as Linking from "expo-linking";
import { Link } from "expo-router";
import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text } from "react-native";

import { webAdminUrl } from "@admin/migration/migrationGate";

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

const styles = StyleSheet.create({
  container: { gap: 16, padding: 20 },
  title: { fontSize: 22, fontWeight: "600" },
  body: { fontSize: 14, lineHeight: 21 },
  button: {
    alignSelf: "flex-start",
    backgroundColor: "#111",
    borderRadius: 6,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  buttonLabel: { color: "#fff", fontSize: 15, fontWeight: "600" },
  url: { fontSize: 13 },
  back: { fontSize: 15, paddingVertical: 6 },
});
