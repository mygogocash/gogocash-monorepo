import { useEffect, useRef, useState } from "react";
import {
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { Image } from "expo-image";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { LinearGradientFill } from "@mobile/components/GradientFill";
import { SpringPressable } from "@mobile/components/SpringPressable";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useActiveLocale, useCopy } from "@mobile/i18n/useCopy";
import type { OnboardingCard } from "@mobile/onboarding/onboardingCards";
import { WELCOME_FREE_NOTE } from "@mobile/onboarding/onboardingCopy";
import { OnboardingHowItWorksArt } from "@mobile/onboarding/v2/OnboardingHowItWorksArt";
import { OnboardingSlideArt } from "@mobile/onboarding/v2/OnboardingSlideArt";
import { WelcomeSceneArt } from "@mobile/onboarding/v2/WelcomeSceneArt";
import {
  ONBOARDING_V2_SLIDE_STATUS,
  onboardingV2CardSize,
  onboardingV2Palette,
  welcomeSceneSize,
} from "@mobile/onboarding/v2/onboardingV2Model";
import { AuthLegalNoticeV2 } from "@mobile/screens/v2/auth/AuthLegalNoticeV2";
import { AuthPrimaryButtonV2 } from "@mobile/screens/v2/auth/AuthPrimaryButtonV2";
import { Text } from "@mobile/theme/AppText";
import { Globe, X } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape, v2Space, v2Surfaces, v2Type } from "@mobile/theme/v2Tokens";

import logoMarkImage from "../../../assets/nav/logo.png";

const COLUMN_MAX = 480;
const TARGET = 44;
const LOGO = 36;
const DOT = 8;
const BUTTON_HEIGHT = 52;
const ART_PADDING = 16;
const LANGUAGE_CHIP_LABEL = { en: "EN", th: "ไทย", vi: "VI" } as const;

export type WelcomeCarouselV2Props = {
  /** The slides, in order (welcomeCards for the member's market). */
  cards: readonly OnboardingCard[];
  /** "Log in". */
  onLogIn(): void;
  /** "I'm new, sign me up". */
  onSignUp(): void;
  onOpenLanguage(): void;
  /** Sign-in only: a way back to where sign-in was asked from. */
  onClose?: () => void;
  /** Each slide the pager settles on (onboarding_step_viewed). */
  onStepViewed?: (index: number) => void;
  /** "{name} invited you", for a friend who arrived by an invite link. */
  inviterName?: string | null;
  /** Test-ID prefix: "onboarding" on first launch, "auth-v2-intro" on sign-in. */
  testIDPrefix?: string;
};

/*
 * The Gojek welcome (owner call 2026-09-30; Mobbin "Gojek Onboarding"), shared
 * by first-launch onboarding and the sign-in intro so both read as one flow:
 *
 *   logo left, language right; a swipeable illustration with a title and one
 *   line each; page dots; "Log in" and "I'm new, sign me up"; the legal line.
 *
 * Both buttons lead to the same phone screen (the server decides after the
 * code whether this is a new or returning member). No guest path from here
 * (owner call 2026-09-30, option A2).
 *
 * Plain page colour in both themes; each slide's art sits on its own coloured
 * card. The art's entrance plays once and skips under Reduce Motion; paging
 * scrolls without animation then too.
 */
export function WelcomeCarouselV2({
  cards,
  onLogIn,
  onSignUp,
  onOpenLanguage,
  onClose,
  onStepViewed,
  inviterName = null,
  testIDPrefix = "onboarding",
}: WelcomeCarouselV2Props) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const insets = useSafeAreaInsets();
  const tc = useCopy();
  const locale = useActiveLocale();
  const reducedMotion = useReducedMotion();
  const viewport = useWindowDimensions();
  const [pageWidth, setPageWidth] = useState(viewport.width);
  const [index, setIndex] = useState(0);
  const scroller = useRef<ScrollView>(null);

  const last = Math.max(0, cards.length - 1);
  const current = Math.min(index, last);
  const columnWidth = Math.min(pageWidth, COLUMN_MAX);
  const art = onboardingV2CardSize(
    columnWidth - 2 * ART_PADDING,
    viewport.fontScale,
  );
  const scene = welcomeSceneSize(
    columnWidth - 2 * v2Space.gutter,
    viewport.fontScale,
  );
  const hasScenes = cards.some((card) => card.art === "scene");
  // The mockup's mint band: from the top edge down through the scene, then
  // into the page colour, so dark mode fades into near-black the same way.
  const bandHeight =
    insets.top + v2Space.xs + TARGET + v2Space.md + scene.height;
  const languageChipLabel =
    LANGUAGE_CHIP_LABEL[locale as keyof typeof LANGUAGE_CHIP_LABEL] ??
    LANGUAGE_CHIP_LABEL.en;
  const signUpLabel = tc("I'm new, sign me up");

  const reportStep = useRef(onStepViewed);
  reportStep.current = onStepViewed;
  useEffect(() => {
    reportStep.current?.(current);
  }, [current]);

  const onLayout = (event: LayoutChangeEvent) => {
    const width = event.nativeEvent.layout.width;
    if (width > 0 && width !== pageWidth) setPageWidth(width);
  };

  const onScrollEnd = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (pageWidth <= 0) return;
    const page = Math.round(event.nativeEvent.contentOffset.x / pageWidth);
    setIndex(Math.min(last, Math.max(0, page)));
  };

  const goTo = (page: number) => {
    const next = Math.min(last, Math.max(0, page));
    scroller.current?.scrollTo({
      animated: !reducedMotion,
      x: next * pageWidth,
    });
    setIndex(next);
  };

  return (
    <View
      onLayout={onLayout}
      style={[
        styles.root,
        {
          backgroundColor: surfaces.page,
          paddingBottom: insets.bottom + v2Space.md,
          paddingTop: insets.top + v2Space.xs,
        },
      ]}
      testID={`${testIDPrefix}-screen`}
    >
      {hasScenes ? (
        <View
          aria-hidden
          importantForAccessibility="no-hide-descendants"
          style={[styles.band, { height: bandHeight }]}
          testID={`${testIDPrefix}-band`}
        >
          <LinearGradientFill
            direction="toBottom"
            size={{ height: bandHeight, width: pageWidth }}
            stops={[
              ["0", colors.primarySoft],
              ["0.72", colors.primarySoft],
              ["1", surfaces.page],
            ]}
          />
        </View>
      ) : null}
      <View style={[styles.column, styles.topBar]}>
        <View style={styles.topLeft}>
          {onClose ? (
            <Pressable
              accessibilityLabel={tc("Close sign in")}
              accessibilityRole="button"
              onPress={() => onClose()}
              style={styles.close}
              testID="auth-v2-close"
            >
              <View aria-hidden importantForAccessibility="no-hide-descendants">
                <X color={surfaces.inkStrong} size={24} />
              </View>
            </Pressable>
          ) : null}
          <View aria-hidden importantForAccessibility="no-hide-descendants">
            <Image
              contentFit="contain"
              source={logoMarkImage}
              style={styles.logo}
              transition={0}
            />
          </View>
        </View>
        <SpringPressable
          accessibilityLabel={`${tc("Language")}: ${languageChipLabel}`}
          accessibilityRole="button"
          contentStyle={[
            styles.chip,
            {
              backgroundColor: colors.card,
              borderColor: surfaces.borderSubtle,
            },
          ]}
          hitSlop={(TARGET - 32) / 2}
          onPress={() => onOpenLanguage()}
          pressScale={motion.scale.subtlePress}
          testID={`${testIDPrefix}-language`}
        >
          <View aria-hidden importantForAccessibility="no-hide-descendants">
            <Globe color={colors.muted} size={16} />
          </View>
          <Text style={[styles.chipLabel, { color: colors.ink }]}>
            {languageChipLabel}
          </Text>
        </SpringPressable>
      </View>

      <ScrollView
        horizontal
        // Keep the current slide in view when the page width settles (first
        // layout, rotation, split view): the old offset would land between
        // two slides.
        onContentSizeChange={() =>
          scroller.current?.scrollTo({
            animated: false,
            x: current * pageWidth,
          })
        }
        onMomentumScrollEnd={onScrollEnd}
        pagingEnabled
        ref={scroller}
        showsHorizontalScrollIndicator={false}
        style={styles.pager}
        testID={`${testIDPrefix}-pager`}
      >
        {cards.map((card, slide) => {
          const palette = onboardingV2Palette(card.id, slide === last);
          return (
            <View
              key={card.id}
              style={[
                styles.page,
                card.art === "scene" ? styles.scenePage : null,
                { width: pageWidth },
              ]}
              testID={`${testIDPrefix}-card-${card.id}`}
            >
              <View style={[styles.column, styles.pageColumn]}>
                {card.art === "scene" ? (
                  <WelcomeSceneArt
                    active={slide === current}
                    card={card}
                    height={scene.height}
                    reducedMotion={reducedMotion}
                    width={scene.width}
                  />
                ) : (
                  <View
                    style={[
                      styles.artCard,
                      { backgroundColor: palette.top, padding: ART_PADDING },
                    ]}
                  >
                    <OnboardingSlideArt
                      active={slide === current}
                      card={card}
                      height={art.height}
                      palette={palette}
                      reducedMotion={reducedMotion}
                      twinkle={false}
                      width={art.width}
                    />
                  </View>
                )}
                <Text
                  accessibilityRole="header"
                  style={[styles.title, { color: surfaces.inkStrong }]}
                >
                  {tc(card.title)}
                </Text>
                {card.body ? (
                  <Text style={[styles.body, { color: colors.muted }]}>
                    {tc(card.body, card.bodyValues)}
                  </Text>
                ) : null}
                {card.art === "timeline" ? (
                  <View style={styles.steps}>
                    <OnboardingHowItWorksArt
                      active={slide === current}
                      colors={{
                        ring: colors.accentSoft,
                        rule: surfaces.borderSubtle,
                        text: colors.ink,
                      }}
                      railsLine={card.railsLine}
                      reducedMotion={reducedMotion}
                    />
                    <Text style={[styles.note, { color: colors.muted }]}>
                      <Text style={styles.noteTitle}>
                        {tc(WELCOME_FREE_NOTE.title)}
                      </Text>{" "}
                      {tc(WELCOME_FREE_NOTE.body)}
                    </Text>
                  </View>
                ) : null}
              </View>
            </View>
          );
        })}
      </ScrollView>

      <View style={[styles.column, styles.footer]}>
        {inviterName ? (
          <View
            accessibilityLiveRegion="polite"
            style={[styles.invite, { backgroundColor: colors.primarySoft }]}
            testID="auth-v2-invite-banner"
          >
            <Text style={[styles.inviteText, { color: colors.ink }]}>
              {tc("{name} invited you", { name: inviterName })}
            </Text>
          </View>
        ) : null}
        {cards.length > 1 ? (
          <View
            accessibilityLabel={tc(ONBOARDING_V2_SLIDE_STATUS, {
              current: current + 1,
              total: cards.length,
            })}
            accessibilityRole="tablist"
            style={styles.dots}
            testID={`${testIDPrefix}-dots`}
          >
            {cards.map((card, slide) => (
              <Pressable
                accessibilityLabel={tc(card.title)}
                accessibilityRole="tab"
                accessibilityState={{ selected: slide === current }}
                hitSlop={v2Space.xs}
                key={card.id}
                onPress={() => goTo(slide)}
                style={[
                  styles.dot,
                  slide === current ? styles.dotActive : null,
                  {
                    backgroundColor:
                      slide === current
                        ? colors.accentSoft
                        : surfaces.borderSubtle,
                  },
                ]}
              />
            ))}
          </View>
        ) : null}
        <AuthPrimaryButtonV2
          disabled={false}
          label={tc("Log in")}
          onPress={onLogIn}
          testID={`${testIDPrefix}-have-account`}
        />
        <SpringPressable
          accessibilityLabel={signUpLabel}
          accessibilityRole="button"
          contentStyle={[styles.outline, { borderColor: colors.accentSoft }]}
          onPress={() => onSignUp()}
          pressScale={motion.scale.subtlePress}
          testID={`${testIDPrefix}-get-started`}
        >
          <Text
            numberOfLines={1}
            style={[styles.outlineLabel, { color: colors.accentSoft }]}
          >
            {signUpLabel}
          </Text>
        </SpringPressable>
        <AuthLegalNoticeV2 centered />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  column: {
    alignSelf: "center",
    maxWidth: COLUMN_MAX,
    paddingHorizontal: v2Space.gutter,
    width: "100%",
  },
  topBar: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    minHeight: TARGET,
  },
  topLeft: {
    alignItems: "center",
    flexDirection: "row",
    gap: v2Space.xxs,
  },
  close: {
    alignItems: "center",
    height: TARGET,
    justifyContent: "center",
    marginLeft: -v2Space.sm,
    width: TARGET,
  },
  logo: {
    borderRadius: v2Shape.strip,
    height: LOGO,
    width: LOGO,
  },
  chip: {
    alignItems: "center",
    borderRadius: v2Shape.pill,
    borderWidth: 1,
    flexDirection: "row",
    gap: 6,
    height: 32,
    paddingHorizontal: v2Space.sm,
  },
  chipLabel: {
    ...v2Type.caption,
    fontWeight: "700",
  },
  pager: {
    flex: 1,
  },
  page: {
    justifyContent: "center",
  },
  // Scenes hang from the top so they sit on the mint band behind them.
  scenePage: {
    justifyContent: "flex-start",
    paddingTop: v2Space.md,
  },
  band: {
    left: 0,
    pointerEvents: "none",
    position: "absolute",
    right: 0,
    top: 0,
  },
  pageColumn: {
    alignItems: "center",
  },
  artCard: {
    alignItems: "center",
    borderRadius: 32,
    justifyContent: "center",
    overflow: "visible",
  },
  title: {
    ...v2Type.headline,
    marginTop: v2Space.xl,
    textAlign: "center",
  },
  body: {
    ...v2Type.body,
    marginTop: v2Space.xs,
    textAlign: "center",
  },
  steps: {
    alignSelf: "stretch",
    gap: v2Space.sm,
    marginTop: v2Space.md,
  },
  note: {
    ...v2Type.caption,
  },
  noteTitle: {
    fontWeight: "700",
  },
  footer: {
    gap: v2Space.sm,
    paddingTop: v2Space.sm,
  },
  invite: {
    alignSelf: "center",
    borderRadius: v2Shape.pill,
    paddingHorizontal: v2Space.md,
    paddingVertical: v2Space.xs,
  },
  inviteText: {
    ...v2Type.body,
    fontWeight: "600",
  },
  dots: {
    alignSelf: "center",
    flexDirection: "row",
    gap: v2Space.xs,
    marginBottom: v2Space.xs,
  },
  dot: {
    borderRadius: DOT / 2,
    height: DOT,
    width: DOT,
  },
  dotActive: {
    width: DOT * 3,
  },
  outline: {
    alignItems: "center",
    borderRadius: v2Shape.pill,
    borderWidth: 1.5,
    height: BUTTON_HEIGHT,
    justifyContent: "center",
    paddingHorizontal: v2Space.md,
  },
  outlineLabel: {
    ...v2Type.title,
  },
});
