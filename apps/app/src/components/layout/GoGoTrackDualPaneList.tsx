import { useRouter } from "expo-router";
import { ScrollView, StyleSheet, View } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import type { GoGoTrackMerchant } from "@mobile/gototrack/useGoGoTrackMerchants";
import { useCopy } from "@mobile/i18n/useCopy";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { Text } from "@mobile/theme/AppText";
import { radii, spacing, typography } from "@mobile/theme/tokens";

/**
 * Compact GoGoTrack merchant list for DualPaneLayout.
 * Uses router.replace so the list stays mounted on merchant detail routes.
 */
export function GoGoTrackDualPaneList({
  merchants,
  selectedMerchantId,
}: {
  merchants: readonly GoGoTrackMerchant[];
  selectedMerchantId?: string;
}) {
  const styles = useThemedStyles(createGoGoTrackDualPaneListStyles);
  const router = useRouter();
  const tc = useCopy();
  const sorted = [...merchants].sort((left, right) =>
    left.name.localeCompare(right.name),
  );

  return (
    <ScrollView
      contentContainerStyle={styles.content}
      showsVerticalScrollIndicator={false}
      style={styles.scroll}
      testID="gototrack-dual-pane-list"
    >
      <Text style={styles.heading}>{tc("Merchants")}</Text>
      {sorted.map((merchant) => {
        const selected = merchant.id === selectedMerchantId;
        return (
          <MotionPressable
            accessibilityRole="button"
            accessibilityState={{ selected }}
            key={merchant.id}
            onPress={() => {
              router.replace(
                `/gototrack/merchant/${encodeURIComponent(merchant.id)}` as never,
              );
            }}
            pressScale={0.98}
            style={[styles.row, selected ? styles.rowSelected : null]}
            testID={`gototrack-dual-pane-item-${merchant.id}`}
          >
            <View style={styles.rowCopy}>
              <Text numberOfLines={1} style={styles.brand}>
                {tc(merchant.name)}
              </Text>
              <Text numberOfLines={1} style={styles.meta}>
                {merchant.cashbackRate
                  ? tc("Up to {rate} cashback", {
                      rate: merchant.cashbackRate,
                    })
                  : tc("Cashback available")}
              </Text>
            </View>
          </MotionPressable>
        );
      })}
    </ScrollView>
  );
}

function createGoGoTrackDualPaneListStyles(colors: ThemeColors) {
  return StyleSheet.create({
    scroll: {
      flex: 1,
    },
    content: {
      gap: spacing.xs,
      paddingBottom: spacing.lg,
      paddingHorizontal: spacing.md,
      paddingTop: spacing.md,
    },
    heading: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.title,
      fontWeight: typography.titleWeight,
      marginBottom: spacing.sm,
    },
    row: {
      borderRadius: radii.md,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
    },
    rowSelected: {
      backgroundColor: colors.primarySoft,
    },
    rowCopy: {
      gap: 2,
    },
    brand: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.label,
      fontWeight: typography.titleWeight,
    },
    meta: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: typography.bodyWeight,
    },
  });
}
