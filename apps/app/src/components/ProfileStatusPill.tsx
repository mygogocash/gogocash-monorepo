import { StyleSheet, View } from "react-native";
import Svg, { Path } from "react-native-svg";

import { resolveProfileStatusLabel } from "@mobile/account/profileStatusLabel";
import { isGoGoPassEnabled } from "@mobile/config/featureFlags";
import { useCopy } from "@mobile/i18n/useCopy";
import { isGoGoPassSubscriber } from "@mobile/lib/membershipTier";
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { Text } from "@mobile/theme/AppText";
import { resolveProfileStatusPillForegroundColors } from "@mobile/theme/profileHeroContrast";
import { radii, typography } from "@mobile/theme/tokens";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

/**
 * Status pill under the member name in the profile hero.
 *
 * Geometry and colour come straight from the owner's
 * GoGoCash_E2E_Customer_Card_Shadow.svg (pill 410x76 rx38 on a 1460-wide card
 * = 18pt tall at 343pt, fill #075044, stroke #19C38E, dot r14 #18D49A, label 40
 * = 9.5pt weight 500). Owner call on top of the SVG: a paid member sees only
 * the product name, marked with the GoGoPass gold instead of the mint dot.
 */
export function ProfileStatusPill({
  compact = true,
  tier,
}: {
  readonly compact?: boolean;
  readonly tier?: string;
}) {
  const tc = useCopy();
  const styles = useThemedStyles(createProfileStatusPillStyles);
  const label = resolveProfileStatusLabel(tier);
  const isPaid = isGoGoPassEnabled() && isGoGoPassSubscriber(tier);
  const markerSize = compact ? 6.5 : 8;

  return (
    <View
      accessibilityLabel={isPaid ? `${label} member` : undefined}
      style={[styles.pill, compact ? null : styles.pillWide]}
    >
      {isPaid ? (
        <Svg height={compact ? 9 : 11} viewBox="0 0 12 12" width={compact ? 9 : 11}>
          <Path
            d="M6 1l1.5 3.2L11 5l-2.5 2.5L9 11 6 9.3 3 11l.5-3.5L1 5l3.5-.8L6 1z"
            fill={styles.starColor.color}
          />
        </Svg>
      ) : (
        <View style={[styles.dot, { borderRadius: radii.chip, height: markerSize, width: markerSize }]} />
      )}
      <Text numberOfLines={1} style={[styles.label, compact ? null : styles.labelWide]}>
        {tc(label)}
      </Text>
    </View>
  );
}

function createProfileStatusPillStyles(colors: ThemeColors) {
  const foregrounds = resolveProfileStatusPillForegroundColors(colors);

  return StyleSheet.create({
    pill: {
      alignItems: "center",
      alignSelf: "flex-start",
      backgroundColor: pickThemed(colors, "rgba(255, 255, 255, 0.94)", "#075044"),
      borderColor: pickThemed(colors, "rgba(255, 255, 255, 0.65)", "#19C38E"),
      borderRadius: radii.chip,
      borderWidth: 1,
      boxShadow: pickThemed(colors, "0 2px 8px rgba(16, 53, 34, 0.08)", "0 2px 4px rgba(0, 29, 24, 0.32)"),
      flexDirection: "row",
      flexShrink: 0,
      gap: 6,
      height: 18,
      maxWidth: "100%",
      paddingLeft: 6,
      paddingRight: 8,
    },
    pillWide: {
      gap: 7,
      height: 22,
      paddingLeft: 8,
      paddingRight: 10,
    },
    dot: {
      backgroundColor: foregrounds.freeMarker,
      flexShrink: 0,
    },
    label: {
      color: foregrounds.label,
      flexShrink: 1,
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: "500",
      letterSpacing: 0.1,
    },
    labelWide: {
      fontSize: 13,
    },
    // Not a rendered box — the gold the star is filled with. On the dark pill
    // that is the GoGoPass #D4AF37; on the near-white light pill the same gold
    // sits at 1.9:1 and fails SC 1.4.11, so light uses a darker gold (6.2:1).
    starColor: {
      color: foregrounds.paidMarker,
    },
  });
}
