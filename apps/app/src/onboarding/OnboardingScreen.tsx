import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { Image } from "expo-image";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { LinearGradientFill } from "@mobile/components/GradientFill";
import { OnboardingBackdrop } from "@mobile/onboarding/OnboardingBackdrop";
import { mobileTabletHeaderGradientStops } from "@mobile/screens/home/homeAssets";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useCopy } from "@mobile/i18n/useCopy";
import { ShoppingCountryChip } from "@mobile/screens/guide/signin/ShoppingCountryChip";
import {
  ONBOARDING_CARDS,
  type OnboardingCard,
  type OnboardingLogo,
} from "@mobile/onboarding/onboardingCards";
import { motion } from "@mobile/theme/motion";
import { Text } from "@mobile/theme/AppText";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { radii, spacing, typography } from "@mobile/theme/tokens";

/** Chip diameter as a fraction of the stage width, before each logo's scale. */
const CHIP_UNIT = 0.26;
/** Gap between one chip landing and the next, in ms. */
const STAGGER_MS = 70;

/**
 * Drives one element's entrance from 0 to 1, staggered by its index.
 *
 * The kick belongs in an effect, not in the component body. Reanimated's strict
 * mode warns on reading a shared value during render, and here that warning was
 * pointing at something real: the old code also WROTE during render. A
 * render-phase side effect is something React is free to run twice or discard,
 * so the spring could restart on a re-render or never start at all. The
 * `progress.value === 0` guard it leaned on was an attempt to make a render
 * idempotent, which an effect gives for free.
 *
 * Reduced Motion is handled in both directions: the value starts at 1 so the
 * first paint is already settled, and the effect re-snaps it if the setting is
 * turned on while a spring is still in flight.
 */
function useEntranceProgress(index: number, reducedMotion: boolean) {
  const progress = useSharedValue(reducedMotion ? 1 : 0);

  useEffect(() => {
    if (reducedMotion) {
      progress.value = 1;
      return;
    }
    progress.value = withDelay(
      index * STAGGER_MS,
      withSpring(1, motion.spring.gentle),
    );
  }, [index, progress, reducedMotion]);

  return progress;
}

/**
 * One brand or payout mark, on a white chip, springing into place.
 *
 * The chip is white rather than tinted because the marks arrived trimmed to
 * their own ink — a tinted plate would fight Shopee's orange and Lazada's
 * gradient. White reads as "these are theirs, not ours".
 */
function LogoChip({
  logo,
  index,
  size,
  reducedMotion,
}: {
  logo: OnboardingLogo;
  index: number;
  size: number;
  reducedMotion: boolean;
}) {
  const { colors } = useTheme();
  // Starts the drift the moment the chip mounts. A card the member never swipes
  // to still pays the (tiny) cost, which is the trade for not wiring scroll
  // position into every chip.
  const progress = useEntranceProgress(index, reducedMotion);

  const style = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [
      { scale: 0.7 + progress.value * 0.3 },
      { translateY: (1 - progress.value) * 18 },
    ],
  }));

  const diameter = size * CHIP_UNIT * logo.scale;
  return (
    <Animated.View
      accessibilityLabel={logo.label}
      accessibilityRole="image"
      style={[
        styles.chip,
        style,
        {
          backgroundColor: colors.card,
          borderColor: colors.border,
          height: diameter,
          left: logo.x * (size - diameter),
          top: logo.y * (size - diameter),
          width: diameter,
        },
      ]}
      testID={`onboarding-logo-${logo.id}`}
    >
      <Image
        contentFit="contain"
        source={logo.source}
        style={styles.chipImage}
        transition={0}
      />
    </Animated.View>
  );
}

/**
 * Payout rails as white pills, staggered.
 *
 * The scatter this replaced left Telegram alone under a gap: five marks do not
 * divide into a balanced cluster the way nine do. A stack gives them a reading
 * order and an obvious shared shape — which is also the deck's treatment, where
 * the rails are rectangles and only the brands are circles.
 */
function PayoutStack({
  logos,
  reducedMotion,
  size,
}: {
  logos: readonly OnboardingLogo[];
  reducedMotion: boolean;
  size: number;
}) {
  return (
    <View style={[styles.stack, { width: size }]}>
      {logos.map((logo, index) => (
        <PayoutPill
          index={index}
          key={logo.id}
          logo={logo}
          reducedMotion={reducedMotion}
          // Alternating indent, widest in the middle: a straight column of
          // equal pills is the same lattice problem in one dimension.
          width={size * (index % 2 === 0 ? 0.78 : 0.62)}
        />
      ))}
    </View>
  );
}

function PayoutPill({
  index,
  logo,
  reducedMotion,
  width,
}: {
  index: number;
  logo: OnboardingLogo;
  reducedMotion: boolean;
  width: number;
}) {
  const { colors } = useTheme();
  const progress = useEntranceProgress(index, reducedMotion);
  const style = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [{ translateX: (1 - progress.value) * -24 }],
  }));
  return (
    <Animated.View
      accessibilityLabel={logo.label}
      accessibilityRole="image"
      style={[
        styles.pill,
        style,
        {
          alignSelf: index % 2 === 0 ? "flex-start" : "flex-end",
          backgroundColor: colors.card,
          width,
        },
      ]}
      testID={`onboarding-logo-${logo.id}`}
    >
      {logo.wordmark ? (
        // A brand name, kept as written in every language.
        <Text numberOfLines={1} style={[styles.pillWordmark, { color: colors.ink }]}>
          {logo.wordmark}
        </Text>
      ) : (
        <Image
          contentFit="contain"
          source={logo.source}
          style={styles.pillImage}
          transition={0}
        />
      )}
    </Animated.View>
  );
}

/**
 * The GoGoLink card has no third-party marks to scatter — its subject is the
 * act of pasting a link — so it draws the result instead: a URL dropped in, and
 * the brand it resolved to, tracked.
 *
 * The Shopee mark is the one from card one, reused rather than re-bundled, so
 * the payoff is visibly the same catalogue the first card promised.
 */
function GoLinkStage({ size }: { size: number }) {
  const { colors } = useTheme();
  const tc = useCopy();
  return (
    <View style={[styles.stage, { height: size, width: size }]}>
      <View
        style={[
          styles.linkCard,
          { backgroundColor: colors.card, borderColor: colors.border },
        ]}
        testID="onboarding-golink-stage"
      >
        <Text
          numberOfLines={1}
          style={[styles.linkUrl, { color: colors.muted }]}
        >
          https://shopee.co.th/…
        </Text>
        <View
          style={[styles.linkDivider, { backgroundColor: colors.border }]}
        />
        <View style={styles.linkResult}>
          {/*
           * No chip behind it: the mark sits straight on the card. A circular
           * plate was one frame too many — the card is already the surface,
           * and the round crop clipped the wordmark's descender.
           */}
          <Image
            contentFit="contain"
            source={require("../../assets/onboarding/brand-shopee.webp")}
            style={styles.linkBrand}
            transition={0}
          />
          <View style={[styles.linkPill, { backgroundColor: colors.primary }]}>
            <Text style={[styles.linkPillLabel, { color: colors.onPrimary }]}>
              {tc("Cashback tracked")}
            </Text>
          </View>
        </View>
      </View>
    </View>
  );
}

function Card({
  card,
  reducedMotion,
  stageSize,
  width,
}: {
  card: OnboardingCard;
  reducedMotion: boolean;
  stageSize: number;
  width: number;
}) {
  const { colors } = useTheme();
  const tc = useCopy();
  return (
    <View
      style={[styles.card, { width }]}
      testID={`onboarding-card-${card.id}`}
    >
      {/*
       * The deck's composition: the claim reads first, the proof sits beneath
       * it. The previous pass had this inverted — art on top, copy in a white
       * sheet below — which is the generic onboarding template rather than
       * this brand's own layout.
       *
       * White is safe here because the gradient's top stop is #006B52 (7.4:1),
       * not the mint the palette warns about.
       */}
      <View style={styles.copy}>
        <Text style={[styles.title, { color: colors.onPrimary }]}>
          {tc(card.title)}
        </Text>
        <Text style={[styles.body, { color: colors.onPrimary, opacity: 0.88 }]}>
          {tc(card.body)}
        </Text>
      </View>
      <View style={styles.artArea}>
        {card.art === "cluster" ? (
          <View style={[styles.stage, { height: stageSize, width: stageSize }]}>
            {card.logos.map((logo, index) => (
              <LogoChip
                index={index}
                key={logo.id}
                logo={logo}
                reducedMotion={reducedMotion}
                size={stageSize}
              />
            ))}
          </View>
        ) : card.art === "stack" ? (
          <PayoutStack
            logos={card.logos}
            reducedMotion={reducedMotion}
            size={stageSize}
          />
        ) : (
          <GoLinkStage size={stageSize} />
        )}
      </View>
    </View>
  );
}

export function OnboardingScreen({
  onFinish,
  onHowItWorks,
}: {
  onFinish: () => void;
  /**
   * The last card's "How it works" link (design C1). The route passes it only
   * while `how-it-works-v1` is on; it finishes the intro like the CTA, then
   * opens the page.
   */
  onHowItWorks?: () => void;
}) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const tc = useCopy();
  const reducedMotion = useReducedMotion();
  const { width: windowWidth } = useWindowDimensions();
  const [pageWidth, setPageWidth] = useState(windowWidth);
  const [pageHeight, setPageHeight] = useState(0);
  const [index, setIndex] = useState(0);
  const scroller = useRef<ScrollView>(null);

  const stageSize = useMemo(
    () => Math.min(pageWidth - spacing.lg * 2, 360),
    [pageWidth],
  );
  const last = ONBOARDING_CARDS.length - 1;

  const onLayout = useCallback((event: LayoutChangeEvent) => {
    setPageWidth(event.nativeEvent.layout.width);
    setPageHeight(event.nativeEvent.layout.height);
  }, []);

  const onScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      const next = Math.round(
        event.nativeEvent.contentOffset.x / Math.max(1, pageWidth),
      );
      setIndex((current) => (current === next ? current : next));
    },
    [pageWidth],
  );

  const advance = useCallback(() => {
    if (index >= last) {
      onFinish();
      return;
    }
    scroller.current?.scrollTo({
      animated: !reducedMotion,
      x: (index + 1) * pageWidth,
    });
    // Keep the dots honest even when the scroll event is throttled away.
    setIndex(index + 1);
  }, [index, last, onFinish, pageWidth, reducedMotion]);

  return (
    <View
      onLayout={onLayout}
      style={[
        styles.screen,
        {
          // The gradient paints this; the flat colour is only the fallback
          // beneath it.
          backgroundColor: colors.primary,
          // No bottom padding: the white footer owns the home-indicator inset,
          // so the sheet runs to the screen edge instead of leaving a strip of
          // green under the button.
          paddingTop: insets.top + spacing.sm,
        },
      ]}
      testID="onboarding-screen"
    >
      <LinearGradientFill
        direction="toBottom"
        size={{ height: pageHeight, width: pageWidth }}
        stops={mobileTabletHeaderGradientStops}
      />
      <OnboardingBackdrop height={pageHeight} width={pageWidth} />
      <View style={styles.skipRow} testID="onboarding-top-row">
        {/* "Shopping in", opposite Skip (owner pick A1); flag-gated inside, white on the green ground. */}
        <ShoppingCountryChip style={styles.shoppingCountry} tone="band" />
        <MotionPressable
          accessibilityLabel={tc("Skip")}
          accessibilityRole="button"
          onPress={onFinish}
          pressScale={motion.scale.press}
          style={styles.skip}
          testID="onboarding-skip"
        >
          {/* White clears AA on the #006B52 top of the gradient (7.4:1). */}
          <Text style={[styles.skipLabel, { color: colors.onPrimary }]}>
            {tc("Skip")}
          </Text>
        </MotionPressable>
      </View>

      <ScrollView
        horizontal
        onMomentumScrollEnd={onScroll}
        onScroll={onScroll}
        pagingEnabled
        ref={scroller}
        scrollEventThrottle={32}
        showsHorizontalScrollIndicator={false}
        style={styles.pager}
        testID="onboarding-pager"
      >
        {ONBOARDING_CARDS.map((card) => (
          <Card
            card={card}
            key={card.id}
            reducedMotion={reducedMotion}
            stageSize={stageSize}
            width={pageWidth}
          />
        ))}
      </ScrollView>

      <View
        style={[styles.footer, { paddingBottom: insets.bottom + spacing.md }]}
      >
        <View style={styles.dots} testID="onboarding-dots">
          {ONBOARDING_CARDS.map((card, dot) => (
            <Dot
              active={dot === index}
              key={card.id}
              reducedMotion={reducedMotion}
            />
          ))}
        </View>

        <MotionPressable
          accessibilityLabel={index >= last ? tc("Start earning") : tc("Next")}
          accessibilityRole="button"
          onPress={advance}
          pressScale={motion.scale.press}
          // White on the green ground: a mint button would vanish into it.
          style={[styles.cta, { backgroundColor: colors.card }]}
          testID="onboarding-cta"
        >
          <Text style={[styles.ctaLabel, { color: colors.onPrimaryDark }]}>
            {index >= last ? tc("Start earning") : tc("Next")}
          </Text>
        </MotionPressable>

        {/*
         * The slot is held on every card so the pager does not jump when the
         * link appears on the last one; only the last card fills it.
         */}
        {onHowItWorks ? (
          <View style={styles.secondarySlot}>
            {index >= last ? (
              <MotionPressable
                accessibilityLabel={tc("How it works")}
                accessibilityRole="button"
                onPress={onHowItWorks}
                pressScale={motion.scale.press}
                style={styles.secondary}
                testID="onboarding-how-it-works"
              >
                {/*
                 * Dark ink, not white: down here the gradient reaches #20C7A1,
                 * where white measures 2.15:1 and this ink 7.95:1.
                 */}
                <Text style={[styles.secondaryLabel, { color: colors.onPrimaryDark }]}>
                  {tc("How it works")}
                </Text>
              </MotionPressable>
            ) : null}
          </View>
        ) : null}
      </View>
    </View>
  );
}

/** The active dot widens into a pill rather than just changing colour. */
function Dot({
  active,
  reducedMotion,
}: {
  active: boolean;
  reducedMotion: boolean;
}) {
  const { colors } = useTheme();
  const style = useAnimatedStyle(() => ({
    width: reducedMotion
      ? active
        ? 22
        : 6
      : withTiming(active ? 22 : 6, {
          duration: motion.duration.bottomNavSelection,
        }),
  }));
  return (
    <Animated.View
      style={[
        styles.dot,
        style,
        {
          backgroundColor: colors.onPrimary,
          opacity: active ? 1 : 0.4,
        },
      ]}
    />
  );
}

const styles = StyleSheet.create({
  body: {
    fontSize: typography.body,
    lineHeight: typography.bodyLineHeight,
    textAlign: "center",
  },
  card: { flexGrow: 1 },
  chip: {
    alignItems: "center",
    borderRadius: radii.chip,
    boxShadow: "0 8px 20px rgba(0, 0, 0, 0.12)",
    justifyContent: "center",
    overflow: "hidden",
    padding: spacing.sm,
    position: "absolute",
  },
  chipImage: { height: "100%", width: "100%" },
  artArea: { alignItems: "center", flex: 1, justifyContent: "center" },
  copy: {
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
  },
  cta: {
    alignItems: "center",
    borderRadius: radii.chip,
    justifyContent: "center",
    marginHorizontal: spacing.lg,
    minHeight: 44,
  },
  ctaLabel: { fontSize: typography.action, fontWeight: "700" },
  dot: { borderRadius: radii.chip, height: 6 },
  dots: {
    alignItems: "center",
    flexDirection: "row",
    gap: spacing.sm,
    justifyContent: "center",
  },
  linkBrand: { height: 44, width: 44 },
  linkCard: {
    borderRadius: radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    gap: spacing.md,
    padding: spacing.lg,
    width: "92%",
  },
  linkDivider: { height: StyleSheet.hairlineWidth },
  linkResult: {
    alignItems: "center",
    flexDirection: "row",
    gap: spacing.md,
  },
  linkPill: {
    alignItems: "center",
    borderRadius: radii.chip,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  linkPillLabel: { fontSize: typography.caption, fontWeight: "700" },
  linkUrl: { fontSize: typography.caption },
  pager: { flex: 1 },
  pill: {
    alignItems: "center",
    borderRadius: radii.md,
    boxShadow: "0 6px 18px rgba(0, 0, 0, 0.10)",
    height: 62,
    justifyContent: "center",
    paddingHorizontal: spacing.lg,
  },
  pillImage: { height: "58%", width: "100%" },
  pillWordmark: { fontSize: 24, fontWeight: "800", letterSpacing: -0.3 },
  footer: { gap: spacing.lg, paddingTop: spacing.md },
  secondary: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: 44,
    paddingHorizontal: spacing.md,
  },
  secondaryLabel: {
    fontSize: typography.label,
    fontWeight: "600",
    textDecorationLine: "underline",
  },
  secondarySlot: { alignItems: "center", marginTop: -spacing.sm, minHeight: 44 },
  screen: { flex: 1 },
  shoppingCountry: { marginLeft: spacing.sm, marginRight: spacing.sm },
  // Skip keeps the right edge whether or not the chip is there.
  skip: { marginLeft: "auto", paddingHorizontal: spacing.md, paddingVertical: spacing.sm },
  skipLabel: { fontSize: typography.label, fontWeight: "600" },
  skipRow: { alignItems: "center", flexDirection: "row", paddingHorizontal: spacing.md },
  stack: { gap: spacing.md },
  stage: { alignItems: "center", justifyContent: "center" },
  title: {
    fontSize: typography.headline,
    lineHeight: 34,
    fontWeight: "800",
    textAlign: "center",
  },
});
