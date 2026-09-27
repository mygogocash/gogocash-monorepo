import { Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SpringPressable } from "@mobile/components/SpringPressable";
import { type GradientFillStop } from "@mobile/components/GradientFill";
import { IllustrationCard } from "@mobile/components/v2/IllustrationCard";
import { ServiceArt } from "@mobile/components/v2/serviceArt/ServiceArt";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { lightColors } from "@mobile/theme/colorPalettes";
import { Globe, X } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape, v2Space, v2Surfaces } from "@mobile/theme/v2Tokens";

import { AUTH_V2_TARGET, AuthDecorative } from "./authV2Parts";
import type { CustomerAuthV2Welcome } from "./authV2ViewModel";

/** The form column cap on tablets; the header shares it. */
const COLUMN_MAX_WIDTH = 480;
/** Brief 4.3: the large hero becomes a compact 72pt art strip. */
const STRIP_HEIGHT = 72;
const STRIP_ART = 48;
const STRIP_ART_SMALL = 36;
const AVATAR = 28;
const CHIP_HEIGHT = 32;
const CHIP_HIT_SLOP = (AUTH_V2_TARGET - CHIP_HEIGHT) / 2;

/*
 * Same brand-green plate as the classic hero card. Both stops come from the
 * light palette on purpose: the art looks the same in dark mode, like the
 * rest of the v2 illustration cards.
 */
const STRIP_FILL: ReadonlyArray<GradientFillStop> = [
  ["0", lightColors.accentSoft],
  ["1", lightColors.accent],
];

export type AuthWelcomeHeaderV2Props = Pick<
  CustomerAuthV2Welcome,
  "header" | "inviterName" | "onClose"
> & {
  languageLabel: string;
  onLanguagePress(): void;
};

/*
 * The top of the Welcome v2 "Log in or sign up" screen (brief 4.3, items 1-2):
 *
 * 1. Close (back to where sign-in was asked from) and the language chip, so a
 *    member can switch language before they have an account.
 * 2. "{name} invited you" when an invite was found, at the top rather than
 *    buried in the form. No reward copy: none exists (D3).
 * 3. A compact art strip, then the intent header: "Log in or sign up", or
 *    the shop intent. One question for both new and returning members: the
 *    server decides which after the code, and nothing here hints at it.
 *
 * Pure presentation: every handler and label arrives from the screen. The art
 * is decorative and hidden from assistive tech; the headline is the header.
 */
export function AuthWelcomeHeaderV2({
  header,
  inviterName,
  onClose,
  languageLabel,
  onLanguagePress,
}: AuthWelcomeHeaderV2Props) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const tc = useCopy();

  const columnWidth = Math.min(width, COLUMN_MAX_WIDTH);
  const stripWidth = Math.max(0, columnWidth - 2 * v2Space.gutter);
  const headline =
    header.kind === "shop"
      ? header.brandName
        ? tc("Sign in to get cashback at {brand}", { brand: header.brandName })
        : tc("Sign in to get your cashback")
      : tc("Log in or sign up");
  const languageName = `${tc("Language")}: ${languageLabel}`;

  return (
    <View
      style={[styles.column, { paddingTop: insets.top + v2Space.xs }]}
      testID="auth-v2-welcome-header"
    >
      <View style={styles.topBar}>
        <Pressable
          accessibilityLabel={tc("Close sign in")}
          accessibilityRole="button"
          hitSlop={v2Space.xxs}
          onPress={() => onClose()}
          style={styles.close}
          testID="auth-v2-close"
        >
          <AuthDecorative>
            <X color={surfaces.inkStrong} size={22} />
          </AuthDecorative>
        </Pressable>
        <SpringPressable
          accessibilityLabel={languageName}
          accessibilityRole="button"
          contentStyle={[styles.chip, { backgroundColor: surfaces.skeletonBase }]}
          hitSlop={CHIP_HIT_SLOP}
          onPress={() => onLanguagePress()}
          pressScale={motion.scale.subtlePress}
          testID="auth-v2-language-chip"
        >
          <AuthDecorative>
            <Globe color={colors.muted} size={16} />
          </AuthDecorative>
          <Text style={[styles.chipLabel, { color: colors.ink }]}>{languageLabel}</Text>
        </SpringPressable>
      </View>

      {inviterName ? (
        <View
          accessibilityLiveRegion="polite"
          style={[styles.invite, { backgroundColor: colors.primarySoft }]}
          testID="auth-v2-invite-banner"
        >
          <AuthDecorative>
            <View style={[styles.avatar, { backgroundColor: colors.primary }]}>
              <Text style={[styles.avatarInitial, { color: colors.onPrimary }]}>
                {inviterName.slice(0, 1).toUpperCase()}
              </Text>
            </View>
          </AuthDecorative>
          <Text style={[styles.inviteText, { color: colors.ink }]}>
            {tc("{name} invited you", { name: inviterName })}
          </Text>
        </View>
      ) : null}

      <View style={styles.stripSlot}>
        <IllustrationCard
          direction="diagonal135"
          fill={STRIP_FILL}
          height={STRIP_HEIGHT}
          radius={v2Shape.card}
          width={stripWidth}
        >
          <View style={[styles.art, styles.artGolink]}>
            <ServiceArt id="golink" size={STRIP_ART_SMALL} />
          </View>
          <View style={[styles.art, styles.artShop]}>
            <ServiceArt id="shop" size={STRIP_ART} />
          </View>
          <View style={[styles.art, styles.artSpend]}>
            <ServiceArt id="spend" size={STRIP_ART_SMALL} />
          </View>
        </IllustrationCard>
      </View>

      <Text accessibilityRole="header" style={[styles.headline, { color: surfaces.inkStrong }]}>
        {headline}
      </Text>
      <Text style={[styles.subtitle, { color: colors.muted }]}>
        {tc("One account for cashback at every brand.")}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  column: {
    alignSelf: "center",
    maxWidth: COLUMN_MAX_WIDTH,
    paddingHorizontal: v2Space.gutter,
    width: "100%",
  },
  topBar: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    minHeight: AUTH_V2_TARGET,
  },
  close: {
    alignItems: "center",
    height: AUTH_V2_TARGET,
    justifyContent: "center",
    marginLeft: -v2Space.sm,
    width: AUTH_V2_TARGET,
  },
  chip: {
    alignItems: "center",
    borderRadius: v2Shape.pill,
    flexDirection: "row",
    gap: 6,
    height: CHIP_HEIGHT,
    paddingHorizontal: v2Space.sm,
  },
  chipLabel: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "700",
  },
  invite: {
    alignItems: "center",
    borderRadius: v2Shape.card,
    flexDirection: "row",
    gap: v2Space.xs,
    marginTop: v2Space.xs,
    paddingHorizontal: v2Space.sm,
    paddingVertical: v2Space.xs,
  },
  avatar: {
    alignItems: "center",
    borderRadius: AVATAR / 2,
    height: AVATAR,
    justifyContent: "center",
    width: AVATAR,
  },
  avatarInitial: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "700",
  },
  inviteText: {
    flexShrink: 1,
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "600",
  },
  stripSlot: {
    marginTop: v2Space.md,
  },
  art: {
    pointerEvents: "none",
    position: "absolute",
  },
  artGolink: {
    left: v2Space.lg,
    top: (STRIP_HEIGHT - STRIP_ART_SMALL) / 2,
    transform: [{ rotate: "-8deg" }],
  },
  artShop: {
    alignSelf: "center",
    left: "50%",
    marginLeft: -STRIP_ART / 2,
    top: (STRIP_HEIGHT - STRIP_ART) / 2,
  },
  artSpend: {
    right: v2Space.lg,
    top: (STRIP_HEIGHT - STRIP_ART_SMALL) / 2,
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
