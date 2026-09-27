import { StyleSheet, useWindowDimensions, View } from "react-native";
import Animated from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { LinearGradientFill, type GradientFillStop } from "@mobile/components/GradientFill";
import { IllustrationCard } from "@mobile/components/v2/IllustrationCard";
import { ServiceArt } from "@mobile/components/v2/serviceArt/ServiceArt";
import { SparkleField, type SparkleSpec } from "@mobile/components/v2/SparkleField";
import { useSessionEntrance } from "@mobile/components/v2/useSessionEntrance";
import { webAuthPage } from "@mobile/design/webDesignParity";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { lightColors } from "@mobile/theme/colorPalettes";
import { SERVICE_ART_ACCENTS } from "@mobile/theme/serviceColors";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2HeroGradient, v2Space, v2Surfaces } from "@mobile/theme/v2Tokens";

/** Hero band height below the status bar (dp). */
const BAND_HEIGHT = 250;
/** The form column cap on tablets; the hero content shares it. */
const COLUMN_MAX_WIDTH = 480;
const CARD_MAX_WIDTH = 360;
const CARD_HEIGHT = 148;
const CARD_RADIUS = 32;
/** How far the main illustration rises past the card's top edge (dp). */
const BREAKOUT = 20;
const SHOP_ART = 104;
const SHOP_HALO = 124;
const SPEND_ART = 64;
const GOLINK_ART = 48;

/*
 * Brand-green plate (Gojek welcome card, SEEN gojek-onboarding-02). Both
 * stops come from the light palette on purpose: like Gojek's art, the card
 * looks the same in dark mode.
 */
const CARD_FILL: ReadonlyArray<GradientFillStop> = [
  ["0", lightColors.accentSoft],
  ["1", lightColors.accent],
];

/** Static four-point stars over the plate; the auth screen runs no loops. */
const HERO_SPARKLES: readonly SparkleSpec[] = [
  { x: 0.06, y: 0.7, size: 12, tone: "shine" },
  { x: 0.2, y: 0.9, size: 8, tone: "goldLight" },
  { x: 0.62, y: 0.16, size: 14, tone: "goldLight" },
  { x: 0.74, y: 0.86, size: 10, tone: "shine" },
  { x: 0.93, y: 0.2, size: 16, tone: "shine" },
  { x: 0.56, y: 0.72, size: 8, tone: "shine" },
];

/*
 * The top of the v2 phone step: an illustrated card on a soft brand band, a
 * left-aligned welcome headline, and the subtitle members (and e2e) expect,
 * "Get started earning cashback".
 *
 * The card's one-time "pop" is the only entrance on the auth screen, and it
 * plays once per session. The form below paints immediately. All art is
 * decorative and hidden from assistive tech; the headline is the screen's
 * header.
 */
export function AuthHeroV2({ mode }: { mode: "login" | "register" }) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const tc = useCopy();
  const entrance = useSessionEntrance("auth-v2-hero", 0, "pop");

  const bandHeight = insets.top + BAND_HEIGHT;
  const columnWidth = Math.min(width, COLUMN_MAX_WIDTH);
  const cardWidth = Math.max(0, Math.min(columnWidth - 2 * v2Space.gutter, CARD_MAX_WIDTH));
  const shopLeft = cardWidth / 2 - SHOP_ART + v2Space.xs;

  return (
    <View style={styles.band} testID="auth-v2-hero">
      <LinearGradientFill
        direction="toBottom"
        size={{ height: bandHeight, width }}
        stops={v2HeroGradient(colors)}
      />
      <View style={[styles.column, { paddingTop: insets.top + v2Space.md }]}>
        <Animated.View style={[styles.cardSlot, entrance.style]}>
          <IllustrationCard
            direction="diagonal135"
            fill={CARD_FILL}
            height={CARD_HEIGHT}
            radius={CARD_RADIUS}
            width={cardWidth}
          >
            <View
              style={[
                styles.halo,
                {
                  left: shopLeft + (SHOP_ART - SHOP_HALO) / 2,
                  top: -BREAKOUT + (SHOP_ART - SHOP_HALO) / 2,
                },
              ]}
            />
            <View style={[styles.golink, styles.art]}>
              <ServiceArt id="golink" size={GOLINK_ART} />
            </View>
            <View style={[styles.spend, styles.art]}>
              <ServiceArt id="spend" size={SPEND_ART} />
            </View>
            <View style={[styles.art, { left: shopLeft, top: -BREAKOUT }]}>
              <ServiceArt id="shop" size={SHOP_ART} />
            </View>
            <SparkleField
              animated={false}
              height={CARD_HEIGHT}
              sparkles={HERO_SPARKLES}
              width={cardWidth}
            />
          </IllustrationCard>
        </Animated.View>
        <Text accessibilityRole="header" style={[styles.headline, { color: surfaces.inkStrong }]}>
          {tc(mode === "login" ? "Welcome to GoGoCash!" : "Join GoGoCash")}
        </Text>
        <Text style={[styles.subtitle, { color: colors.muted }]}>
          {tc(webAuthPage.subtitle)}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  band: {
    width: "100%",
  },
  column: {
    alignSelf: "center",
    maxWidth: COLUMN_MAX_WIDTH,
    paddingHorizontal: v2Space.gutter,
    width: "100%",
  },
  cardSlot: {
    alignSelf: "center",
    // Room for the illustration that breaks the card's top edge.
    marginTop: BREAKOUT,
  },
  art: {
    pointerEvents: "none",
    position: "absolute",
  },
  halo: {
    backgroundColor: SERVICE_ART_ACCENTS.shine,
    borderRadius: SHOP_HALO / 2,
    height: SHOP_HALO,
    opacity: 0.16,
    pointerEvents: "none",
    position: "absolute",
    width: SHOP_HALO,
  },
  golink: {
    left: v2Space.lg,
    top: v2Space.md,
    transform: [{ rotate: "-8deg" }],
  },
  spend: {
    right: 28,
    top: 58,
    transform: [{ rotate: "10deg" }],
  },
  headline: {
    fontSize: 28,
    lineHeight: 34,
    fontWeight: "800",
    marginTop: v2Space.module,
  },
  subtitle: {
    fontSize: 15,
    lineHeight: 22,
    marginTop: v2Space.xs,
  },
});
