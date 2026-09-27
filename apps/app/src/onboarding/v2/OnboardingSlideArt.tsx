import type { CountryPayoutRail } from "@gogocash/contracts";
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { Image } from "expo-image";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSpring,
} from "react-native-reanimated";

import { IllustrationCard } from "@mobile/components/v2/IllustrationCard";
import { SparkleField } from "@mobile/components/v2/SparkleField";
import { ServiceArt } from "@mobile/components/v2/serviceArt/ServiceArt";
import { useCopy } from "@mobile/i18n/useCopy";
import type {
  OnboardingCard,
  OnboardingGoLinkDemo,
  OnboardingLogo,
} from "@mobile/onboarding/onboardingCards";
import { PAYOUT_RAIL_LABELS } from "@mobile/onboarding/onboardingCopy";
import { PAYOUT_RAIL_ICONS } from "@mobile/onboarding/payoutRailIcons";
import {
  ONBOARDING_V2_CARD,
  ONBOARDING_V2_SPARKLES,
  ONBOARDING_V2_STACK,
  ONBOARDING_V2_TONE,
  onboardingV2ClusterLayout,
  onboardingV2HeroBox,
  onboardingV2StackLayout,
  onboardingV2TimelineLayout,
  type OnboardingV2Box,
  type OnboardingV2Palette,
} from "@mobile/onboarding/v2/onboardingV2Model";
import { Text } from "@mobile/theme/AppText";
import { lightColors } from "@mobile/theme/colorPalettes";
import { motion } from "@mobile/theme/motion";
import { springConfig } from "@mobile/theme/reanimatedMotion";
import { SERVICE_ART_ACCENTS } from "@mobile/theme/serviceColors";
import { v2Shape, v2Surfaces } from "@mobile/theme/v2Tokens";

/** Gap between one logo popping and the next, in ms. */
const LOGO_STAGGER_MS = 30;
/** W2's journey steps draw in 150 ms apart, once (brief §4.1 Motion). */
const TIMELINE_STAGGER_MS = 150;
/** The stagger stops growing after this many logos. */
const LOGO_STAGGER_CAP = 5;
/** GoGoLink mock result: inset from the card edge and share of the inner width. */
const LINK_INSET = 20;
const LINK_WIDTH_SHARE = 0.86;
const LINK_BRAND_SIZE = 36;

/*
 * Story surfaces are theme-invariant (like Gojek's), so the white link card
 * reads with the LIGHT surface tokens in either theme.
 */
const LIGHT_SURFACES = v2Surfaces({ isDark: false });

/**
 * Drives one element's entrance from 0 to 1 the first time its slide is on
 * screen, then never again in this mount (later visits are static).
 *
 * The kick lives in an effect, never in the component body. Reduce Motion
 * starts the value settled and re-snaps it if the setting turns on mid-spring.
 * Once shown, art is never hidden again.
 */
function useActivationProgress(
  played: boolean,
  reducedMotion: boolean,
  delayMs: number,
) {
  const progress = useSharedValue(reducedMotion ? 1 : 0);

  useEffect(() => {
    if (reducedMotion) {
      progress.value = 1;
      return;
    }
    if (!played) return;
    progress.value = withDelay(delayMs, withSpring(1, springConfig("gentle")));
  }, [delayMs, played, progress, reducedMotion]);

  return progress;
}

/** Logos pop 0.88 -> 1, staggered. They stay opaque: they are content. */
function useLogoPopStyle(
  index: number,
  played: boolean,
  reducedMotion: boolean,
) {
  const progress = useActivationProgress(
    played,
    reducedMotion,
    Math.min(index, LOGO_STAGGER_CAP) * LOGO_STAGGER_MS,
  );
  return useAnimatedStyle(() => ({
    transform: [{ scale: 0.88 + 0.12 * progress.value }],
  }));
}

export function OnboardingSlideArt({
  active,
  card,
  height,
  palette,
  reducedMotion,
  twinkle,
  width,
}: {
  /** This slide is the one on screen. */
  active: boolean;
  card: OnboardingCard;
  height: number;
  palette: OnboardingV2Palette;
  reducedMotion: boolean;
  /** Run the sparkle loop (active slide, focused screen, foreground app). */
  twinkle: boolean;
  width: number;
}) {
  // Latches on the slide's first activation; the entrance plays once.
  const [played, setPlayed] = useState(false);
  useEffect(() => {
    if (active) setPlayed(true);
  }, [active]);

  return (
    <IllustrationCard
      fill={palette.cardFill}
      height={height}
      radius={ONBOARDING_V2_CARD.radius}
      testID={`onboarding-art-${card.id}`}
      width={width}
    >
      {/*
       * Painted first, and the logos and rails keep out of its box (see
       * onboardingV2Model): the hero breaks the card's top edge, never covers
       * a logo a member is meant to read, and is never covered by one.
       */}
      <HeroArt
        artId={ONBOARDING_V2_TONE[card.id].heroArtId}
        box={onboardingV2HeroBox(width)}
        played={played}
        reducedMotion={reducedMotion}
      />
      {card.art === "cluster" ? (
        <LogoCluster
          height={height}
          logos={card.logos}
          played={played}
          reducedMotion={reducedMotion}
          ring={palette.cardFill}
          width={width}
        />
      ) : card.art === "stack" ? (
        <PayoutStack
          height={height}
          iconColor={palette.bottom}
          played={played}
          rails={card.rails}
          reducedMotion={reducedMotion}
          width={width}
        />
      ) : card.art === "timeline" ? (
        <JourneyArt
          height={height}
          played={played}
          reducedMotion={reducedMotion}
          width={width}
        />
      ) : (
        <GoLinkStage demo={card.golinkDemo} width={width} />
      )}
      <SparkleField
        animated={twinkle}
        height={height}
        sparkles={ONBOARDING_V2_SPARKLES[card.id]}
        width={width}
      />
    </IllustrationCard>
  );
}

/** The slide's service illustration, rising once into its top-right corner. */
function HeroArt({
  artId,
  box,
  played,
  reducedMotion,
}: {
  artId: string;
  box: OnboardingV2Box;
  played: boolean;
  reducedMotion: boolean;
}) {
  const progress = useActivationProgress(played, reducedMotion, 0);
  const style = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [
      { translateY: (1 - progress.value) * motion.distance.cardRiseY },
    ],
  }));
  return (
    <Animated.View
      style={[
        styles.hero,
        style,
        { height: box.height, left: box.left, top: box.top, width: box.width },
      ]}
    >
      <ServiceArt id={artId} size={box.width} />
    </Animated.View>
  );
}

/**
 * Brand marks scattered off-grid on white chips, around the hero's box.
 * Positions are the model's v2 placement (fractions of the stage, like the
 * shared card data), mapped onto this wider card. The ring is the card's own
 * fill, so chips that touch still read as separate marks.
 */
function LogoCluster({
  height,
  logos,
  played,
  reducedMotion,
  ring,
  width,
}: {
  height: number;
  logos: readonly OnboardingLogo[];
  played: boolean;
  reducedMotion: boolean;
  ring: string;
  width: number;
}) {
  const boxes = onboardingV2ClusterLayout(logos, { height, width });
  return (
    <>
      {logos.map((logo, index) => (
        <LogoChip
          box={boxes[index]}
          index={index}
          key={logo.id}
          logo={logo}
          played={played}
          reducedMotion={reducedMotion}
          ring={ring}
        />
      ))}
    </>
  );
}

function LogoChip({
  box,
  index,
  logo,
  played,
  reducedMotion,
  ring,
}: {
  box: OnboardingV2Box;
  index: number;
  logo: OnboardingLogo;
  played: boolean;
  reducedMotion: boolean;
  ring: string;
}) {
  const popStyle = useLogoPopStyle(index, played, reducedMotion);
  return (
    <Animated.View
      accessibilityLabel={logo.label}
      accessibilityRole="image"
      style={[
        styles.chip,
        popStyle,
        {
          borderColor: ring,
          height: box.height,
          left: box.left,
          padding: box.width * 0.14,
          top: box.top,
          width: box.width,
        },
      ]}
      testID={`onboarding-logo-${logo.id}`}
    >
      <Image
        contentFit="contain"
        source={logo.source}
        style={styles.fillImage}
        transition={0}
      />
    </Animated.View>
  );
}

/**
 * Payout rails as white pills of alternating width and side: a generic icon
 * and the rail's name, from the market's registry row. Rails level with the
 * hero stop short of it; a short stack is centred and never balloons.
 *
 * The model's boxes set each pill's width, indent and height, but the pills
 * sit in a column rather than pinned in place, and the height is a floor. At
 * 100% text that is the same picture. With large text a two-line label (the
 * rail beside the hero on a 320pt phone) grows its pill instead of spilling
 * out of it, and the rails below move down with it. They only ever move
 * down, so none moves up into the hero's box.
 */
function PayoutStack({
  height,
  iconColor,
  played,
  rails,
  reducedMotion,
  width,
}: {
  height: number;
  iconColor: string;
  played: boolean;
  rails: readonly CountryPayoutRail[];
  reducedMotion: boolean;
  width: number;
}) {
  const boxes = onboardingV2StackLayout(rails.length, { height, width });
  if (boxes.length === 0) return null;
  return (
    <View
      style={[styles.stack, { top: boxes[0].top, width }]}
      testID="onboarding-rail-stack"
    >
      {rails.map((rail, index) => (
        <PayoutPill
          box={boxes[index]}
          iconColor={iconColor}
          index={index}
          key={rail}
          played={played}
          rail={rail}
          reducedMotion={reducedMotion}
        />
      ))}
    </View>
  );
}

function PayoutPill({
  box,
  iconColor,
  index,
  played,
  rail,
  reducedMotion,
}: {
  box: OnboardingV2Box;
  iconColor: string;
  index: number;
  played: boolean;
  rail: CountryPayoutRail;
  reducedMotion: boolean;
}) {
  const tc = useCopy();
  const popStyle = useLogoPopStyle(index, played, reducedMotion);
  const Icon = PAYOUT_RAIL_ICONS[rail];
  return (
    <Animated.View
      style={[
        styles.pill,
        popStyle,
        { marginLeft: box.left, minHeight: box.height, width: box.width },
      ]}
      testID={`onboarding-rail-${rail}`}
    >
      <View
        accessibilityElementsHidden
        aria-hidden
        importantForAccessibility="no-hide-descendants"
      >
        <Icon color={iconColor} size={20} />
      </View>
      {/* Ink on the white pill (10.4:1); wraps rather than truncating Thai. */}
      <Text numberOfLines={2} style={styles.pillLabel}>
        {tc(PAYOUT_RAIL_LABELS[rail])}
      </Text>
    </Animated.View>
  );
}

/**
 * W2's journey: the Shop art low on the left and the GoGoTrack art a step
 * up, climbing to the Spend hero (browse, track, withdraw). Decorative, like
 * every ServiceArt: the steps below the title carry the meaning.
 */
function JourneyArt({
  height,
  played,
  reducedMotion,
  width,
}: {
  height: number;
  played: boolean;
  reducedMotion: boolean;
  width: number;
}) {
  const { shop, gototrack } = onboardingV2TimelineLayout({ height, width });
  return (
    <>
      <JourneyStep
        artId="shop"
        box={shop}
        delayMs={0}
        played={played}
        reducedMotion={reducedMotion}
      />
      <JourneyStep
        artId="gototrack"
        box={gototrack}
        delayMs={TIMELINE_STAGGER_MS}
        played={played}
        reducedMotion={reducedMotion}
      />
    </>
  );
}

function JourneyStep({
  artId,
  box,
  delayMs,
  played,
  reducedMotion,
}: {
  artId: string;
  box: OnboardingV2Box;
  delayMs: number;
  played: boolean;
  reducedMotion: boolean;
}) {
  const progress = useActivationProgress(played, reducedMotion, delayMs);
  const style = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [
      { translateY: (1 - progress.value) * motion.distance.cardRiseY },
    ],
  }));
  return (
    <Animated.View
      style={[
        styles.hero,
        style,
        { height: box.height, left: box.left, top: box.top, width: box.width },
      ]}
      testID={`onboarding-journey-${artId}`}
    >
      <ServiceArt id={artId} size={box.width} />
    </Animated.View>
  );
}

/**
 * GoGoLink has no third-party marks to scatter, so it draws the result: a
 * pasted link and the brand it resolved to, tracked. The mark is card one's,
 * reused, so the payoff is visibly the same catalogue. The link and brand
 * come from the market's authored demo; with none, the stage stays empty.
 */
function GoLinkStage({
  demo,
  width,
}: {
  demo: OnboardingGoLinkDemo | null;
  width: number;
}) {
  const tc = useCopy();
  if (!demo) return null;
  return (
    <View
      style={[
        styles.linkCard,
        { width: (width - LINK_INSET * 2) * LINK_WIDTH_SHARE },
      ]}
      testID="onboarding-golink-stage"
    >
      <Text numberOfLines={1} style={styles.linkUrl}>
        {demo.url}
      </Text>
      <View style={styles.linkDivider} />
      <View style={styles.linkResult}>
        <Image
          accessibilityLabel={demo.brand.label}
          contentFit="contain"
          source={demo.brand.source}
          style={styles.linkBrand}
          transition={0}
        />
        {/* Deep ink on brand mint (8:1); white on #00CC99 would be 2.08:1. */}
        <View style={styles.linkPill}>
          <Text style={styles.linkPillLabel}>{tc("Cashback tracked")}</Text>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  chip: {
    alignItems: "center",
    backgroundColor: SERVICE_ART_ACCENTS.shine,
    borderRadius: v2Shape.pill,
    borderWidth: 1.5,
    justifyContent: "center",
    overflow: "hidden",
    position: "absolute",
  },
  fillImage: { height: "100%", width: "100%" },
  hero: { position: "absolute" },
  linkBrand: { height: LINK_BRAND_SIZE, width: LINK_BRAND_SIZE },
  linkCard: {
    backgroundColor: SERVICE_ART_ACCENTS.shine,
    borderRadius: v2Shape.card,
    bottom: LINK_INSET,
    gap: 10,
    left: LINK_INSET,
    paddingHorizontal: 16,
    paddingVertical: 14,
    position: "absolute",
  },
  linkDivider: {
    backgroundColor: LIGHT_SURFACES.borderSubtle,
    height: StyleSheet.hairlineWidth,
  },
  linkPill: {
    backgroundColor: lightColors.primary,
    borderRadius: v2Shape.pill,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  linkPillLabel: {
    color: lightColors.onPrimaryDark,
    fontSize: 13,
    fontWeight: "700",
    lineHeight: 18,
  },
  linkResult: { alignItems: "center", flexDirection: "row", gap: 12 },
  linkUrl: {
    color: lightColors.ink,
    fontSize: 13,
    lineHeight: 18,
  },
  pill: {
    alignItems: "center",
    backgroundColor: SERVICE_ART_ACCENTS.shine,
    borderRadius: v2Shape.logo,
    flexDirection: "row",
    gap: 8,
    paddingHorizontal: 14,
  },
  pillLabel: {
    color: lightColors.ink,
    flexShrink: 1,
    fontSize: 15,
    fontWeight: "700",
    lineHeight: 20,
  },
  // The rails' column: pinned where the first rail starts, flowing down.
  stack: {
    alignItems: "flex-start",
    gap: ONBOARDING_V2_STACK.gap,
    left: 0,
    position: "absolute",
  },
});
