import { useEffect, useState } from "react";
import { Platform, StyleSheet, View, type LayoutChangeEvent } from "react-native";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withTiming,
} from "react-native-reanimated";

import { LinearGradientFill } from "@mobile/components/GradientFill";
import { SpringPressable } from "@mobile/components/SpringPressable";
import { ShimmerBlock } from "@mobile/components/v2/ShimmerBlock";
import { SurfaceCard } from "@mobile/components/v2/SurfaceCard";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useActiveLocale, useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { elevationCss } from "@mobile/theme/elevation";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { AlertCircle, Check, ChevronRight, Sparkles } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { timingConfig } from "@mobile/theme/reanimatedMotion";
import { v2Shape, v2Surfaces } from "@mobile/theme/v2Tokens";

import {
  formatMeDate,
  meGoGoPassSurface,
  type MeBenefitLine,
  type MeGoGoPassView,
} from "./meV2Model";

/** Brand name: never passed through tc(). */
const BRAND = "GoGoPass";
const SHEEN_WIDTH = 72;
/** The sheen plays once per app session, like the page entrance. */
let sheenPlayed = false;

/** Test hook: let the next mount play the sheen again. */
export function resetMeGoGoPassSheen(): void {
  sheenPlayed = false;
}

/*
 * GoGoPass membership card (Gojek PLUS status card + Grab VIP palette), fed
 * only by the GET /customer-billing/gogopass response via resolveMeGoGoPassView:
 * - active: gold "Active" pill, up to two benefit lines built from the numbers
 *   returned while benefits.active is true, renew/end line from willRenew +
 *   currentPeriodEnd. One diagonal sheen crosses it once per session.
 * - promo: enrollment open and not blocked; no price (the store owns it).
 * - loading: a shape-matched skeleton; error: a compact retry row.
 * - hidden: renders nothing. Never a tier or XP bar.
 */
export function MeGoGoPassCard({
  onOpen,
  onRetry,
  view,
}: {
  readonly onOpen: () => void;
  readonly onRetry: () => void;
  readonly view: MeGoGoPassView;
}) {
  const { colors } = useTheme();
  const tc = useCopy();

  if (view.kind === "hidden") return null;

  if (view.kind === "loading") {
    return (
      <View
        accessibilityLabel={tc("Checking your GoGoPass status…")}
        accessibilityRole="progressbar"
        testID="me-v2-gogopass-loading"
      >
        <ShimmerBlock height={128} radius={v2Shape.card} />
      </View>
    );
  }

  if (view.kind === "error") {
    return (
      <SurfaceCard style={styles.errorCard} testID="me-v2-gogopass-error">
        <AlertCircle color={colors.muted} size={20} />
        <Text numberOfLines={2} style={[styles.errorText, { color: colors.ink }]}>
          {tc("Couldn't check GoGoPass status")}
        </Text>
        <SpringPressable
          accessibilityLabel={tc("Try again")}
          accessibilityRole="button"
          contentStyle={styles.retryContent}
          onPress={onRetry}
          pressScale={motion.scale.press}
        >
          <Text style={[styles.retryText, { color: colors.accentSoft }]}>{tc("Try again")}</Text>
        </SpringPressable>
      </SurfaceCard>
    );
  }

  if (view.kind === "promo") {
    return <PromoCard benefits={view.benefits} onOpen={onOpen} />;
  }

  return <ActiveCard onOpen={onOpen} view={view} />;
}

function BenefitLines({
  benefits,
  checkColor,
  textColor,
}: {
  readonly benefits: readonly MeBenefitLine[];
  readonly checkColor: string;
  readonly textColor: string;
}) {
  const tc = useCopy();
  if (benefits.length === 0) return null;
  return (
    <View style={styles.benefits}>
      {benefits.map((line) => (
        <View key={line.template} style={styles.benefitRow}>
          <Check color={checkColor} size={16} weight="bold" />
          <Text numberOfLines={2} style={[styles.benefitText, { color: textColor }]}>
            {tc(line.template, line.values)}
          </Text>
        </View>
      ))}
    </View>
  );
}

function ActiveCard({
  onOpen,
  view,
}: {
  readonly onOpen: () => void;
  readonly view: Extract<MeGoGoPassView, { kind: "active" }>;
}) {
  const { colors } = useTheme();
  const tc = useCopy();
  const locale = useActiveLocale();
  const surface = meGoGoPassSurface(colors);
  const date = view.renewal ? formatMeDate(view.renewal.iso, locale) : "";
  const renewalText =
    view.renewal && date
      ? tc(view.renewal.kind === "renews" ? "Renews on {date}" : "Ends on {date}", { date })
      : "";
  const benefitText = view.benefits.map((line) => tc(line.template, line.values));
  const label = [BRAND, tc("Active"), ...benefitText, renewalText].filter(Boolean).join(", ");

  return (
    <SpringPressable
      accessibilityLabel={label}
      accessibilityRole="button"
      contentStyle={[
        styles.card,
        {
          // Flat fallback under the SVG so white text never sits on white
          // if the gradient has not sized yet.
          backgroundColor: surface.gradient[0][1],
          boxShadow: colors.isDark ? "none" : elevationCss(colors, "raised"),
        },
      ]}
      onPress={onOpen}
      pressScale={motion.scale.press}
      testID="me-v2-gogopass-active"
    >
      <LinearGradientFill direction="diagonal135" stops={surface.gradient} />
      <CardDecor bubble={surface.bubble} sparkle={surface.gold} />
      <OneShotSheen color={surface.sheen} />
      <View style={styles.topRow}>
        <View style={styles.brandRow}>
          <Sparkles color={surface.gold} size={18} weight="fill" />
          <Text style={[styles.brand, { color: surface.text }]}>{BRAND}</Text>
        </View>
        <View style={[styles.pill, { backgroundColor: surface.gold }]}>
          <Text style={[styles.pillText, { color: surface.onGold }]}>{tc("Active")}</Text>
        </View>
      </View>
      <BenefitLines benefits={view.benefits} checkColor={surface.gold} textColor={surface.text} />
      <View style={styles.bottomRow}>
        <Text numberOfLines={1} style={[styles.renewal, { color: surface.textSoft }]}>
          {renewalText}
        </Text>
        <ChevronRight color={surface.text} size={18} />
      </View>
    </SpringPressable>
  );
}

function PromoCard({
  benefits,
  onOpen,
}: {
  readonly benefits: readonly MeBenefitLine[];
  readonly onOpen: () => void;
}) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const tc = useCopy();
  const label = [BRAND, ...benefits.map((line) => tc(line.template, line.values)), tc("See benefits")]
    .filter(Boolean)
    .join(", ");
  return (
    <SpringPressable
      accessibilityLabel={label}
      accessibilityRole="button"
      contentStyle={[styles.card, { backgroundColor: colors.primarySoft }]}
      onPress={onOpen}
      pressScale={motion.scale.press}
      testID="me-v2-gogopass-promo"
    >
      <CardDecor bubble={colors.isDark ? "rgba(255, 255, 255, 0.06)" : "rgba(255, 255, 255, 0.55)"} sparkle={colors.accentSoft} />
      <View style={styles.brandRow}>
        <Sparkles color={colors.accentSoft} size={18} weight="fill" />
        <Text style={[styles.brand, { color: surfaces.inkStrong }]}>{BRAND}</Text>
      </View>
      <BenefitLines benefits={benefits} checkColor={colors.accentSoft} textColor={colors.ink} />
      <View style={[styles.cta, { backgroundColor: colors.primary }]}>
        <Text style={[styles.ctaText, { color: colors.onPrimaryDark }]}>{tc("See benefits")}</Text>
      </View>
    </SpringPressable>
  );
}

/** Soft circles and one sparkle, top-right: decoration only, never service icons. */
function CardDecor({ bubble, sparkle }: { readonly bubble: string; readonly sparkle: string }) {
  return (
    <View
      accessibilityElementsHidden
      aria-hidden
      importantForAccessibility="no-hide-descendants"
      style={[StyleSheet.absoluteFill, { pointerEvents: "none" }]}
    >
      <View style={[styles.bubbleLarge, { backgroundColor: bubble }]} />
      <View style={[styles.bubbleSmall, { backgroundColor: bubble }]} />
      <View style={styles.sparkle}>
        <Sparkles color={sparkle} size={14} weight="fill" />
      </View>
    </View>
  );
}

/**
 * One diagonal band crossing the card after the entrance, once per session.
 * Transform only, on the UI thread; skipped entirely under Reduce Motion.
 */
function OneShotSheen({ color }: { readonly color: string }) {
  const reducedMotion = useReducedMotion();
  const [play] = useState(() => !sheenPlayed);
  const [width, setWidth] = useState(0);
  const progress = useSharedValue(0);

  useEffect(() => {
    if (!play || reducedMotion || width === 0) return;
    sheenPlayed = true;
    progress.value = withDelay(
      motion.duration.emphasis,
      withTiming(1, timingConfig(motion.duration.shimmer, "standard")),
    );
  }, [play, progress, reducedMotion, width]);

  const bandStyle = useAnimatedStyle(
    () => ({
      transform: [
        { translateX: -SHEEN_WIDTH + progress.value * (width + SHEEN_WIDTH * 2) },
        { skewX: "-18deg" },
      ],
    }),
    Platform.OS === "web" ? [width] : undefined,
  );

  if (!play || reducedMotion) return null;
  return (
    <View
      accessibilityElementsHidden
      aria-hidden
      importantForAccessibility="no-hide-descendants"
      onLayout={(event: LayoutChangeEvent) => setWidth(event.nativeEvent.layout.width)}
      style={[StyleSheet.absoluteFill, { pointerEvents: "none" }]}
    >
      <Animated.View style={[styles.sheen, { backgroundColor: color }, bandStyle]} />
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    minHeight: 128,
    padding: 16,
    gap: 12,
    borderRadius: v2Shape.card,
    overflow: "hidden",
    justifyContent: "space-between",
  },
  topRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  brandRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  brand: {
    fontSize: 17,
    lineHeight: 24,
    fontWeight: "800",
  },
  pill: {
    minHeight: 24,
    paddingHorizontal: 10,
    borderRadius: v2Shape.pill,
    alignItems: "center",
    justifyContent: "center",
  },
  pillText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "700",
  },
  benefits: {
    gap: 6,
  },
  benefitRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
  },
  benefitText: {
    flex: 1,
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "600",
  },
  bottomRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    minHeight: 22,
  },
  renewal: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
  },
  cta: {
    alignSelf: "flex-start",
    minHeight: 44,
    paddingHorizontal: 18,
    borderRadius: v2Shape.pill,
    alignItems: "center",
    justifyContent: "center",
  },
  ctaText: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "700",
  },
  bubbleLarge: {
    position: "absolute",
    top: -28,
    right: -20,
    width: 112,
    height: 112,
    borderRadius: v2Shape.pill,
  },
  bubbleSmall: {
    position: "absolute",
    top: 58,
    right: 64,
    width: 28,
    height: 28,
    borderRadius: v2Shape.pill,
  },
  sparkle: {
    position: "absolute",
    top: 14,
    right: 104,
  },
  sheen: {
    position: "absolute",
    top: -20,
    bottom: -20,
    left: 0,
    width: SHEEN_WIDTH,
  },
  errorCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingLeft: 16,
    paddingRight: 8,
    minHeight: 60,
  },
  errorText: {
    flex: 1,
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "600",
  },
  retryContent: {
    minHeight: 44,
    paddingHorizontal: 12,
    justifyContent: "center",
  },
  retryText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "700",
  },
});
