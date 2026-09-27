import { StyleSheet, View } from "react-native";

import { SpringPressable } from "@mobile/components/SpringPressable";
import { ServiceArt } from "@mobile/components/v2/serviceArt/ServiceArt";
import { useCopy } from "@mobile/i18n/useCopy";
import { useOpenCustomerV2Link } from "@mobile/navigation/useOpenCustomerV2Link";
import { Text } from "@mobile/theme/AppText";
import { motion } from "@mobile/theme/motion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape, v2Space, v2Surfaces } from "@mobile/theme/v2Tokens";

/** Where "Browse shops" goes (replaces FavoriteBrandsHero's "See More"). */
export const FAVORITES_V2_BROWSE_HREF = "/shops";

/*
 * Nothing saved yet: the favorite service art at 96dp, the existing zero-state
 * copy, and one primary pill to the shop list. /shops is a (tabs) root, so
 * from this root-stack page the link returns to the existing tab navigator
 * (dismissTo) rather than stacking a second one (customer-v2-navigation).
 */
export function FavoritesV2EmptyState() {
  const tc = useCopy();
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const openLink = useOpenCustomerV2Link();
  const label = tc("Browse shops");
  return (
    <View style={styles.empty} testID="favorites-v2-empty">
      <View
        accessibilityElementsHidden
        aria-hidden
        importantForAccessibility="no-hide-descendants"
      >
        <ServiceArt id="favorite" size={96} />
      </View>
      <Text accessibilityRole="header" style={[styles.title, { color: surfaces.inkStrong }]}>
        {tc("No saved brands yet")}
      </Text>
      <Text style={[styles.body, { color: colors.muted }]}>
        {tc("Tap the heart on a brand to save it here for quick access.")}
      </Text>
      <SpringPressable
        accessibilityLabel={label}
        accessibilityRole="button"
        contentStyle={[styles.pill, { backgroundColor: colors.primary }]}
        haptic="primaryPress"
        onPress={() => openLink(FAVORITES_V2_BROWSE_HREF)}
        pressScale={motion.scale.press}
        testID="favorites-v2-browse-shops"
      >
        <Text numberOfLines={1} style={[styles.pillText, { color: colors.onPrimary }]}>
          {label}
        </Text>
      </SpringPressable>
    </View>
  );
}

const styles = StyleSheet.create({
  empty: {
    alignItems: "center",
    gap: v2Space.sm,
    paddingHorizontal: v2Space.gutter,
    paddingVertical: v2Space.xl,
  },
  title: {
    marginTop: v2Space.xxs,
    fontSize: 17,
    lineHeight: 24,
    fontWeight: "700",
    textAlign: "center",
  },
  body: {
    fontSize: 15,
    lineHeight: 22,
    maxWidth: 320,
    textAlign: "center",
  },
  pill: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: 44,
    marginTop: v2Space.xs,
    paddingHorizontal: v2Space.lg,
    borderRadius: v2Shape.pill,
  },
  pillText: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "700",
  },
});
