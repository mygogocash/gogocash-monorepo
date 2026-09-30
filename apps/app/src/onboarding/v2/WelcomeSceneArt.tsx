import { StyleSheet, View } from "react-native";
import { Image } from "expo-image";

import { useCopy } from "@mobile/i18n/useCopy";
import type { OnboardingCard } from "@mobile/onboarding/onboardingCards";
import {
  WELCOME_LOGO_RING,
  WELCOME_SCENE,
  welcomeMascotBox,
} from "@mobile/onboarding/v2/onboardingV2Model";
import { Text } from "@mobile/theme/AppText";
import { lightColors } from "@mobile/theme/colorPalettes";
import { shadows } from "@mobile/theme/tokens";
import { Check } from "@mobile/theme/icons";
import { v2Shape, v2Surfaces, v2Type } from "@mobile/theme/v2Tokens";

/*
 * Tiles and the chip are white in both themes, like the mockup's: they sit on
 * the mint band, which is theme-invariant in hue.
 */
const LIGHT_SURFACES = v2Surfaces({ isDark: false });
const CHIP_CHECK = 18;

/**
 * One v2 welcome scene (owner mockup 2026-09-30): the transparent mascot art,
 * plus what the app draws itself so it can stay true per market: the ring of
 * real partner logos on the brands slide, and the "Cashback received!" chip
 * on the rewards slide (never an amount).
 *
 * The loop plays only on the slide on screen and never under Reduce Motion;
 * the still is the loop's first frame, so switching between them does not
 * jump.
 */
export function WelcomeSceneArt({
  active,
  card,
  height,
  reducedMotion,
  width,
}: {
  active: boolean;
  card: OnboardingCard;
  height: number;
  reducedMotion: boolean;
  width: number;
}) {
  const tc = useCopy();
  const scene = card.scene;
  if (!scene) return null;

  const logos = card.logos.slice(0, WELCOME_LOGO_RING.length);
  const mascot = welcomeMascotBox(logos.length > 0);
  const tile = Math.round(width * WELCOME_SCENE.logoTile);
  const playLoop = active && !reducedMotion && scene.animated !== null;

  return (
    <View
      style={{ height, width }}
      testID={`onboarding-art-${card.id}`}
    >
      <View
        aria-hidden
        importantForAccessibility="no-hide-descendants"
        style={{
          height: mascot.height * height,
          left: mascot.x * width,
          position: "absolute",
          top: mascot.y * height,
          width: mascot.width * width,
        }}
      >
        <Image
          contentFit="contain"
          source={playLoop ? scene.animated : scene.still}
          style={StyleSheet.absoluteFill}
          testID={`onboarding-scene-${scene.id}${playLoop ? "-loop" : ""}`}
          transition={0}
        />
      </View>

      {logos.length > 0 ? (
        <View
          accessibilityLabel={logos.map((logo) => logo.label).join(", ")}
          accessible
          style={StyleSheet.absoluteFill}
          testID={`onboarding-${card.id}-logos`}
        >
          {logos.map((logo, index) => {
            const slot = WELCOME_LOGO_RING[index];
            return (
              <View
                key={logo.id}
                style={[
                  styles.tile,
                  {
                    backgroundColor: LIGHT_SURFACES.page,
                    height: tile,
                    left: slot.x * width - tile / 2,
                    top: slot.y * height - tile / 2,
                    width: tile,
                  },
                ]}
                testID={`onboarding-logo-${logo.id}`}
              >
                <Image
                  contentFit="contain"
                  source={logo.source}
                  style={styles.tileLogo}
                  transition={0}
                />
              </View>
            );
          })}
        </View>
      ) : null}

      {card.chip ? (
        <View
          style={[styles.chip, { backgroundColor: LIGHT_SURFACES.page }]}
          testID={`onboarding-${card.id}-chip`}
        >
          <View
            aria-hidden
            importantForAccessibility="no-hide-descendants"
            style={[styles.chipCheck, { backgroundColor: lightColors.accent }]}
          >
            <Check color={LIGHT_SURFACES.page} size={CHIP_CHECK - 6} />
          </View>
          <Text
            numberOfLines={1}
            style={[styles.chipLabel, { color: LIGHT_SURFACES.inkStrong }]}
          >
            {tc(card.chip)}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  tile: {
    alignItems: "center",
    borderRadius: v2Shape.card,
    boxShadow: shadows.cardCss,
    justifyContent: "center",
    padding: 8,
    position: "absolute",
  },
  tileLogo: {
    height: "100%",
    width: "100%",
  },
  chip: {
    alignItems: "center",
    borderRadius: v2Shape.pill,
    boxShadow: shadows.cardCss,
    flexDirection: "row",
    gap: 6,
    maxWidth: "58%",
    paddingHorizontal: 12,
    paddingVertical: 8,
    position: "absolute",
    right: 4,
    top: 6,
  },
  chipCheck: {
    alignItems: "center",
    borderRadius: CHIP_CHECK / 2,
    height: CHIP_CHECK,
    justifyContent: "center",
    width: CHIP_CHECK,
  },
  chipLabel: {
    ...v2Type.caption,
    flexShrink: 1,
    fontWeight: "700",
  },
});
