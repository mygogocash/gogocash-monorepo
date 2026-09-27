import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AppState,
  Pressable,
  ScrollView as PageScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
  type AccessibilityActionEvent,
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
import { useActiveLocale, useCopy } from "@mobile/i18n/useCopy";
import type { OnboardingCard } from "@mobile/onboarding/onboardingCards";
import {
  HOW_IT_WORKS_STEPS,
  WELCOME_FREE_NOTE,
} from "@mobile/onboarding/onboardingCopy";
import { OnboardingHowItWorksArt } from "@mobile/onboarding/v2/OnboardingHowItWorksArt";
import { OnboardingSlideArt } from "@mobile/onboarding/v2/OnboardingSlideArt";
import { OnboardingStoryProgress } from "@mobile/onboarding/v2/OnboardingStoryProgress";
import {
  ONBOARDING_V2_CARD,
  ONBOARDING_V2_COLUMN_MAX,
  ONBOARDING_V2_PRIMARY_CTA,
  ONBOARDING_V2_SLIDE_STATUS,
  onboardingV2CardSize,
  onboardingV2Palette,
  type OnboardingV2Palette,
} from "@mobile/onboarding/v2/onboardingV2Model";
import {
  welcomePagerTarget,
  type WelcomePagerMove,
} from "@mobile/onboarding/v2/welcomeModel";
import { Text } from "@mobile/theme/AppText";
import { Globe } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { SERVICE_ART_ACCENTS } from "@mobile/theme/serviceColors";
import { v2Shape } from "@mobile/theme/v2Tokens";

import logoMarkImage from "../../../assets/nav/logo.png";

/** Header row height; also the Skip pill's and language chip's minimum target. */
const HEADER_HEIGHT = 44;
const LOGO_CHIP = 32;
const LOGO_MARK = 20;
const CTA_HEIGHT = 52;
/** Skip grows its touch box to 44dp all round without growing the pill. */
const SKIP_HIT_SLOP = { bottom: 8, left: 8, right: 8, top: 8 } as const;

/** The language chip's short label: the language's own name, as the brief draws it. */
const LANGUAGE_CHIP_LABEL = { en: "EN", th: "ไทย", vi: "VI" } as const;

function isForeground(status: AppStateStatus | null | undefined): boolean {
  return status !== "background" && status !== "inactive";
}

/** Welcome 2.0's ways out and its language chip. The route owns all three. */
export type OnboardingWelcomeActions = {
  /** Get started: guest Home (D1). */
  readonly onGetStarted: () => void;
  /** I already have an account: sign-in. */
  readonly onHaveAccount: () => void;
  /** Opens the language and region sheet. */
  readonly onOpenLanguage: () => void;
};

type SharedProps = {
  /** The slides, in order; the route builds them for the member's market. */
  readonly cards: readonly OnboardingCard[];
  /** Each slide the pager settles on, for `onboarding_step_viewed`. */
  readonly onStepViewed?: (index: number) => void;
};

export type OnboardingV2ScreenProps = SharedProps &
  (
    | {
        /** Today's story intro: Next, Next, Start earning, and Skip. */
        readonly onFinish: () => void;
        readonly welcome?: undefined;
      }
    | {
        /** Welcome 2.0 (brief §4.1): pinned Get started + I already have an account. */
        readonly welcome: OnboardingWelcomeActions;
        readonly onFinish?: undefined;
      }
  );

/** Everything a slide says, for the Welcome pager's single spoken label. */
function slideAnnouncement(
  card: OnboardingCard,
  tc: (english: string) => string,
): string {
  const lines = [tc(card.title)];
  if (card.body) lines.push(tc(card.body));
  if (card.art === "timeline") {
    lines.push(...HOW_IT_WORKS_STEPS.map((step) => tc(step)));
    if (card.railsLine) lines.push(tc(card.railsLine));
    lines.push(tc(WELCOME_FREE_NOTE.title), tc(WELCOME_FREE_NOTE.body));
  }
  return lines.join("\n");
}

/**
 * v2 first-launch onboarding: Gojek's story intro. Each card is a full-bleed
 * slide in its own service colour that crossfades with the swipe, under
 * segmented story bars. A lighter card holds the illustration, whose hero art
 * breaks the card's top edge.
 *
 * Two modes, one pager:
 *
 * - Story (today's, `onFinish`): an outline Skip pill, and a CTA on every
 *   slide that reads Next, Next, Start earning.
 * - Welcome 2.0 (`welcome`, brief §4.1): a language chip where Skip was, and
 *   Get started (pale-mint primary) with "I already have an account" pinned
 *   on every slide. Get started is the skip, so there is no Next. Swipe, tap
 *   the art's left or right third, or tap a story segment to move; nothing
 *   auto-advances and the last slide never finishes by itself. The pager is
 *   one adjustable element (the slide's text as its label, "Slide n of
 *   total, <title>" as its value), so a screen reader swipes up or down to
 *   change slides and hears which one it reached. The art shrinks first
 *   at large text sizes and the page scrolls; the exits stay pinned.
 *
 * Presentational only: the route owns the seen flag, navigation and events.
 *
 * Motion: the background crossfade follows the finger on the UI thread; each
 * slide's art plays its entrance once; the sparkles twinkle only on the slide
 * on screen, only while this screen is focused and the app is in the
 * foreground. Reduce Motion: no crossfade (the colour snaps), no entrance, no
 * twinkle, the W2 steps are drawn in place, and moves jump instead of
 * scrolling.
 */
export function OnboardingV2Screen(props: OnboardingV2ScreenProps) {
  const { cards, onStepViewed, welcome } = props;
  const insets = useSafeAreaInsets();
  const tc = useCopy();
  const locale = useActiveLocale();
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

  const last = Math.max(0, cards.length - 1);
  // A slide list that shrinks under the member (the region changed) keeps
  // the index on a slide that still exists.
  const current = Math.min(index, last);
  const palettes = useMemo(
    () => cards.map((card, slide) => onboardingV2Palette(card.id, slide === last)),
    [cards, last],
  );
  const palette = palettes[current] ?? onboardingV2Palette("brands", false);
  const columnWidth = Math.min(size.width, ONBOARDING_V2_COLUMN_MAX);
  // Welcome 2.0 shrinks the art first at large text sizes (brief §7); the
  // story mode keeps today's fixed card.
  const card = onboardingV2CardSize(
    columnWidth,
    welcome ? viewport.fontScale : 1,
  );
  const ctaLabel = current >= last ? tc("Start earning") : tc("Next");

  // Reports the slide on screen once per change (the first slide on mount).
  const reportStep = useRef(onStepViewed);
  reportStep.current = onStepViewed;
  useEffect(() => {
    reportStep.current?.(current);
  }, [current]);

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
    setSize((previous) =>
      previous.height === height && previous.width === width
        ? previous
        : { height, width },
    );
  };

  // Keep the current card in view when the frame changes width (split view,
  // rotation): the old offset would land between two pages. This runs once
  // the pages have their new width; scrolling from onLayout would aim at a
  // pager still laid out at the old one.
  const onContentSizeChange = (contentWidth: number) => {
    const width = contentWidth / Math.max(1, cards.length);
    if (width <= 0) return;
    scroller.current?.scrollTo({ animated: false, x: current * width });
  };

  const goTo = (move: WelcomePagerMove) => {
    const next = welcomePagerTarget(current, move, cards.length);
    if (next === current) return;
    scrollTarget.value = next;
    scroller.current?.scrollTo({
      animated: !reducedMotion,
      x: next * size.width,
    });
    // Keep the bars honest even if the scroll event is throttled away.
    settledPage.value = next;
    setIndex(next);
  };

  const advance = () => {
    if (current >= last) {
      props.onFinish?.();
      return;
    }
    goTo("increment");
  };

  const onPagerAction = (event: AccessibilityActionEvent) => {
    const action = event.nativeEvent.actionName;
    if (action === "increment" || action === "decrement") goTo(action);
  };

  const currentCard = cards[current];
  const slideStatus = tc(ONBOARDING_V2_SLIDE_STATUS, {
    current: current + 1,
    total: cards.length,
  });
  // After a swipe up or down, a screen reader speaks only the adjustable's
  // value, so the value names the slide as well as its number.
  const slideValue = currentCard
    ? `${slideStatus}, ${tc(currentCard.title)}`
    : slideStatus;
  const languageChipLabel = LANGUAGE_CHIP_LABEL[locale] ?? LANGUAGE_CHIP_LABEL.en;

  const pager = (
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
          active={slide === current}
          card={slideCard}
          cardHeight={card.height}
          cardWidth={card.width}
          key={slideCard.id}
          onNext={welcome ? () => goTo(slide + 1) : undefined}
          onPrevious={welcome ? () => goTo(slide - 1) : undefined}
          palette={palettes[slide]}
          reducedMotion={reducedMotion}
          twinkle={slide === current && focused && appActive}
          welcome={Boolean(welcome)}
          width={size.width}
        />
      ))}
    </Animated.ScrollView>
  );

  return (
    <View
      onLayout={onLayout}
      style={[styles.screen, { backgroundColor: palettes[0]?.top ?? palette.top }]}
      testID="onboarding-screen"
    >
      {/* Light status-bar content on every slide; reverts when this unmounts. */}
      <StatusBar style="light" />
      {palettes.map((layerPalette, layer) => (
        <BackgroundLayer
          activeIndex={current}
          key={cards[layer].id}
          layer={layer}
          pageWidth={pageWidth}
          palette={layerPalette}
          reducedMotion={reducedMotion}
          scrollX={scrollX}
          size={size}
        />
      ))}

      <View
        style={[
          styles.column,
          // Welcome's segment targets reach 20.5dp below the bars; the pager
          // is painted later and would take those taps without this.
          welcome ? styles.aboveSlides : null,
          { paddingTop: insets.top + 8 },
        ]}
      >
        <View style={styles.header} testID="onboarding-header">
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
          {welcome ? (
            <SpringPressable
              // Starts from what the chip shows (WCAG 2.5.3 label in name),
              // so "EN" or "ไทย" said aloud reaches it.
              accessibilityLabel={`${tc("Language")}: ${languageChipLabel}`}
              accessibilityRole="button"
              contentStyle={styles.headerPill}
              onPress={welcome.onOpenLanguage}
              testID="onboarding-language"
            >
              <View
                accessibilityElementsHidden
                aria-hidden
                importantForAccessibility="no-hide-descendants"
              >
                <Globe color={SERVICE_ART_ACCENTS.shine} size={18} />
              </View>
              <Text style={styles.headerPillLabel}>{languageChipLabel}</Text>
            </SpringPressable>
          ) : (
            <SpringPressable
              accessibilityLabel={tc("Skip")}
              accessibilityRole="button"
              contentStyle={styles.headerPill}
              hitSlop={SKIP_HIT_SLOP}
              onPress={props.onFinish}
              testID="onboarding-skip"
            >
              <Text style={styles.headerPillLabel}>{tc("Skip")}</Text>
            </SpringPressable>
          )}
        </View>
        <View style={styles.progress}>
          <OnboardingStoryProgress
            count={cards.length}
            index={current}
            label={currentCard ? tc(currentCard.title) : ""}
            onSelect={welcome ? (segment) => goTo(segment) : undefined}
            reducedMotion={reducedMotion}
          />
        </View>
      </View>

      {welcome ? (
        <View
          accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
          accessibilityLabel={currentCard ? slideAnnouncement(currentCard, tc) : ""}
          accessibilityRole="adjustable"
          accessibilityValue={{ text: slideValue }}
          accessible
          aria-valuetext={slideValue}
          onAccessibilityAction={onPagerAction}
          style={styles.pager}
          testID="onboarding-slides"
        >
          {pager}
        </View>
      ) : (
        pager
      )}

      <View
        style={[
          styles.column,
          styles.footer,
          { paddingBottom: insets.bottom + (welcome ? 8 : 16) },
        ]}
      >
        {welcome ? (
          <>
            <SpringPressable
              accessibilityLabel={tc("Get started")}
              accessibilityRole="button"
              contentStyle={[
                styles.cta,
                { backgroundColor: ONBOARDING_V2_PRIMARY_CTA.fill },
              ]}
              onPress={welcome.onGetStarted}
              pressScale={motion.scale.press}
              style={styles.ctaOuter}
              testID="onboarding-get-started"
            >
              <Text
                style={[styles.ctaLabel, { color: ONBOARDING_V2_PRIMARY_CTA.label }]}
              >
                {tc("Get started")}
              </Text>
            </SpringPressable>
            <SpringPressable
              accessibilityLabel={tc("I already have an account")}
              accessibilityRole="button"
              contentStyle={styles.secondary}
              onPress={welcome.onHaveAccount}
              style={styles.ctaOuter}
              testID="onboarding-have-account"
            >
              <Text style={[styles.secondaryLabel, { color: palette.text }]}>
                {tc("I already have an account")}
              </Text>
            </SpringPressable>
          </>
        ) : (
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
        )}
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
  onNext,
  onPrevious,
  palette,
  reducedMotion,
  twinkle,
  welcome,
  width,
}: {
  active: boolean;
  card: OnboardingCard;
  cardHeight: number;
  cardWidth: number;
  /** Welcome 2.0: the art's right third moves on, the left third back. */
  onNext?: () => void;
  onPrevious?: () => void;
  palette: OnboardingV2Palette;
  reducedMotion: boolean;
  twinkle: boolean;
  welcome: boolean;
  width: number;
}) {
  const tc = useCopy();
  const content = (
    <>
      {welcome ? null : <View style={styles.spacer} />}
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
        {onPrevious && onNext ? (
          <>
            <TapZone onPress={onPrevious} side="left" testID={`onboarding-tap-previous-${card.id}`} />
            <TapZone onPress={onNext} side="right" testID={`onboarding-tap-next-${card.id}`} />
          </>
        ) : null}
      </View>
      <Text
        accessibilityRole="header"
        style={[
          styles.title,
          welcome ? styles.welcomeTitle : null,
          { color: palette.text },
        ]}
      >
        {tc(card.title)}
      </Text>
      {card.body ? (
        <Text
          style={[
            styles.body,
            welcome ? styles.welcomeBody : null,
            { color: palette.text },
          ]}
        >
          {tc(card.body)}
        </Text>
      ) : null}
      {card.art === "timeline" ? (
        <View style={styles.steps}>
          <OnboardingHowItWorksArt
            active={active}
            colors={{
              text: palette.text,
              ring: SERVICE_ART_ACCENTS.shine,
              rule: "rgba(255, 255, 255, 0.55)",
            }}
            railsLine={card.railsLine}
            reducedMotion={reducedMotion}
          />
          <Text
            style={[styles.note, { color: palette.text }]}
            testID="onboarding-free-note"
          >
            <Text style={styles.noteTitle}>{tc(WELCOME_FREE_NOTE.title)}</Text>{" "}
            {tc(WELCOME_FREE_NOTE.body)}
          </Text>
        </View>
      ) : null}
      {welcome ? null : <View style={styles.spacer} />}
    </>
  );
  return (
    <View style={[styles.page, { width }]} testID={`onboarding-card-${card.id}`}>
      {welcome ? (
        // At large text sizes a slide can outgrow the screen: it scrolls,
        // while Get started and I already have an account stay pinned.
        <PageScrollView
          contentContainerStyle={[styles.pageColumn, styles.welcomeColumn]}
          nestedScrollEnabled
          showsVerticalScrollIndicator={false}
          style={styles.pageScroll}
        >
          {content}
        </PageScrollView>
      ) : (
        <View style={styles.pageColumn}>{content}</View>
      )}
    </View>
  );
}

/**
 * An invisible third of the art that moves the story (Instagram-style). It is
 * hidden from assistive tech: the pager's adjustable action and the segment
 * buttons do the same job there. A drag that starts on it still pages,
 * because the scroll views take over the gesture once the finger moves.
 */
function TapZone({
  onPress,
  side,
  testID,
}: {
  onPress: () => void;
  side: "left" | "right";
  testID: string;
}) {
  return (
    <Pressable
      accessibilityElementsHidden
      accessible={false}
      aria-hidden
      importantForAccessibility="no-hide-descendants"
      onPress={onPress}
      style={[styles.tapZone, side === "left" ? styles.tapLeft : styles.tapRight]}
      testID={testID}
    />
  );
}

const styles = StyleSheet.create({
  aboveSlides: { zIndex: 1 },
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
    // Welcome's segment targets reach 8.5dp up into this row. The row sits
    // above them so the language chip keeps its whole 44dp, and passes
    // touches on its empty space through to the segments.
    pointerEvents: "box-none",
    zIndex: 1,
  },
  headerPill: {
    alignItems: "center",
    borderColor: "rgba(255, 255, 255, 0.9)",
    borderRadius: v2Shape.pill,
    borderWidth: 1.5,
    flexDirection: "row",
    gap: 6,
    justifyContent: "center",
    minHeight: HEADER_HEIGHT,
    paddingHorizontal: 16,
  },
  headerPillLabel: {
    color: SERVICE_ART_ACCENTS.shine,
    fontSize: 15,
    fontWeight: "600",
    lineHeight: 22,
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
  note: {
    fontSize: 15,
    lineHeight: 21,
    marginTop: 4,
  },
  noteTitle: { fontWeight: "700" },
  page: { flexGrow: 1 },
  pageColumn: {
    alignItems: "center",
    alignSelf: "center",
    flex: 1,
    maxWidth: ONBOARDING_V2_COLUMN_MAX,
    width: "100%",
  },
  pageScroll: { flex: 1 },
  pager: { flex: 1 },
  progress: { marginTop: 12 },
  screen: { flex: 1, overflow: "hidden" },
  secondary: {
    alignItems: "center",
    justifyContent: "center",
    // Full-width, 44dp target for a text button (brief §7).
    minHeight: HEADER_HEIGHT,
    paddingHorizontal: 16,
  },
  secondaryLabel: {
    fontSize: 17,
    fontWeight: "700",
    lineHeight: 24,
    textAlign: "center",
  },
  spacer: { flex: 1 },
  steps: {
    alignSelf: "stretch",
    marginTop: 20,
    paddingHorizontal: 32,
  },
  tapLeft: { left: 0 },
  tapRight: { right: 0 },
  tapZone: {
    bottom: 0,
    position: "absolute",
    top: -ONBOARDING_V2_CARD.breakout,
    width: "33%",
  },
  title: {
    fontSize: 28,
    fontWeight: "800",
    lineHeight: 34,
    marginTop: 32,
    maxWidth: 340,
    paddingHorizontal: 24,
    textAlign: "center",
  },
  // Thai: body at 1.5x line height, and room for stacked tone marks on titles.
  welcomeBody: { lineHeight: 23 },
  welcomeColumn: { flex: 0, flexGrow: 1, paddingBottom: 16, paddingTop: 8 },
  welcomeTitle: { lineHeight: 36, marginTop: 24 },
});
