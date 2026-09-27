import { StyleSheet, View } from "react-native";

import { SpringPressable } from "@mobile/components/SpringPressable";
import { ShimmerBlock } from "@mobile/components/v2/ShimmerBlock";
import { SurfaceCard } from "@mobile/components/v2/SurfaceCard";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { AlertCircle, Tag } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { getServiceTone } from "@mobile/theme/serviceColors";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape, v2Space, v2Surfaces } from "@mobile/theme/v2Tokens";

const CHIP_WIDTHS = [56, 112, 96, 124] as const;

/*
 * Shape-matched skeleton: a chip rail and three tickets. One progressbar with
 * one label; the shimmer blocks themselves are decorative.
 */
export function DealsLoadingState() {
  const tc = useCopy();
  return (
    <View
      accessibilityLabel={`${tc("Loading…")} ${tc("Promos")}`}
      accessibilityLiveRegion="polite"
      accessibilityRole="progressbar"
      style={styles.loading}
      testID="deals-v2-loading"
    >
      <View style={styles.chipRow}>
        {CHIP_WIDTHS.map((width) => (
          <ShimmerBlock height={40} key={width} radius={v2Shape.chip} width={width} />
        ))}
      </View>
      <View style={styles.ticketStack}>
        {[0, 1, 2].map((row) => (
          <ShimmerBlock height={176} key={row} radius={v2Shape.card} />
        ))}
      </View>
    </View>
  );
}

export function DealsErrorState({ onRetry }: { readonly onRetry: () => void }) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const tc = useCopy();
  return (
    <View style={styles.pad}>
      <SurfaceCard style={styles.errorCard} testID="deals-v2-error">
        <AlertCircle color={colors.muted} size={28} weight="duotone" />
        <Text style={[styles.errorText, { color: surfaces.inkStrong }]}>
          {tc("Promos didn't load. Please try again.")}
        </Text>
        <SpringPressable
          accessibilityLabel={tc("Try again")}
          accessibilityRole="button"
          contentStyle={[
            styles.secondaryButton,
            { backgroundColor: colors.primarySoft },
          ]}
          onPress={onRetry}
          pressScale={motion.scale.press}
        >
          <Text style={[styles.secondaryButtonText, { color: colors.accentSoft }]}>
            {tc("Try again")}
          </Text>
        </SpringPressable>
      </SurfaceCard>
    </View>
  );
}

/*
 * Truthful empty state: no coupons are live, so say that and offer the one
 * thing that is always real — browsing cashback shops.
 */
export function DealsEmptyState({
  onBrowseShops,
}: {
  readonly onBrowseShops: () => void;
}) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const tone = getServiceTone(colors, "deals");
  const tc = useCopy();
  return (
    <View style={[styles.pad, styles.empty]} testID="deals-v2-empty">
      <View
        accessibilityElementsHidden
        aria-hidden
        importantForAccessibility="no-hide-descendants"
        style={[styles.emptyArt, { backgroundColor: tone.tint }]}
      >
        <Tag color={tone.fg} size={36} weight="duotone" />
      </View>
      <Text
        style={[styles.emptyTitle, { color: surfaces.inkStrong }]}
      >
        {tc("No coupons right now")}
      </Text>
      <Text style={[styles.emptyBody, { color: colors.muted }]}>
        {tc("Check back soon for new deals from your favourite brands.")}
      </Text>
      <SpringPressable
        accessibilityLabel={tc("Browse shops")}
        accessibilityRole="button"
        contentStyle={[styles.primaryButton, { backgroundColor: colors.primary }]}
        onPress={onBrowseShops}
        pressScale={motion.scale.press}
      >
        <Text style={[styles.primaryButtonText, { color: colors.onPrimary }]}>
          {tc("Browse shops")}
        </Text>
      </SpringPressable>
    </View>
  );
}

const styles = StyleSheet.create({
  loading: {
    gap: v2Space.module,
  },
  chipRow: {
    flexDirection: "row",
    gap: v2Space.xs,
    paddingHorizontal: v2Space.gutter,
  },
  ticketStack: {
    gap: v2Space.md,
    paddingHorizontal: v2Space.gutter,
  },
  pad: {
    paddingHorizontal: v2Space.gutter,
  },
  errorCard: {
    alignItems: "center",
    gap: v2Space.sm,
    padding: v2Space.lg,
  },
  errorText: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "600",
    textAlign: "center",
  },
  secondaryButton: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: 44,
    paddingHorizontal: v2Space.lg,
    borderRadius: v2Shape.pill,
  },
  secondaryButtonText: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "700",
  },
  empty: {
    alignItems: "center",
    gap: v2Space.sm,
    paddingTop: v2Space.xl,
  },
  emptyArt: {
    width: 80,
    height: 80,
    borderRadius: v2Shape.sheet,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: v2Space.xs,
  },
  emptyTitle: {
    fontSize: 17,
    lineHeight: 24,
    fontWeight: "700",
    textAlign: "center",
  },
  emptyBody: {
    fontSize: 15,
    lineHeight: 22,
    maxWidth: 300,
    textAlign: "center",
  },
  primaryButton: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: 48,
    marginTop: v2Space.xs,
    paddingHorizontal: v2Space.xl,
    borderRadius: v2Shape.pill,
  },
  primaryButtonText: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "700",
  },
});
