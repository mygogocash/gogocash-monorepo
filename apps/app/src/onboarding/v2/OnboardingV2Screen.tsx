import { useCallback, useMemo, useRef, useState } from "react";
import {
  AppState,
  StyleSheet,
  View,
  useWindowDimensions,
  type AppStateStatus,
  type LayoutChangeEvent,
  type ScrollView,
} from "react-native";
import { useFocusEffect } from "expo-router";
import { Image } from "expo-image";
import { StatusBar } from "expo-status-bar";
import Animated, {
  Extrapolation,
  interpolate,
  runOnJS,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useSharedValue,
  type SharedValue,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { LinearGradientFill } from "@mobile/components/GradientFill";
import { SpringPressable } from "@mobile/components/SpringPressable";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useCopy } from "@mobile/i18n/useCopy";
import {
  ONBOARDING_CARDS,
  type OnboardingCard,
} from "@mobile/onboarding/onboardingCards";
import { OnboardingSlideArt } from "@mobile/onboarding/v2/OnboardingSlideArt";
import { OnboardingStoryProgress } from "@mobile/onboarding/v2/OnboardingStoryProgress";
import {
  ONBOARDING_V2_CARD,
  ONBOARDING_V2_COLUMN_MAX,
  onboardingV2CardSize,
  onboardingV2Palette,
  type OnboardingV2Palette,
} from "@mobile/onboarding/v2/onboardingV2Model";
import { Text } from "@mobile/theme/AppText";
import { motion } from "@mobile/theme/motion";
import { SERVICE_ART_ACCENTS } from "@mobile/theme/serviceColors";
import { v2Shape } from "@mobile/theme/v2Tokens";

import logoMarkImage from "../../../assets/nav/logo.png";

/** Header row height; also the Skip pill's minimum target. */
const HEADER_HEIGHT = 44;
const LOGO_CHIP = 32;
const LOGO_MARK = 20;
const CTA_HEIGHT = 52;
/** Skip grows its touch box to 44dp all round without growing the pill. */
const SKIP_HIT_SLOP = { bottom: 8, left: 8, right: 8, top: 8 } as const;

function isForeground(status: AppStateStatus | null | undefined): boolean {
  return status !== "background" && status !== "inactive";
}

/**
 * v2 first-launch onboarding: Gojek's story intro. Each card is a full-bleed
 * slide in its own service colour (Shop, Spend, GoLink) that crossfades with
 * the swipe, under segmented story bars and an outline Skip pill. A lighter
 * card holds the illustration, whose hero art breaks the card's top edge.
 *
 * Presentational only: the route owns the seen flag and navigation, and every
 * way out (Skip, or the CTA on the last card) calls `onFinish`. The swipe is
 * manual (no timer), and the CTA is on every slide: Next, Next, Start earning.
 *
 * Motion: the background crossfade follows the finger on the UI thread; each
 * slide's art plays its entrance once; the sparkles twinkle only on the slide
 * on screen, only while this screen is focused and the app is in the
 * foreground. Reduce Motion: no crossfade (the colour snaps), no entrance, no
 * twinkle, and the CTA jumps instead of scrolling.
 */
export function OnboardingV2Screen({ onFinish }: { onFinish: () => void }) {
  const insets = useSafeAreaInsets();
  const tc = useCopy();
  const reducedMotion = useReducedMotion();
  const viewport = useWindowDimensions();
  const [size, setSize] = useState({
    height: viewport.height,
    width: viewport.width,
  });
  const [index, setIndex] = useState(0);
  const [focused, setFocused] = useState(false);
  const [appActive, setAppActive] = useState(() =>
    isForeground(AppState.currentState),
  );
  const scroller = useRef<ScrollView>(null);
  const scrollX = useSharedValue(0);
  const pageWidth = useSharedValue(viewport.width);
  const settledPage = useSharedValue(0);
  // The page a CTA-driven scroll is heading for, or -1 when none is. While
  // one is in flight the pages it passes are not the member's position.
  const scrollTarget = useSharedValue(-1);

  const cards = ONBOARDING_CARDS;
  const last = cards.length - 1;
  const palettes = useMemo(
    () => cards.map((card, slide) => onboardingV2Palette(card.id, slide === last)),
    [cards, last],
  );
  const palette = palettes[Math.min(index, last)];
  const columnWidth = Math.min(size.width, ONBOARDING_V2_COLUMN_MAX);
  const card = onboardingV2CardSize(columnWidth);
  const ctaLabel = index >= last ? tc("Start earning") : tc("Next");

  // The loop owner: sparkles run only while this screen is in front and the
  // app is in the foreground. Blur and unmount release the listener.
  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      setAppActive(isForeground(AppState.currentState));
      const subscription = AppState.addEventListener("change", (status) => {
        setAppActive(isForeground(status));
      });
      return () => {
        setFocused(false);
        subscription.remove();
      };
    }, []),
  );

  const onScroll = useAnimatedScrollHandler({
    // A finger on the pager cancels the CTA's scroll: from here the swipe
    // decides the page.
    onBeginDrag: () => {
      scrollTarget.value = -1;
    },
    onScroll: (event) => {
      scrollX.value = event.contentOffset.x;
      const width = pageWidth.value;
      if (width <= 0) return;
      const page = Math.min(
        last,
        Math.max(0, Math.round(event.contentOffset.x / width)),
      );
      // A CTA scroll starts on the page it is leaving. Until it reaches its
      // target, the pages it passes would pull the index back and forth
      // (bars refilling, the CTA label flashing), so they are ignored.
      const target = scrollTarget.value;
      if (target >= 0) {
        if (page !== target) return;
        scrollTarget.value = -1;
      }
      // Cross to JS only when the page changes, not on every frame.
      if (page !== settledPage.value) {
        settledPage.value = page;
        runOnJS(setIndex)(page);
      }
    },
  });

  const onLayout = (event: LayoutChangeEvent) => {
    const { height, width } = event.nativeEvent.layout;
    pageWidth.value = width;
    setSize((current) =>
      current.height === height && current.width === width
        ? current
        : { height, width },
    );
  };

  // Keep the current card in view when the frame changes width (split view,
  // rotation): the old offset would land between two pages. This runs once
  // the pages have their new width; scrolling from onLayout would aim at a
  // pager still laid out at the old one.
  const onContentSizeChange = (contentWidth: number) => {
    const width = contentWidth / cards.length;
    if (width <= 0) return;
    scroller.current?.scrollTo({ animated: false, x: index * width });
  };

  const advance = () => {
    if (index >= last) {
      onFinish();
      return;
    }
    const next = index + 1;
    scrollTarget.value = next;
    scroller.current?.scrollTo({
      animated: !reducedMotion,
      x: next * size.width,
    });
    // Keep the bars honest even if the scroll event is throttled away.
    settledPage.value = next;
    setIndex(next);
  };

  return (
    <View
      onLayout={onLayout}
      style={[styles.screen, { backgroundColor: palettes[0].top }]}
      testID="onboarding-screen"
    >
      {/* Light status-bar content on every slide; reverts when this unmounts. */}
      <StatusBar style="light" />
      {palettes.map((layerPalette, layer) => (
        <BackgroundLayer
          activeIndex={index}
          key={cards[layer].id}
          layer={layer}
          pageWidth={pageWidth}
          palette={layerPalette}
          reducedMotion={reducedMotion}
          scrollX={scrollX}
          size={size}
        />
      ))}

      <View style={[styles.column, { paddingTop: insets.top + 8 }]}>
        <View style={styles.header}>
          <View
            accessible={false}
            accessibilityElementsHidden
            aria-hidden
            importantForAccessibility="no-hide-descendants"
            style={styles.logoChip}
          >
            <Image
              contentFit="contain"
              source={logoMarkImage}
              style={styles.logoMark}
              transition={0}
            />
          </View>
          <SpringPressable
            accessibilityLabel={tc("Skip")}
            accessibilityRole="button"
            contentStyle={styles.skip}
            hitSlop={SKIP_HIT_SLOP}
            onPress={onFinish}
            testID="onboarding-skip"
          >
            <Text style={styles.skipLabel}>{tc("Skip")}</Text>
          </SpringPressable>
        </View>
        <View style={styles.progress}>
          <OnboardingStoryProgress
            count={cards.length}
            index={index}
            label={tc(cards[Math.min(index, last)].title)}
            reducedMotion={reducedMotion}
          />
        </View>
      </View>

      <Animated.ScrollView
        horizontal
        onContentSizeChange={onContentSizeChange}
        onScroll={onScroll}
        pagingEnabled
        ref={scroller}
        scrollEventThrottle={16}
        showsHorizontalScrollIndicator={false}
        style={styles.pager}
        testID="onboarding-pager"
      >
        {cards.map((slideCard, slide) => (
          <OnboardingPage
            active={slide === index}
            card={slideCard}
            cardHeight={card.height}
            cardWidth={card.width}
            key={slideCard.id}
            palette={palettes[slide]}
            reducedMotion={reducedMotion}
            twinkle={slide === index && focused && appActive}
            width={size.width}
          />
        ))}
      </Animated.ScrollView>

      <View
        style={[
          styles.column,
          styles.footer,
          { paddingBottom: insets.bottom + 16 },
        ]}
      >
        <SpringPressable
          accessibilityLabel={ctaLabel}
          accessibilityRole="button"
          contentStyle={[styles.cta, { backgroundColor: palette.ctaFill }]}
          onPress={advance}
          pressScale={motion.scale.press}
          style={styles.ctaOuter}
          testID="onboarding-cta"
        >
          <Text style={[styles.ctaLabel, { color: palette.ctaLabel }]}>
            {ctaLabel}
          </Text>
        </SpringPressable>
      </View>
    </View>
  );
}

/**
 * One slide's full-screen gradient. Layers stack in slide order; layer 0 is
 * always opaque and each later layer fades in over the one below as its page
 * scrolls into view, so the midpoint of a swipe is an even blend of the two
 * slides (a fade-in-and-out per layer would let slide 0 bleed through).
 */
function BackgroundLayer({
  activeIndex,
  layer,
  pageWidth,
  palette,
  reducedMotion,
  scrollX,
  size,
}: {
  activeIndex: number;
  layer: number;
  pageWidth: SharedValue<number>;
  palette: OnboardingV2Palette;
  reducedMotion: boolean;
  scrollX: SharedValue<number>;
  size: { readonly height: number; readonly width: number };
}) {
  const style = useAnimatedStyle(() => {
    if (layer === 0) return { opacity: 1 };
    // Reduce Motion: the colour snaps with the page instead of following it.
    if (reducedMotion) return { opacity: layer <= activeIndex ? 1 : 0 };
    const width = pageWidth.value;
    if (width <= 0) return { opacity: layer <= activeIndex ? 1 : 0 };
    return {
      opacity: interpolate(
        scrollX.value,
        [(layer - 1) * width, layer * width],
        [0, 1],
        Extrapolation.CLAMP,
      ),
    };
  }, [activeIndex, layer, reducedMotion]);

  return (
    <Animated.View style={[StyleSheet.absoluteFill, styles.layer, style]}>
      <LinearGradientFill
        direction="toBottom"
        size={size}
        stops={[
          ["0", palette.top],
          ["1", palette.bottom],
        ]}
      />
    </Animated.View>
  );
}

function OnboardingPage({
  active,
  card,
  cardHeight,
  cardWidth,
  palette,
  reducedMotion,
  twinkle,
  width,
}: {
  active: boolean;
  card: OnboardingCard;
  cardHeight: number;
  cardWidth: number;
  palette: OnboardingV2Palette;
  reducedMotion: boolean;
  twinkle: boolean;
  width: number;
}) {
  const tc = useCopy();
  return (
    <View style={[styles.page, { width }]} testID={`onboarding-card-${card.id}`}>
      <View style={styles.pageColumn}>
        <View style={styles.spacer} />
        <View style={styles.artSlot}>
          <OnboardingSlideArt
            active={active}
            card={card}
            height={cardHeight}
            palette={palette}
            reducedMotion={reducedMotion}
            twinkle={twinkle}
            width={cardWidth}
          />
        </View>
        <Text
          accessibilityRole="header"
          style={[styles.title, { color: palette.text }]}
        >
          {tc(card.title)}
        </Text>
        <Text style={[styles.body, { color: palette.text }]}>
          {tc(card.body)}
        </Text>
        <View style={styles.spacer} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  artSlot: {
    // Room for the hero art that rises above the card's top edge.
    marginTop: ONBOARDING_V2_CARD.breakout,
  },
  body: {
    fontSize: 15,
    lineHeight: 22,
    marginTop: 12,
    maxWidth: 340,
    paddingHorizontal: 24,
    textAlign: "center",
  },
  column: {
    alignSelf: "center",
    maxWidth: ONBOARDING_V2_COLUMN_MAX,
    paddingHorizontal: 16,
    width: "100%",
  },
  cta: {
    alignItems: "center",
    borderRadius: v2Shape.pill,
    height: CTA_HEIGHT,
    justifyContent: "center",
  },
  ctaLabel: {
    fontSize: 17,
    fontWeight: "700",
    lineHeight: 24,
  },
  ctaOuter: { alignSelf: "stretch" },
  footer: { paddingTop: 16 },
  header: {
    alignItems: "center",
    flexDirection: "row",
    height: HEADER_HEIGHT,
    justifyContent: "space-between",
  },
  layer: { pointerEvents: "none" },
  logoChip: {
    alignItems: "center",
    backgroundColor: SERVICE_ART_ACCENTS.shine,
    borderRadius: v2Shape.pill,
    height: LOGO_CHIP,
    justifyContent: "center",
    width: LOGO_CHIP,
  },
  logoMark: { height: LOGO_MARK, width: LOGO_MARK },
  page: { flexGrow: 1 },
  pageColumn: {
    alignItems: "center",
    alignSelf: "center",
    flex: 1,
    maxWidth: ONBOARDING_V2_COLUMN_MAX,
    width: "100%",
  },
  pager: { flex: 1 },
  progress: { marginTop: 12 },
  screen: { flex: 1, overflow: "hidden" },
  skip: {
    alignItems: "center",
    borderColor: "rgba(255, 255, 255, 0.9)",
    borderRadius: v2Shape.pill,
    borderWidth: 1.5,
    justifyContent: "center",
    minHeight: HEADER_HEIGHT,
    paddingHorizontal: 16,
  },
  skipLabel: {
    color: SERVICE_ART_ACCENTS.shine,
    fontSize: 15,
    fontWeight: "600",
    lineHeight: 22,
  },
  spacer: { flex: 1 },
  title: {
    fontSize: 28,
    fontWeight: "800",
    lineHeight: 34,
    marginTop: 32,
    maxWidth: 340,
    paddingHorizontal: 24,
    textAlign: "center",
  },
});
