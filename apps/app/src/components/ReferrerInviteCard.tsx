import { StyleSheet, View } from "react-native";

import { ProfileAvatarImage } from "@mobile/components/ProfileAvatarImage";
import { useThemeColors } from "@mobile/theme/ThemeProvider";
import { Text } from "@mobile/theme/AppText";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useCopy } from "@mobile/i18n/useCopy";

const NAME_SLOT = "{name}";

/**
 * Split the translated sentence around the name so the name keeps its own
 * weight without the sentence being built by concatenation.
 *
 * #2245 — this used to render `{name}` and a separate `tc(" invited you")`
 * fragment. That fixes English word order into the markup: Thai and Vietnamese
 * are free to put the name elsewhere, and a leading-space fragment is not a
 * sentence a translator can work with. Translating the whole sentence and
 * splitting on the placeholder keeps both the styling and the grammar.
 */
function sentenceAroundName(sentence: string): string[] {
  return sentence.split(NAME_SLOT).flatMap((part, index) =>
    index === 0 ? [part] : [NAME_SLOT, part],
  );
}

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
        accessibilityLabel={tc("{name}'s profile picture", { name })}
        avatarUrl={avatarUrl}
        size={40}
      />
      <Text numberOfLines={2} style={styles.text}>
        {sentenceAroundName(tc("{name} invited you")).map((part, index) =>
          part === NAME_SLOT ? (
            <Text key="name" style={styles.name}>
              {name}
            </Text>
          ) : (
            <Text key={`part-${index}`}>{part}</Text>
          ),
        )}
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
      fontSize: 17,
      lineHeight: 20,
    },
  });
