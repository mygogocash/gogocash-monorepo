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
  OnboardingLogo,
} from "@mobile/onboarding/onboardingCards";
import {
  ONBOARDING_V2_CARD,
  ONBOARDING_V2_SPARKLES,
  ONBOARDING_V2_TONE,
  onboardingV2ClusterLayout,
  onboardingV2HeroBox,
  onboardingV2StackLayout,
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
          logos={card.logos}
          played={played}
          reducedMotion={reducedMotion}
          width={width}
        />
      ) : (
        <GoLinkStage width={width} />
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
 * Payout rails as white pills of alternating width and side, sized so all of
 * them fit the card's height. Rails level with the hero stop short of it.
 */
function PayoutStack({
  height,
  logos,
  played,
  reducedMotion,
  width,
}: {
  height: number;
  logos: readonly OnboardingLogo[];
  played: boolean;
  reducedMotion: boolean;
  width: number;
}) {
  const boxes = onboardingV2StackLayout(logos.length, { height, width });
  return (
    <>
      {logos.map((logo, index) => (
        <PayoutPill
          box={boxes[index]}
          index={index}
          key={logo.id}
          logo={logo}
          played={played}
          reducedMotion={reducedMotion}
        />
      ))}
    </>
  );
}

function PayoutPill({
  box,
  index,
  logo,
  played,
  reducedMotion,
}: {
  box: OnboardingV2Box;
  index: number;
  logo: OnboardingLogo;
  played: boolean;
  reducedMotion: boolean;
}) {
  const popStyle = useLogoPopStyle(index, played, reducedMotion);
  return (
    <Animated.View
      accessibilityLabel={logo.label}
      accessibilityRole="image"
      style={[
        styles.pill,
        popStyle,
        {
          height: box.height,
          left: box.left,
          top: box.top,
          width: box.width,
        },
      ]}
      testID={`onboarding-logo-${logo.id}`}
    >
      <Image
        contentFit="contain"
        source={logo.source}
        style={styles.pillImage}
        transition={0}
      />
    </Animated.View>
  );
}

/**
 * GoGoLink has no third-party marks to scatter, so it draws the result: a
 * pasted link and the brand it resolved to, tracked. The Shopee mark is card
 * one's, reused, so the payoff is visibly the same catalogue.
 */
function GoLinkStage({ width }: { width: number }) {
  const tc = useCopy();
  return (
    <View
      style={[
        styles.linkCard,
        { width: (width - LINK_INSET * 2) * LINK_WIDTH_SHARE },
      ]}
      testID="onboarding-golink-stage"
    >
      <Text numberOfLines={1} style={styles.linkUrl}>
        https://shopee.co.th/…
      </Text>
      <View style={styles.linkDivider} />
      <View style={styles.linkResult}>
        <Image
          contentFit="contain"
          source={require("../../../assets/onboarding/brand-shopee.webp")}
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
    justifyContent: "center",
    paddingHorizontal: 16,
    position: "absolute",
  },
  pillImage: { height: "62%", width: "100%" },
});
