import { StyleSheet, Text, View } from "react-native";

import { ProfileAvatarImage } from "@mobile/components/ProfileAvatarImage";
import { useThemeColors } from "@mobile/theme/ThemeProvider";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useCopy } from "@mobile/i18n/useCopy";

/**
 * "Nok invited you" — shown at the top of the sign-up form when this device
 * arrived from an invite link.
 *
 * Founder decision 2026-08-31: the picture and the username, and nothing else.
 * No reward promise, no counts, no "you both get X" — partly because the reward
 * is governed by switches this screen cannot see, and a promise the product may
 * refuse to keep is worse than saying nothing.
 *
 * Renders nothing without a username, so every failure in the lookup behind it
 * degrades to the plain form rather than a half-drawn card.
 */
export function ReferrerInviteCard({
  avatarUrl,
  username,
}: {
  avatarUrl: string | null;
  username: string | null | undefined;
}) {
  const colors = useThemeColors();
  const tc = useCopy();
  const styles = createStyles(colors);
  const name = username?.trim();

  if (!name) {
    return null;
  }

  return (
    <View
      accessibilityRole="summary"
      style={styles.card}
      testID="referrer-invite-card"
    >
      <ProfileAvatarImage
        accessibilityLabel={tc(`${name}'s profile picture`)}
        avatarUrl={avatarUrl}
        size={40}
      />
      <Text numberOfLines={2} style={styles.text}>
        <Text style={styles.name}>{name}</Text>
        {tc(" invited you")}
      </Text>
    </View>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    card: {
      alignItems: "center",
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: 14,
      borderWidth: 1,
      flexDirection: "row",
      gap: 12,
      marginBottom: 16,
      paddingHorizontal: 14,
      paddingVertical: 12,
      width: "100%",
    },
    name: {
      color: colors.ink,
      fontWeight: "700",
    },
    text: {
      color: colors.muted,
      flexShrink: 1,
      fontSize: 15,
      lineHeight: 20,
    },
  });
