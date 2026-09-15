import { Link } from "expo-router";
import { View } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { isSpendEnabled } from "@mobile/config/featureFlags";
import { useCopy } from "@mobile/i18n/useCopy";
import { useMarketSpendEnabled } from "@mobile/navigation/appChrome";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { motion } from "@mobile/theme/motion";
import { Text } from "@mobile/theme/AppText";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, spacing, typography } from "@mobile/theme/tokens";

/**
 * Home entry for GoGoSpend. Hidden unless the store flag is on AND the
 * market chrome cell is live. Compiled chrome default is hidden, so this
 * never paints on unlaunched builds.
 */
export function GoGoSpendHomeStrip() {
  const spendLive = useMarketSpendEnabled();
  if (!isSpendEnabled() || !spendLive) {
    return null;
  }
  return <ActiveGoGoSpendHomeStrip />;
}

function ActiveGoGoSpendHomeStrip() {
  const styles = useThemedStyles(createGoGoSpendHomeStripStyles);
  const tc = useCopy();

  return (
    <View style={styles.bannerRow}>
      <Text numberOfLines={2} style={styles.bannerText}>
        {tc("Track spending from MeowJot or Spendee.")}
      </Text>
      <Link asChild href="/spend">
        <MotionPressable
          accessibilityRole="link"
          pressScale={motion.scale.subtlePress}
          style={styles.bannerChangeButton}
        >
          <Text style={styles.bannerChangeText}>{tc("Open GoGoSpend")}</Text>
        </MotionPressable>
      </Link>
    </View>
  );
}

function createGoGoSpendHomeStripStyles(colors: ThemeColors) {
  return {
    bannerRow: {
      alignItems: "center" as const,
      backgroundColor: colors.isDark
        ? "rgba(255, 255, 255, 0.12)"
        : "rgba(255, 255, 255, 0.16)",
      borderRadius: radii.md,
      flexDirection: "row" as const,
      gap: spacing.sm,
      marginTop: spacing.sm,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.xs,
    },
    bannerText: {
      color: "rgba(255, 255, 255, 0.88)",
      flex: 1,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: typography.bodyWeight,
      minWidth: 0,
    },
    bannerChangeButton: {
      paddingVertical: 4,
    },
    bannerChangeText: {
      color: colors.onPrimary,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "600" as const,
    },
  };
}
