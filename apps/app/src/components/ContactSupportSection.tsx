import { Linking, StyleSheet, Text, View } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import {
  webContactSupport,
  webLineOfficialFab,
} from "@mobile/design/webDesignParity";
import { useCopy } from "@mobile/i18n/useCopy";
import { type ThemeColors } from "@mobile/theme/colorPalettes";
import {
  ExternalLink as ExternalLinkIcon,
  Headphones as HeadphonesIcon,
} from "@mobile/theme/icons";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { radii, spacing, typography } from "@mobile/theme/tokens";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

function openExternalUrl(url: string) {
  if (typeof window !== "undefined" && typeof window.open === "function") {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  void Linking.openURL(url);
}

/**
 * #1343 — the one Contact Support section.
 *
 * There were two: Wallet had a tall explanatory block (icon + two prose lines +
 * a LINE card with title, subtitle and an external-link affordance) sitting
 * ABOVE the cashback overview, and Missing Orders had a bordered
 * "Get help on LINE" button competing with Submit claim. Both pulled attention
 * toward an admin hand-off before the user had tried the self-service action
 * they came for.
 *
 * This is deliberately ONE compact row: support is a fallback, so it is
 * secondary to the page's primary CTA everywhere it appears. Any new
 * self-service surface should render this rather than invent a third pattern.
 */
export function ContactSupportSection() {
  const styles = useThemedStyles(createContactSupportStyles);
  const { colors } = useTheme();
  const tc = useCopy();

  return (
    <MotionPressable
      accessibilityHint={tc(webContactSupport.subtitle)}
      accessibilityLabel={tc(webContactSupport.title)}
      accessibilityRole="link"
      onPress={() => openExternalUrl(webLineOfficialFab.href)}
      pressScale={0.98}
      style={styles.section}
    >
      <HeadphonesIcon
        color={colors.primaryDark}
        size={20}
        strokeWidth={typography.iconStrokeWidth}
      />
      <View style={styles.copy}>
        <Text numberOfLines={1} style={styles.title}>
          {tc(webContactSupport.title)}
        </Text>
        <Text numberOfLines={1} style={styles.subtitle}>
          {tc(webContactSupport.subtitle)}
        </Text>
      </View>
      <ExternalLinkIcon
        color={colors.muted}
        size={18}
        strokeWidth={typography.iconStrokeWidth}
      />
    </MotionPressable>
  );
}

function createContactSupportStyles(colors: ThemeColors) {
  return StyleSheet.create({
    copy: {
      flex: 1,
      minWidth: 0,
    },
    section: {
      alignItems: "center",
      backgroundColor: colors.fieldMuted,
      borderColor: colors.border,
      borderRadius: radii.md,
      borderWidth: 1,
      flexDirection: "row",
      gap: spacing.sm,
      // Secondary, but still a 44pt+ target — it is a real destination.
      minHeight: 56,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
    },
    subtitle: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.caption,
      lineHeight: typography.captionLineHeight,
    },
    title: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 14,
      fontWeight: "600",
      lineHeight: 19,
    },
  });
}
