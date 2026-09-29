import { View } from "react-native";

import type { ReferralCardCopy } from "@mobile/api/referralBonusCopy";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import {
  BadgePercent as BadgePercentIcon,
  Share2 as ShareIcon,
} from "@mobile/theme/icons";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

import { createShopDetailScreenStyles } from "./shopDetailStyles";

export function ShopReferralCard({
  onShare,
  referralCopy,
}: {
  onShare: () => void;
  referralCopy: ReferralCardCopy;
}) {
  const styles = useThemedStyles(createShopDetailScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  return (
    <View style={styles.referralCard}>
      <View style={styles.referralIcon}>
        <BadgePercentIcon
          color={colors.primaryDark}
          size={26}
          strokeWidth={2}
        />
      </View>
      <View style={styles.referralCopy}>
        <Text numberOfLines={2} style={styles.referralTitle}>
          {tc(referralCopy.title)}
        </Text>
        <Text numberOfLines={2} style={styles.referralSubtitle}>
          {tc(referralCopy.subtitle)}
        </Text>
        <Text style={styles.referralBody}>{tc(referralCopy.body)}</Text>
      </View>
      <MotionPressable
        accessibilityRole="button"
        hitSlop={{ bottom: 8, left: 8, right: 8, top: 8 }}
        onPress={onShare}
        pressScale={0.98}
        style={styles.shareButton}
      >
        <ShareIcon color={colors.onPrimary} size={16} strokeWidth={2} />
        <Text style={styles.shareButtonText}>
          {tc(referralCopy.actionLabel)}
        </Text>
      </MotionPressable>
    </View>
  );
}
