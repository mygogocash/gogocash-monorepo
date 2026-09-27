import { useCallback, useState, type RefObject } from "react";
import {
  Platform,
  StyleSheet,
  View,
  type LayoutChangeEvent,
  type ScrollView,
} from "react-native";
import Animated, {
  Extrapolation,
  interpolate,
  useAnimatedRef,
  useAnimatedStyle,
  useScrollOffset,
  type AnimatedRef,
} from "react-native-reanimated";

import { LinearGradientFill } from "@mobile/components/GradientFill";
import { useSessionEntrance } from "@mobile/components/v2/useSessionEntrance";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { useTheme } from "@mobile/theme/ThemeProvider";
import {
  Coins,
  ShoppingBag,
  Sparkles,
  Tag,
  type IconComponent,
} from "@mobile/theme/icons";
import { getServiceTone } from "@mobile/theme/serviceColors";
import {
  v2HomeGreetingBandGradient,
  v2OnHomeGreen,
  v2Shape,
  v2Space,
} from "@mobile/theme/v2Tokens";

import { DetectedRegionBanner } from "./DetectedRegionBanner";
import { HOME_V2_HEADER_TUCK } from "./HomeV2Header";

/** The cashback card rises this far over the band's bottom edge (Gojek: 26). */
export const HOME_V2_CARD_OVERLAP = 26;

/**
 * Top offset of Home's cashback card: it overlaps only the fallback band. Over
 * the CMS ads carousel it sits clear below, so no ad artwork is ever covered.
 */
export function homeV2CashbackCardOffset(overBand: boolean): number {
  return overBand ? -HOME_V2_CARD_OVERLAP : v2Space.lg;
}

/** Band scroll distance the parallax covers; beyond it the band is off screen. */
const PARALLAX_RANGE = 240;
/** Gojek-style depth: the band drifts at half the page's speed. */
const PARALLAX_FACTOR = 0.5;
const ART_WIDTH = 136;
const ART_HEIGHT = 120;
/** Tint painted above the band so a pull-down never flashes a white gap. */
const OVERSCROLL_FILL = 600;

/**
 * Attach Home's page ScrollView to BOTH the existing imperative ref (scroll to
 * top, section focus) and an animated ref the hero band reads on the UI
 * thread. The page keeps its JS onScroll untouched.
 */
export function useHomeV2ScrollLink(scrollRef: RefObject<ScrollView | null>) {
  const animatedRef = useAnimatedRef<ScrollView>();
  const attach = useCallback(
    (node: ScrollView | null) => {
      scrollRef.current = node;
      if (node) animatedRef(node);
    },
    [animatedRef, scrollRef],
  );
  return { animatedRef, attach };
}

/**
 * First name only, and never an email or phone number — a handle that looks
 * like contact data is not a greeting.
 */
export function resolveHomeGreetingName(name?: string): string | undefined {
  const first = typeof name === "string" ? name.trim().split(/\s+/)[0] : "";
  if (!first || first.length > 20) return undefined;
  if (first.includes("@") || /^\+?[\d-]+$/.test(first)) return undefined;
  return first;
}

type ArtShape = {
  readonly key: string;
  readonly tone: string;
  readonly Icon: IconComponent;
  readonly size: number;
  readonly glyph: number;
  readonly radius: number;
  readonly rotate: string;
  readonly top: number;
  readonly left: number;
};

const ART_SHAPES: readonly ArtShape[] = [
  { key: "bag", tone: "shop", Icon: ShoppingBag, size: 78, glyph: 40, radius: 24, rotate: "-8deg", top: 30, left: 42 },
  { key: "coin", tone: "membership", Icon: Coins, size: 42, glyph: 22, radius: v2Shape.pill, rotate: "12deg", top: 8, left: 6 },
  { key: "tag", tone: "deals", Icon: Tag, size: 36, glyph: 18, radius: 12, rotate: "-14deg", top: 76, left: 0 },
];

function HeroArtShape({ shape, index }: { shape: ArtShape; index: number }) {
  const { colors } = useTheme();
  const tone = getServiceTone(colors, shape.tone);
  const { style: entrance } = useSessionEntrance(
    `home-v2:hero-art:${shape.key}`,
    index,
    "pop",
  );
  const Icon = shape.Icon;
  return (
    <Animated.View
      style={[
        styles.shape,
        {
          top: shape.top,
          left: shape.left,
          width: shape.size,
          height: shape.size,
        },
        entrance,
      ]}
    >
      {/* Tilt lives on the inner plate: the entrance owns the outer transform. */}
      <View
        style={[
          styles.shapeFill,
          {
            borderRadius: shape.radius,
            backgroundColor: tone.solid,
            transform: [{ rotate: shape.rotate }],
          },
        ]}
      >
        <LinearGradientFill direction="diagonal135" stops={[["0", tone.gradient[0]], ["1", tone.gradient[1]]]} />
        <Icon color={tone.onSolid} size={shape.glyph} weight="fill" />
      </View>
    </Animated.View>
  );
}

/*
 * Static brand art for the band: three colourful service shapes plus a
 * sparkle. Decorative only — no numbers, rates or promises — and hidden from
 * screen readers. It pops in once per session, then stays still. It sits
 * beside the greeting, above the full-width CTA, so a two-line CTA label can
 * never run under it.
 */
function HomeV2HeroArt() {
  const { colors } = useTheme();
  const sparkle = getServiceTone(colors, "quest");
  return (
    <View
      accessibilityElementsHidden
      aria-hidden
      importantForAccessibility="no-hide-descendants"
      style={styles.art}
    >
      {ART_SHAPES.map((shape, index) => (
        <HeroArtShape index={index} key={shape.key} shape={shape} />
      ))}
      <View style={styles.sparkle}>
        <Sparkles color={sparkle.fg} size={24} weight="fill" />
      </View>
    </View>
  );
}

/*
 * v2 Home hero band (Gojek's campaign band) — the fallback top of Home when
 * the CMS returns no ad banners, so Home is never bare. The brand gradient
 * scrolls under the pinned header and carries the greeting and the art. (The
 * shop-pick CTA left v2 Home by owner decision 2026-09-27; desktop keeps it —
 * knowledge/cashback/homepage-cta.md.) The cashback card overlaps its bottom
 * edge. The gradient drifts at half speed on the UI
 * thread; Reduce Motion keeps it fixed to the page.
 */
export function HomeV2HeroBand({
  greetingName,
  onRegionChange,
  scrollRef,
}: {
  greetingName?: string;
  onRegionChange: () => void;
  scrollRef: AnimatedRef<ScrollView>;
}) {
  const { colors } = useTheme();
  const tc = useCopy();
  const reducedMotion = useReducedMotion();
  // Green like the header and greeting band (owner 2026-09-27); white copy passes AA on it.
  const stops = v2HomeGreetingBandGradient(colors);
  const topTint = stops[0][1];
  const name = resolveHomeGreetingName(greetingName);
  const [bandSize, setBandSize] = useState<{ width: number; height: number } | null>(null);
  const scrollY = useScrollOffset(scrollRef);
  const parallax = useAnimatedStyle(
    () => ({
      transform: [
        {
          translateY: reducedMotion
            ? 0
            : interpolate(
                scrollY.value,
                [0, PARALLAX_RANGE],
                [0, PARALLAX_RANGE * PARALLAX_FACTOR],
                Extrapolation.CLAMP,
              ),
        },
      ],
    }),
    Platform.OS === "web" ? [reducedMotion] : undefined,
  );

  return (
    <View
      onLayout={(event: LayoutChangeEvent) => {
        const { width, height } = event.nativeEvent.layout;
        setBandSize((current) =>
          current && current.width === width && current.height === height
            ? current
            : { width, height },
        );
      }}
      style={styles.band}
      testID="home-v2-hero"
    >
      <View
        accessibilityElementsHidden
        aria-hidden
        importantForAccessibility="no-hide-descendants"
        style={[styles.overscrollFill, { backgroundColor: topTint }]}
      />
      <View
        accessibilityElementsHidden
        aria-hidden
        importantForAccessibility="no-hide-descendants"
        style={[styles.clip, { backgroundColor: topTint }]}
      >
        <Animated.View style={[styles.layer, parallax]}>
          <LinearGradientFill
            direction="toBottom"
            size={bandSize ?? undefined}
            stops={stops}
          />
        </Animated.View>
      </View>
      <View style={styles.content}>
        <DetectedRegionBanner onChangePress={onRegionChange} surface="neutral" />
        <View style={styles.copyRow}>
          <View style={styles.copy}>
            <Text
              accessibilityRole="header"
              numberOfLines={3}
              style={[styles.headline, { color: v2OnHomeGreen }]}
            >
              {name ? tc("Hi, {name}", { name }) : tc("Every shop starts here.")}
            </Text>
            {name ? (
              <Text numberOfLines={2} style={[styles.subline, { color: v2OnHomeGreen }]}>
                {tc("Every shop starts here.")}
              </Text>
            ) : null}
          </View>
          <HomeV2HeroArt />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  band: {
    position: "relative",
    width: "100%",
  },
  overscrollFill: {
    position: "absolute",
    left: 0,
    right: 0,
    top: -OVERSCROLL_FILL,
    height: OVERSCROLL_FILL,
  },
  clip: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    overflow: "hidden",
  },
  layer: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  content: {
    paddingTop: HOME_V2_HEADER_TUCK + v2Space.sm,
    paddingBottom: HOME_V2_CARD_OVERLAP + v2Space.lg,
    paddingHorizontal: v2Space.gutter,
    gap: v2Space.sm,
  },
  copyRow: {
    minHeight: ART_HEIGHT,
    justifyContent: "center",
  },
  copy: {
    paddingRight: ART_WIDTH - v2Space.md,
    gap: v2Space.xs,
  },
  headline: {
    fontSize: 22,
    lineHeight: 30,
    fontWeight: "800",
  },
  subline: {
    fontSize: 15,
    lineHeight: 22,
  },
  art: {
    position: "absolute",
    top: 0,
    // Same inset from the band's edge as before: the row sits inside the gutter.
    right: v2Space.sm - v2Space.gutter,
    width: ART_WIDTH,
    height: ART_HEIGHT,
    pointerEvents: "none",
  },
  shape: {
    position: "absolute",
  },
  shapeFill: {
    flex: 1,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
  },
  sparkle: {
    position: "absolute",
    top: 0,
    right: 4,
  },
});
