import { useRouter } from "expo-router";
import { ScrollView, StyleSheet, View } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { webShopDirectory } from "@mobile/design/webDesignParity";
import { useCopy } from "@mobile/i18n/useCopy";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { Text } from "@mobile/theme/AppText";
import { radii, spacing, typography } from "@mobile/theme/tokens";

/**
 * Compact shop list for DualPaneLayout's list pane.
 * Uses router.replace so the list stays mounted while the detail route updates.
 */
export function ShopDualPaneList({
  selectedShopId,
}: {
  selectedShopId?: string;
}) {
  const styles = useThemedStyles(createShopDualPaneListStyles);
  const router = useRouter();
  const tc = useCopy();
  const stores = webShopDirectory.stores;

  return (
    <ScrollView
      contentContainerStyle={styles.content}
      showsVerticalScrollIndicator={false}
      style={styles.scroll}
      testID="shop-dual-pane-list"
    >
      <Text style={styles.heading}>{tc("All Shops")}</Text>
      {stores.map((store) => {
        const selected = store.id === selectedShopId;
        return (
          <MotionPressable
            accessibilityRole="button"
            accessibilityState={{ selected }}
            key={store.id}
            onPress={() => {
              router.replace(`/shop/${store.id}` as never);
            }}
            pressScale={0.98}
            style={[styles.row, selected ? styles.rowSelected : null]}
            testID={`shop-dual-pane-item-${store.id}`}
          >
            <View style={styles.rowCopy}>
              <Text numberOfLines={1} style={styles.brand}>
                {tc(store.brand)}
              </Text>
              <Text numberOfLines={1} style={styles.meta}>
                {tc(store.cashback)}
              </Text>
            </View>
          </MotionPressable>
        );
      })}
    </ScrollView>
  );
}

function createShopDualPaneListStyles(colors: ThemeColors) {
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
