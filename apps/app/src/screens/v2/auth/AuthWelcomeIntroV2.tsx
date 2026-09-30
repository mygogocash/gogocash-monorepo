import type { ReactNode } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { type GradientFillStop } from "@mobile/components/GradientFill";
import { SpringPressable } from "@mobile/components/SpringPressable";
import { IllustrationCard } from "@mobile/components/v2/IllustrationCard";
import { ServiceArt } from "@mobile/components/v2/serviceArt/ServiceArt";
import {
  SparkleField,
  type SparkleSpec,
} from "@mobile/components/v2/SparkleField";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { lightColors } from "@mobile/theme/colorPalettes";
import { Check } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape, v2Space, v2Surfaces, v2Type } from "@mobile/theme/v2Tokens";

import { AuthLegalNoticeV2 } from "./AuthLegalNoticeV2";
import { AuthPrimaryButtonV2 } from "./AuthPrimaryButtonV2";
import { AUTH_V2_COLUMN_MAX_WIDTH, AuthDecorative } from "./authV2Parts";
import { AuthInviteChipV2 } from "./AuthWelcomeHeaderV2";

const CARD_MAX_WIDTH = 400;
const CARD_HEIGHT = 240;
const CARD_RADIUS = 32;
const SHOP_ART = 144;
const SIDE_ART = 68;
const BUTTON_HEIGHT = 52;

/* Same brand-green plate as the rest of v2 sign-in; the same in dark mode. */
const CARD_FILL: ReadonlyArray<GradientFillStop> = [
  ["0", lightColors.accentSoft],
  ["1", lightColors.accent],
];

/* Static stars: nothing on this screen animates (Reduce Motion safe). */
const SPARKLES: readonly SparkleSpec[] = [
  { x: 0.08, y: 0.74, size: 12, tone: "shine" },
  { x: 0.24, y: 0.18, size: 10, tone: "goldLight" },
  { x: 0.76, y: 0.16, size: 14, tone: "goldLight" },
  { x: 0.9, y: 0.72, size: 12, tone: "shine" },
];

export type AuthWelcomeIntroV2Props = {
  inviterName: string | null;
  /** "Log in" and "I'm new, sign me up" both open the one phone screen. */
  onContinue(): void;
  /** The top bar (close + language), built by the view. */
  topBar: ReactNode;
};

/*
 * The first screen of the Gojek sign-in flow (owner call 2026-09-30, option C;
 * Gojek "Welcome to Gojek!"): an illustration, the value line with three short
 * checks (owner-confirmed copy, 2026-09-29), then "Log in" and "I'm new, sign
 * me up" with the passive legal notice under them.
 *
 * Both buttons open the same phone screen: the server decides after the code
 * whether this is a new or returning member, so the choice here only sets the
 * member's expectation, never the flow. With an invite link the
 * "{name} invited you" chip takes the checks' place.
 */
export function AuthWelcomeIntroV2({
  inviterName,
  onContinue,
  topBar,
}: AuthWelcomeIntroV2Props) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const tc = useCopy();
  const columnWidth = Math.min(width, AUTH_V2_COLUMN_MAX_WIDTH);
  const cardWidth = Math.max(
    0,
    Math.min(columnWidth - 2 * v2Space.gutter, CARD_MAX_WIDTH),
  );
  // 10,000 brands is the owner-confirmed figure (2026-09-29); add no others.
  const checks = [
    tc("Cashback at 10,000 brands"),
    tc("Free to join"),
    tc("Withdraw to your bank"),
  ];
  const signUpLabel = tc("I'm new, sign me up");

  return (
    <View
      style={[styles.root, { paddingBottom: insets.bottom + v2Space.md }]}
      testID="auth-v2-welcome-intro"
    >
      {topBar}
      {/* The story sits centred in the space between the bar and the actions. */}
      <View style={[styles.column, styles.story]}>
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
                styles.art,
                { left: v2Space.lg, top: CARD_HEIGHT / 2 - SIDE_ART / 2 },
              ]}
            >
              <ServiceArt id="golink" size={SIDE_ART} />
            </View>
            <View
              style={[
                styles.art,
                {
                  left: (cardWidth - SHOP_ART) / 2,
                  top: (CARD_HEIGHT - SHOP_ART) / 2,
                },
              ]}
            >
              <ServiceArt id="shop" size={SHOP_ART} />
            </View>
            <View
              style={[
                styles.art,
                { right: v2Space.lg, top: CARD_HEIGHT / 2 - SIDE_ART / 2 },
              ]}
            >
              <ServiceArt id="spend" size={SIDE_ART} />
            </View>
            <SparkleField
              animated={false}
              height={CARD_HEIGHT}
              sparkles={SPARKLES}
              width={cardWidth}
            />
          </IllustrationCard>
        </View>

        <Text
          accessibilityRole="header"
          style={[styles.headline, { color: surfaces.inkStrong }]}
        >
          {tc("Get paid back every time you shop")}
        </Text>
        {inviterName ? (
          <View style={styles.inviteSlot}>
            <AuthInviteChipV2 inviterName={inviterName} />
          </View>
        ) : (
          <View
            accessibilityRole="list"
            style={styles.checks}
            testID="auth-v2-intro-checks"
          >
            {checks.map((check) => (
              <View
                key={check}
                role="listitem"
                style={[
                  styles.checkRow,
                  { backgroundColor: colors.primarySoft },
                ]}
              >
                <AuthDecorative>
                  <Check color={colors.accentSoft} size={14} weight="bold" />
                </AuthDecorative>
                <Text style={[styles.checkText, { color: colors.ink }]}>
                  {check}
                </Text>
              </View>
            ))}
          </View>
        )}
      </View>

      <View style={[styles.column, styles.actions]}>
        <AuthPrimaryButtonV2
          disabled={false}
          label={tc("Log in")}
          onPress={onContinue}
          testID="auth-v2-intro-login"
        />
        <SpringPressable
          accessibilityLabel={signUpLabel}
          accessibilityRole="button"
          contentStyle={[styles.outline, { borderColor: colors.accentSoft }]}
          onPress={() => onContinue()}
          pressScale={motion.scale.subtlePress}
          testID="auth-v2-intro-signup"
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
    flexGrow: 1,
  },
  column: {
    alignSelf: "center",
    maxWidth: AUTH_V2_COLUMN_MAX_WIDTH,
    paddingHorizontal: v2Space.gutter,
    width: "100%",
  },
  story: {
    flexGrow: 1,
    justifyContent: "center",
    paddingVertical: v2Space.lg,
  },
  cardSlot: {
    alignSelf: "center",
  },
  inviteSlot: {
    alignItems: "center",
  },
  art: {
    pointerEvents: "none",
    position: "absolute",
  },
  headline: {
    ...v2Type.display,
    marginTop: v2Space.xl,
    textAlign: "center",
  },
  /* Three short checks as centred chips (Gojek welcome: one line of value). */
  checks: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: v2Space.xs,
    justifyContent: "center",
    marginTop: v2Space.md,
  },
  checkRow: {
    alignItems: "center",
    borderRadius: v2Shape.pill,
    flexDirection: "row",
    gap: v2Space.xxs,
    paddingHorizontal: v2Space.sm,
    paddingVertical: 6,
  },
  checkText: {
    ...v2Type.caption,
    fontWeight: "600",
  },
  actions: {
    gap: v2Space.sm,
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
