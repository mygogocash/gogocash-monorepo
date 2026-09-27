import { useEffect, useState, type ReactNode } from "react";
import { Platform, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";

import { CustomerAccountResourceState } from "@mobile/account/CustomerAccountResourceState";
import type { CustomerAccountResourceResult } from "@mobile/account/customerAccountResource";
import { SpringPressable } from "@mobile/components/SpringPressable";
import { ShimmerBlock } from "@mobile/components/v2/ShimmerBlock";
import { SurfaceCard } from "@mobile/components/v2/SurfaceCard";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { AlertCircle, Search } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { timingConfig } from "@mobile/theme/reanimatedMotion";
import { getServiceTone } from "@mobile/theme/serviceColors";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape, v2Space, v2Surfaces } from "@mobile/theme/v2Tokens";

/*
 * Loading, empty and error states for the v2 shop lists. Skeletons are
 * shape-matched to ShopRowV2 / CategoryCircle / ShopShelfCard so the reveal
 * causes no layout shift; one container owns the progressbar role and label,
 * the shimmer blocks are decorative. Empty states offer only real recovery
 * actions (clear filters, browse, featured terms).
 */

/* -------------------------------------------------------------- skeletons */

/** The single progressbar around a group of decorative skeleton pieces. */
export function ShopSkeletonGroup({
  children,
  accessibilityLabel,
  style,
  testID = "shops-v2-loading",
}: {
  readonly children: ReactNode;
  /** Defaults to tc("Loading shops"). */
  readonly accessibilityLabel?: string;
  readonly style?: StyleProp<ViewStyle>;
  readonly testID?: string;
}) {
  const tc = useCopy();
  return (
    <View
      accessibilityLabel={accessibilityLabel ?? tc("Loading shops")}
      accessibilityLiveRegion="polite"
      accessibilityRole="progressbar"
      style={[styles.group, style]}
      testID={testID}
    >
      {children}
    </View>
  );
}

/** ShopRowV2 placeholders: 72dp tile (radius 16) + bars 60%×16, 40%×12, 50%×18. */
export function ShopRowSkeletons({
  count = 6,
  compact = false,
}: {
  readonly count?: number;
  /** Search suggestion rows: 48dp tile, 72dp row. */
  readonly compact?: boolean;
}) {
  return (
    <View>
      {Array.from({ length: count }, (_, index) => (
        <View key={index} style={compact ? styles.rowCompact : styles.row}>
          <ShimmerBlock
            height={compact ? 48 : 72}
            radius={compact ? v2Shape.logo : v2Shape.card}
            width={compact ? 48 : 72}
          />
          <View style={styles.rowBars}>
            <ShimmerBlock height={16} width="60%" />
            {compact ? null : <ShimmerBlock height={12} width="40%" />}
            <ShimmerBlock height={compact ? 14 : 18} width="50%" />
          </View>
        </View>
      ))}
    </View>
  );
}

/** CategoryCircle placeholders: 64dp circles with 48×10 label bars. */
export function CategoryCircleSkeletons({ count = 5 }: { readonly count?: number }) {
  return (
    <View style={styles.circleRow}>
      {Array.from({ length: count }, (_, index) => (
        <View key={index} style={styles.circleItem}>
          <ShimmerBlock height={64} radius={32} width={64} />
          <ShimmerBlock height={10} width={48} />
        </View>
      ))}
    </View>
  );
}

/** One shelf: a title bar and ShopShelfCard placeholders (120×80 tiles). */
export function ShopShelfSkeletons({ count = 3 }: { readonly count?: number }) {
  return (
    <View style={styles.shelf}>
      <View style={styles.gutter}>
        <ShimmerBlock height={20} width={160} />
      </View>
      <View style={styles.shelfRow}>
        {Array.from({ length: count }, (_, index) => (
          <View key={index} style={styles.shelfItem}>
            <ShimmerBlock height={80} radius={v2Shape.card} width={120} />
            <ShimmerBlock height={12} width={80} />
            <ShimmerBlock height={16} width={64} />
          </View>
        ))}
      </View>
    </View>
  );
}

/** /shops first load: 5 circles, 2 shelves of 3 cards, 6 rows. */
export function ShopListLoadingState({
  circles = 5,
  shelves = 2,
  rows = 6,
  accessibilityLabel,
  testID,
}: {
  readonly circles?: number;
  readonly shelves?: number;
  readonly rows?: number;
  readonly accessibilityLabel?: string;
  readonly testID?: string;
}) {
  return (
    <ShopSkeletonGroup accessibilityLabel={accessibilityLabel} testID={testID}>
      {circles > 0 ? <CategoryCircleSkeletons count={circles} /> : null}
      {Array.from({ length: shelves }, (_, index) => (
        <ShopShelfSkeletons key={index} />
      ))}
      {rows > 0 ? <ShopRowSkeletons count={rows} /> : null}
    </ShopSkeletonGroup>
  );
}

/*
 * Cross-fade for content that replaces a skeleton: opacity over
 * skeletonReveal on mount (none under Reduce Motion, and none when no
 * skeleton was shown — pass `animate={false}`).
 */
export function ShopRevealView({
  children,
  animate = true,
  style,
}: {
  readonly children: ReactNode;
  readonly animate?: boolean;
  readonly style?: StyleProp<ViewStyle>;
}) {
  const reducedMotion = useReducedMotion();
  const [fade] = useState(() => animate);
  const opacity = useSharedValue(fade ? 0 : 1);
  useEffect(() => {
    if (!fade) return;
    opacity.value = reducedMotion
      ? 1
      : withTiming(1, timingConfig(motion.duration.skeletonReveal, "out"));
  }, [fade, opacity, reducedMotion]);
  const fadeStyle = useAnimatedStyle(
    () => ({ opacity: opacity.value }),
    Platform.OS === "web" ? [] : undefined,
  );
  return <Animated.View style={[style, fadeStyle]}>{children}</Animated.View>;
}

/* ------------------------------------------------------------------ empty */

export type ShopListAction = {
  /** Visible label, already translated. */
  readonly label: string;
  readonly onPress: () => void;
  /** "primary" = green pill (one per state); "secondary" = tinted pill. */
  readonly variant?: "primary" | "secondary";
  readonly testID?: string;
};

/*
 * Empty (SEEN GoFood 6f0b1c31): a 56dp shop-tint tile with MagnifyingGlass,
 * title 17/24 700, body 15/22 muted, then real recovery actions. `children`
 * renders under the actions (featured-term chips on /search).
 */
export function ShopListEmpty({
  title,
  body,
  actions = [],
  children,
  testID = "shops-v2-empty",
}: {
  readonly title: string;
  readonly body?: string;
  readonly actions?: readonly ShopListAction[];
  readonly children?: ReactNode;
  readonly testID?: string;
}) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const shop = getServiceTone(colors, "shop");
  return (
    <View style={styles.empty} testID={testID}>
      <View
        accessibilityElementsHidden
        aria-hidden
        importantForAccessibility="no-hide-descendants"
        style={[styles.emptyTile, { backgroundColor: shop.tint }]}
      >
        <Search color={shop.fg} size={28} weight="duotone" />
      </View>
      <Text
        accessibilityRole="header"
        style={[styles.emptyTitle, { color: surfaces.inkStrong }]}
      >
        {title}
      </Text>
      {body ? (
        <Text style={[styles.emptyBody, { color: colors.muted }]}>{body}</Text>
      ) : null}
      {actions.length > 0 ? (
        <View style={styles.actions}>
          {actions.map((action) => (
            <ShopListActionPill action={action} key={action.label} />
          ))}
        </View>
      ) : null}
      {children}
    </View>
  );
}

function ShopListActionPill({ action }: { readonly action: ShopListAction }) {
  const { colors } = useTheme();
  const primary = action.variant === "primary";
  return (
    <SpringPressable
      accessibilityLabel={action.label}
      accessibilityRole="button"
      contentStyle={[
        styles.actionPill,
        { backgroundColor: primary ? colors.primary : colors.primarySoft },
      ]}
      onPress={action.onPress}
      pressScale={motion.scale.press}
      testID={action.testID}
    >
      <Text
        numberOfLines={1}
        style={[styles.actionText, { color: primary ? colors.onPrimary : colors.accentSoft }]}
      >
        {action.label}
      </Text>
    </SpringPressable>
  );
}

/* ------------------------------------------------------------------ error */

/**
 * Account-resource failures (catalog, categories): the shared
 * CustomerAccountResourceState, embedded, for error / offline / disabled.
 * Renders nothing while ready or loading — the v2 skeleton owns loading.
 */
export function ShopListResourceState({
  resource,
  resourceLabel = "catalog",
}: {
  readonly resource: CustomerAccountResourceResult<unknown>;
  /** A CustomerAccountResourceState label key: "catalog", "offers", "merchant catalog"… */
  readonly resourceLabel?: string;
}) {
  if (
    resource.status !== "error" &&
    resource.status !== "offline" &&
    resource.status !== "disabled"
  ) {
    return null;
  }
  return (
    <View style={styles.gutter}>
      <CustomerAccountResourceState
        embedded
        resource={resource}
        resourceLabel={resourceLabel}
      />
    </View>
  );
}

/** Non-resource failures (search): a v2 card with the caller's copy and a retry. */
export function ShopListErrorCard({
  message,
  onRetry,
  retryLabel,
  testID = "shops-v2-error",
}: {
  /** Already translated, e.g. tc("Search is temporarily unavailable. Try again in a moment."). */
  readonly message: string;
  readonly onRetry: () => void;
  /** Defaults to tc("Try again"). */
  readonly retryLabel?: string;
  readonly testID?: string;
}) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const tc = useCopy();
  const label = retryLabel ?? tc("Try again");
  return (
    <View style={styles.gutter}>
      <SurfaceCard style={styles.errorCard} testID={testID}>
        <AlertCircle color={colors.muted} size={28} weight="duotone" />
        <Text style={[styles.errorText, { color: surfaces.inkStrong }]}>{message}</Text>
        <ShopListActionPill action={{ label, onPress: onRetry, variant: "secondary" }} />
      </SurfaceCard>
    </View>
  );
}

const styles = StyleSheet.create({
  group: {
    gap: v2Space.module,
  },
  gutter: {
    paddingHorizontal: v2Space.gutter,
  },
  row: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
    paddingHorizontal: v2Space.gutter,
    paddingVertical: v2Space.md,
  },
  rowCompact: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 72,
    paddingHorizontal: v2Space.gutter,
  },
  rowBars: {
    flex: 1,
    gap: v2Space.xs,
    paddingTop: 2,
  },
  circleRow: {
    flexDirection: "row",
    gap: v2Space.xs,
    paddingHorizontal: v2Space.gutter,
    overflow: "hidden",
  },
  circleItem: {
    width: 80,
    alignItems: "center",
    gap: v2Space.xs,
  },
  shelf: {
    gap: v2Space.sm,
  },
  shelfRow: {
    flexDirection: "row",
    gap: 12,
    paddingHorizontal: v2Space.gutter,
    overflow: "hidden",
  },
  shelfItem: {
    width: 120,
    gap: v2Space.xs,
  },
  empty: {
    alignItems: "center",
    gap: v2Space.sm,
    paddingHorizontal: v2Space.gutter,
    paddingVertical: v2Space.xl,
  },
  emptyTile: {
    width: 56,
    height: 56,
    borderRadius: v2Shape.card,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: v2Space.xxs,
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
    maxWidth: 320,
    textAlign: "center",
  },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "center",
    gap: v2Space.xs,
    marginTop: v2Space.xs,
  },
  actionPill: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: 44,
    paddingHorizontal: v2Space.lg,
    borderRadius: v2Shape.pill,
  },
  actionText: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "700",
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
});
