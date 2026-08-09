import { useEffect, useRef } from "react";
import {
  Animated,
  type DimensionValue,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";

import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, shadows, spacing } from "@mobile/theme/tokens";
import { runOpacityTiming } from "@mobile/theme/animatedMotion";
import { motion } from "@mobile/theme/motion";

// A3 — skeleton primitives. Perceived-performance placeholders shown while data
// loads. A single block pulses its opacity; composites stack blocks into common
// shapes (text lines, a wallet card). Placeholders are decorative, so they are
// hidden from screen readers (the real content announces itself once loaded).
//
// Reduced-motion (A1): when the platform "reduce motion" flag is on we render the
// placeholder statically at full opacity and never start the Animated.loop — no
// pulsing, no work scheduled.

// Opacity bounds for the pulse — dims toward this floor and back to full.
const PULSE_MIN_OPACITY = 0.4;
const PULSE_MAX_OPACITY = 1;

// Hide every placeholder from assistive tech: the real content announces itself
// once loaded, so a pulsing block is noise to a screen reader. We set the
// React-Native-native props (drive VoiceOver/TalkBack on iOS/Android) AND the
// web `aria-hidden` (react-native-web forwards it verbatim; the RN-native props
// are no-ops on web in this build), so the placeholder is silenced on every
// platform. Spread onto each host view.
const a11yHidden = {
  accessibilityElementsHidden: true,
  importantForAccessibility: "no-hide-descendants",
  "aria-hidden": true,
} as const;

type SkeletonProps = {
  readonly width?: DimensionValue;
  readonly height?: DimensionValue;
  readonly radius?: number;
  readonly style?: StyleProp<ViewStyle>;
  readonly testID?: string;
};

function useSkeletonPulseOpacity() {
  const reducedMotion = useReducedMotion();
  const opacity = useRef(new Animated.Value(reducedMotion ? PULSE_MAX_OPACITY : PULSE_MIN_OPACITY))
    .current;

  useEffect(() => {
    // Reduced motion: hold full opacity, start no animation.
    if (reducedMotion) {
      opacity.setValue(PULSE_MAX_OPACITY);
      return;
    }

    const loop = Animated.loop(
      Animated.sequence([
        runOpacityTiming(opacity, {
          duration: motion.duration.shimmer,
          easing: motion.easing.standard,
          toValue: PULSE_MAX_OPACITY,
        }),
        runOpacityTiming(opacity, {
          duration: motion.duration.shimmer,
          easing: motion.easing.standard,
          toValue: PULSE_MIN_OPACITY,
        }),
      ])
    );
    loop.start();

    return () => loop.stop();
  }, [opacity, reducedMotion]);

  return opacity;
}

/** A single pulsing placeholder block. */
export function Skeleton({
  width = "100%",
  height = 16,
  radius = radii.sm,
  style,
  testID,
}: SkeletonProps) {
  const styles = useThemedStyles(createSkeletonStyles);
  const opacity = useSkeletonPulseOpacity();

  return (
    <Animated.View
      {...a11yHidden}
      style={[styles.block, { borderRadius: radius, height, opacity, width }, style]}
      testID={testID}
    />
  );
}

type SkeletonTextProps = {
  readonly lines?: number;
  readonly lineHeight?: number;
  readonly spacing?: number;
  // Width applied to the final (typically shorter) line for a natural ragged edge.
  readonly lastLineWidth?: DimensionValue;
  readonly style?: StyleProp<ViewStyle>;
  readonly testID?: string;
};

/** A stack of `lines` placeholder rows approximating a block of text. */
export function SkeletonText({
  lines = 3,
  lineHeight = 14,
  spacing: gap = spacing.sm,
  lastLineWidth = "60%",
  style,
  testID,
}: SkeletonTextProps) {
  const count = Math.max(0, Math.floor(lines));

  return (
    <View {...a11yHidden} style={style} testID={testID}>
      {Array.from({ length: count }, (_, index) => {
        const isLast = index === count - 1;
        return (
          <Skeleton
            height={lineHeight}
            key={index}
            style={index > 0 ? { marginTop: gap } : undefined}
            testID={testID ? `${testID}-line` : "skeleton-text-line"}
            width={isLast && count > 1 ? lastLineWidth : "100%"}
          />
        );
      })}
    </View>
  );
}

type WalletSkeletonProps = {
  readonly style?: StyleProp<ViewStyle>;
  readonly testID?: string;
};

/**
 * Composite placeholder approximating the wallet/balance card + a few rows,
 * for Phase-B reuse on data-backed screens while the real content loads.
 */
export function WalletSkeleton({ style, testID }: WalletSkeletonProps) {
  const styles = useThemedStyles(createSkeletonStyles);

  return (
    <View {...a11yHidden} style={[styles.walletCard, style]} testID={testID}>
      <Skeleton height={14} radius={radii.sm} width="40%" />
      <Skeleton height={36} radius={radii.md} style={styles.walletBalance} width="65%" />
      <SkeletonText lines={3} style={styles.walletRows} />
    </View>
  );
}

type RouteLoadingSkeletonProps = {
  readonly embedded?: boolean;
  readonly testID?: string;
};

/** Neutral route shell used when a screen has no more specific content skeleton. */
export function RouteLoadingSkeleton({
  embedded = false,
  testID = embedded
    ? "route-loading-skeleton-embedded"
    : "route-loading-skeleton",
}: RouteLoadingSkeletonProps) {
  const styles = useThemedStyles(createSkeletonStyles);
  const opacity = useSkeletonPulseOpacity();
  const rowCount = 2;

  return (
    <Animated.View
      {...a11yHidden}
      style={[
        styles.routeShell,
        embedded ? styles.routeShellEmbedded : null,
        { opacity },
      ]}
      testID={testID}
    >
      {embedded ? null : (
        <View style={styles.routeHeader}>
          <StaticSkeleton blockStyle={styles.block} height={44} radius={22} width={44} />
          <View style={styles.routeHeaderCopy}>
            <StaticSkeleton blockStyle={styles.block} height={16} width="42%" />
            <StaticSkeleton blockStyle={styles.block} height={12} width="68%" />
          </View>
        </View>
      )}
      <View style={styles.routeCard}>
        <StaticSkeleton blockStyle={styles.block} height={embedded ? 18 : 22} width="48%" />
        <StaticSkeletonText
          blockStyle={styles.block}
          lastLineWidth="72%"
          lineHeight={embedded ? 12 : 14}
          lines={2}
        />
        <StaticSkeleton
          blockStyle={styles.block}
          height={embedded ? 52 : 72}
          radius={radii.md}
          width="100%"
        />
      </View>
      <View style={styles.routeRows}>
        {Array.from({ length: rowCount }, (_, index) => (
          <View key={index} style={styles.routeRow}>
            <StaticSkeleton blockStyle={styles.block} height={36} radius={18} width={36} />
            <View style={styles.routeRowCopy}>
              <StaticSkeleton
                blockStyle={styles.block}
                height={13}
                width={index === 1 ? "52%" : "64%"}
              />
              <StaticSkeleton
                blockStyle={styles.block}
                height={11}
                width={index === 1 ? "76%" : "84%"}
              />
            </View>
          </View>
        ))}
      </View>
    </Animated.View>
  );
}

type StaticSkeletonProps = SkeletonProps & {
  readonly blockStyle: ViewStyle;
};

function StaticSkeleton({
  blockStyle,
  width = "100%",
  height = 16,
  radius = radii.sm,
  style,
  testID,
}: StaticSkeletonProps) {
  return (
    <View
      {...a11yHidden}
      style={[blockStyle, { borderRadius: radius, height, width }, style]}
      testID={testID}
    />
  );
}

function StaticSkeletonText({
  blockStyle,
  lines = 3,
  lineHeight = 14,
  spacing: gap = spacing.sm,
  lastLineWidth = "60%",
  style,
  testID,
}: SkeletonTextProps & { readonly blockStyle: ViewStyle }) {
  const count = Math.max(0, Math.floor(lines));

  return (
    <View {...a11yHidden} style={style} testID={testID}>
      {Array.from({ length: count }, (_, index) => {
        const isLast = index === count - 1;
        return (
          <StaticSkeleton
            blockStyle={blockStyle}
            height={lineHeight}
            key={index}
            style={index > 0 ? { marginTop: gap } : undefined}
            testID={testID ? `${testID}-line` : "skeleton-text-line"}
            width={isLast && count > 1 ? lastLineWidth : "100%"}
          />
        );
      })}
    </View>
  );
}

function createSkeletonStyles(colors: ThemeColors) {
  return StyleSheet.create({
    block: {
      backgroundColor: colors.border,
    },
    walletBalance: {
      marginTop: spacing.sm,
    },
    walletCard: {
      backgroundColor: colors.card,
      borderRadius: radii.lg,
      gap: spacing.sm,
      padding: spacing.lg,
    },
    walletRows: {
      marginTop: spacing.md,
    },
    routeCard: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.lg,
      borderWidth: 1,
      boxShadow: shadows.cardCss,
      gap: spacing.md,
      padding: spacing.lg,
    },
    routeHeader: {
      alignItems: "center",
      flexDirection: "row",
      gap: spacing.md,
      paddingHorizontal: spacing.xs,
    },
    routeHeaderCopy: {
      flex: 1,
      gap: spacing.sm,
    },
    routeRow: {
      alignItems: "center",
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.md,
      borderWidth: 1,
      flexDirection: "row",
      gap: spacing.md,
      padding: spacing.md,
    },
    routeRowCopy: {
      flex: 1,
      gap: spacing.sm,
    },
    routeRows: {
      gap: spacing.sm,
    },
    routeShell: {
      alignSelf: "center",
      gap: spacing.md,
      maxWidth: 430,
      width: "100%",
    },
    routeShellEmbedded: {
      maxWidth: "100%",
    },
  });
}
