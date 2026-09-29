import type { ReactNode } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { type GradientFillStop } from "@mobile/components/GradientFill";
import { KeyboardAwareScreen } from "@mobile/components/KeyboardAwareScreen";
import { IllustrationCard } from "@mobile/components/v2/IllustrationCard";
import { ServiceArt } from "@mobile/components/v2/serviceArt/ServiceArt";
import { SparkleField, type SparkleSpec } from "@mobile/components/v2/SparkleField";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { lightColors } from "@mobile/theme/colorPalettes";
import { SERVICE_ART_ACCENTS } from "@mobile/theme/serviceColors";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Space, v2Surfaces } from "@mobile/theme/v2Tokens";

import { AuthPrimaryButtonV2 } from "./AuthPrimaryButtonV2";
import { AuthTextButtonV2 } from "./authV2Parts";

/** The column cap on tablets (phones use the full width). */
const COLUMN_MAX_WIDTH = 480;
const CARD_MAX_WIDTH = 360;
const CARD_HEIGHT = 160;
const CARD_RADIUS = 32;
const SHOP_ART = 112;
const HALO = 136;

/*
 * Same brand-green plate as the sign-in art. Both stops come from the light
 * palette on purpose: like the rest of the v2 illustration cards, it looks
 * the same in dark mode.
 */
const CARD_FILL: ReadonlyArray<GradientFillStop> = [
  ["0", lightColors.accentSoft],
  ["1", lightColors.accent],
];

/** Static stars: this screen runs no loops and no entrance (Reduce Motion safe). */
const SPARKLES: readonly SparkleSpec[] = [
  { x: 0.08, y: 0.72, size: 12, tone: "shine" },
  { x: 0.22, y: 0.2, size: 10, tone: "goldLight" },
  { x: 0.78, y: 0.18, size: 14, tone: "goldLight" },
  { x: 0.9, y: 0.7, size: 12, tone: "shine" },
];

export type YoureInV2ViewProps = {
  /** First word of the member's own name, already screened for phone and email. */
  firstName: string | undefined;
  onStartShopping(): void;
  onSetUpPayout(): void;
  /**
   * "Did a friend invite you?" for a new member who did not arrive by an
   * invite link. The route decides and builds it; this view only places it.
   */
  inviterSlot?: ReactNode;
};

/*
 * "You're in" (Welcome & Get started, D6): shown once, after sign-up, to a
 * new member who had no intent to resume. It says only true things: they
 * have an account and can earn cashback. No reward, amount or count (D3, D4).
 *
 * Start shopping is the primary action. Payout setup is offered, clearly
 * optional: it is asked for at first withdrawal, so it never stands between
 * a new member and their first shop.
 *
 * Pure presentation: the route owns navigation and the session read. The art
 * is decorative; the greeting is the screen's header. Nothing animates, so
 * Reduce Motion needs no special case, and the page scrolls at large text.
 */
export function YoureInV2View({
  firstName,
  onStartShopping,
  onSetUpPayout,
  inviterSlot,
}: YoureInV2ViewProps) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const tc = useCopy();

  const columnWidth = Math.min(width, COLUMN_MAX_WIDTH);
  const cardWidth = Math.max(0, Math.min(columnWidth - 2 * v2Space.gutter, CARD_MAX_WIDTH));
  const title = firstName
    ? tc("Welcome to GoGoCash, {name}", { name: firstName })
    : tc("Welcome to GoGoCash");

  return (
    <View style={[styles.root, { backgroundColor: surfaces.page }]} testID="youre-in-screen">
      {/* Keyboard-aware: the inviter card below has a text field. */}
      <KeyboardAwareScreen
        contentContainerStyle={[
          styles.content,
          { paddingBottom: insets.bottom + v2Space.xl, paddingTop: insets.top + v2Space.xl },
        ]}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.column}>
          <View style={styles.cardSlot}>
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
                  { left: (cardWidth - HALO) / 2, top: (CARD_HEIGHT - HALO) / 2 },
                ]}
              />
              <View
                style={[
                  styles.art,
                  { left: (cardWidth - SHOP_ART) / 2, top: (CARD_HEIGHT - SHOP_ART) / 2 },
                ]}
              >
                <ServiceArt id="shop" size={SHOP_ART} />
              </View>
              <SparkleField
                animated={false}
                height={CARD_HEIGHT}
                sparkles={SPARKLES}
                width={cardWidth}
              />
            </IllustrationCard>
          </View>

          <Text accessibilityRole="header" style={[styles.title, { color: surfaces.inkStrong }]}>
            {title}
          </Text>
          <Text style={[styles.body, { color: colors.muted }]}>
            {tc("You're ready to earn cashback.")}
          </Text>

          {inviterSlot ? <View style={styles.inviterSlot}>{inviterSlot}</View> : null}

          <View style={styles.actions}>
            <AuthPrimaryButtonV2
              disabled={false}
              label={tc("Start shopping")}
              onPress={onStartShopping}
              testID="youre-in-start-shopping"
            />
            <AuthTextButtonV2
              disabled={false}
              label={tc("Set up how you get paid")}
              onPress={onSetUpPayout}
              testID="youre-in-payout"
            />
            <Text style={[styles.hint, { color: colors.muted }]}>
              {tc("You can add a payout method now or when you first withdraw.")}
            </Text>
          </View>
        </View>
      </KeyboardAwareScreen>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  content: {
    flexGrow: 1,
    justifyContent: "center",
  },
  column: {
    alignSelf: "center",
    maxWidth: COLUMN_MAX_WIDTH,
    paddingHorizontal: v2Space.gutter,
    width: "100%",
  },
  cardSlot: {
    alignSelf: "center",
  },
  halo: {
    backgroundColor: SERVICE_ART_ACCENTS.shine,
    borderRadius: HALO / 2,
    height: HALO,
    opacity: 0.16,
    pointerEvents: "none",
    position: "absolute",
    width: HALO,
  },
  art: {
    pointerEvents: "none",
    position: "absolute",
  },
  title: {
    fontSize: 28,
    lineHeight: 34,
    fontWeight: "800",
    marginTop: v2Space.xl,
    textAlign: "center",
  },
  body: {
    fontSize: 17,
    lineHeight: 24,
    marginTop: v2Space.xs,
    textAlign: "center",
  },
  inviterSlot: {
    marginTop: v2Space.module,
  },
  actions: {
    gap: v2Space.xs,
    marginTop: v2Space.xl,
  },
  hint: {
    fontSize: 13,
    lineHeight: 18,
    textAlign: "center",
  },
});
