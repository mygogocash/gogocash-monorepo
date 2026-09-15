import { useEffect, useRef } from "react";
import { Image, StyleSheet, View } from "react-native";
import { useRouter } from "expo-router";

import {
  trackCashbackActivationStarted,
  trackPromotionSelect,
} from "@mobile/analytics/events";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { useCopy } from "@mobile/i18n/useCopy";
import { useLocale } from "@mobile/i18n/LocaleProvider";
import type { LiveSponsoredMission } from "@mobile/quest/sponsoredMissionsResource";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { Text } from "@mobile/theme/AppText";
import { radii, spacing, typography } from "@mobile/theme/tokens";

type SponsoredMissionCardProps = {
  mission: LiveSponsoredMission;
};

/**
 * Quest-board SponsoredMission card (#2465). Satisfiable Sponsored badge
 * chrome (Art owns polish). Tap routes through `/go/{code}` so guest and
 * authed paths reuse Week A mint-on-session / login-then-mint.
 */
export function SponsoredMissionCard({ mission }: SponsoredMissionCardProps) {
  const tc = useCopy();
  const { locale } = useLocale();
  const styles = useThemedStyles(createStyles);
  const router = useRouter();
  const impressed = useRef(false);

  const title =
    locale === "en" && mission.title_en ? mission.title_en : mission.title_th;

  useEffect(() => {
    if (impressed.current) return;
    impressed.current = true;
    trackPromotionSelect(null, {
      promotionId: mission.id,
      promotionName: title,
      creativeSlot: "quest_board_impression",
      destination: `/go/${mission.link_code}`,
    });
  }, [mission.id, mission.link_code, title]);

  const onPress = () => {
    trackPromotionSelect(null, {
      promotionId: mission.id,
      promotionName: title,
      creativeSlot: "quest_board",
      destination: `/go/${mission.link_code}`,
    });
    trackCashbackActivationStarted(null, {
      brandId: mission.id,
      source: "sponsored_quest",
      brandName: title,
    });
    router.push(`/go/${encodeURIComponent(mission.link_code)}` as never);
  };

  return (
    <MotionPressable
      accessibilityRole="button"
      accessibilityLabel={`${tc("Sponsored")}: ${title}`}
      onPress={onPress}
      style={styles.card}
    >
      <View style={styles.badge}>
        <Text style={styles.badgeText}>{tc("Sponsored")}</Text>
      </View>
      <Image
        accessibilityIgnoresInvertColors
        source={{ uri: mission.creative_url }}
        style={styles.creative}
        resizeMode="cover"
      />
      <View style={styles.body}>
        <Text style={styles.title}>{title}</Text>
        <Text style={styles.cta}>{mission.cta_label_th}</Text>
      </View>
    </MotionPressable>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    card: {
      borderRadius: radii.lg,
      overflow: "hidden",
      backgroundColor: colors.card,
      marginBottom: spacing.md,
    },
    badge: {
      position: "absolute",
      top: spacing.sm,
      left: spacing.sm,
      zIndex: 1,
      backgroundColor: colors.ink,
      paddingHorizontal: spacing.sm,
      paddingVertical: 4,
      borderRadius: radii.sm,
    },
    badgeText: {
      fontFamily: typography.family,
      fontSize: typography.caption,
      lineHeight: typography.captionLineHeight,
      color: colors.background,
      fontWeight: "700",
    },
    creative: {
      width: "100%",
      aspectRatio: 16 / 9,
      backgroundColor: colors.fieldMuted,
    },
    body: {
      padding: spacing.md,
      gap: spacing.xs,
    },
    title: {
      fontFamily: typography.family,
      fontSize: typography.body,
      lineHeight: typography.bodyLineHeight,
      color: colors.ink,
      fontWeight: "600",
    },
    cta: {
      fontFamily: typography.family,
      fontSize: typography.body,
      lineHeight: typography.bodyLineHeight,
      color: colors.primary,
      fontWeight: "700",
    },
  });
}
