import { Image, Pressable, StyleSheet, View } from "react-native";
import { StatusBar } from "expo-status-bar";
import { useScreenFocused } from "@mobile/navigation/useScreenFocused";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { LinearGradientFill } from "@mobile/components/GradientFill";
import { SpringPressable } from "@mobile/components/SpringPressable";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { Check, Globe, X } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import {
  v2HomeHeaderGradient,
  v2OnHomeGreen,
  v2OnWalletHero,
  v2Shape,
  v2Space,
  v2Surfaces,
} from "@mobile/theme/v2Tokens";

import logoMarkImage from "../../../../assets/nav/logo.png";
import { AUTH_V2_TARGET, AuthDecorative } from "./authV2Parts";
import type { CustomerAuthV2Welcome } from "./authV2ViewModel";

/** The form column cap on tablets and web; the band content shares it. */
const AUTH_WELCOME_COLUMN_MAX_WIDTH = 480;
const LOGO = 40;
const AVATAR = 28;
const CHIP_HEIGHT = 32;
const CHIP_HIT_SLOP = (AUTH_V2_TARGET - CHIP_HEIGHT) / 2;
const CHECK_DOT = 20;
/** Soft rings in the band's top-right corner: depth without an image. */
const RING_LARGE = 220;
const RING_SMALL = 120;

export type AuthWelcomeHeaderV2Props = Pick<CustomerAuthV2Welcome, "inviterName" | "onClose"> & {
  languageLabel: string;
  onLanguagePress(): void;
};

/*
 * The top of the Welcome v2 "Log in or sign up" screen: a full-bleed brand
 * band under the status bar (Starbucks / GoPay / Glovo pattern), with the
 * sheet from AuthWelcomeSheetV2 rising over its bottom edge.
 *
 * 1. Close (back to where sign-in was asked from) and the language chip, so a
 *    member can switch language before they have an account. Both sit on the
 *    band in white with 44pt targets.
 * 2. The GoGoCash mark, the value headline, and three short checks read as
 *    one list. With an invite link the "{name} invited you" chip takes the
 *    checks' place, at the top rather than buried in the form. No reward
 *    copy: none exists (D3).
 *
 * Pure presentation: every handler and label arrives from the screen. No
 * entrance animation, so reduced motion needs no special case. The band is
 * deep brand green in both themes (white clears AA on every stop); dark mode
 * uses the darker v2 header green.
 */
export function AuthWelcomeHeaderV2({
  inviterName,
  onClose,
  languageLabel,
  onLanguagePress,
}: AuthWelcomeHeaderV2Props) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const focused = useScreenFocused();
  const insets = useSafeAreaInsets();
  const tc = useCopy();
  const languageName = `${tc("Language")}: ${languageLabel}`;
  // 10,000 brands is the owner-confirmed figure (2026-09-29); add no others.
  const checks = [tc("Cashback at 10,000 brands"), tc("Free to join"), tc("Withdraw to your bank")];

  return (
    <View
      // A solid base under the gradient: the SVG fill can size short of the
      // band on Android, which left white text over a white strip.
      style={[styles.band, { backgroundColor: v2HomeHeaderGradient(colors).at(-1)?.[1] }]}
      testID="auth-v2-welcome-header"
    >
      {/*
        Light status bar icons over the green band, only while login is the
        focused screen: expo-status-bar keeps a stack, so an unconditional
        entry would stay "light" on Terms / Privacy pushed over login.
      */}
      {focused ? <StatusBar style="light" /> : null}
      <LinearGradientFill direction="diagonal135" stops={v2HomeHeaderGradient(colors)} />
      {/*
        The sheet's rounded top is drawn by the band itself, so the rise reads
        the same on every platform (a negative-margin sibling does not always
        paint over this band on Android). The band pads for it.
      */}
      <View
        pointerEvents="none"
        style={[styles.sheetLip, { backgroundColor: surfaces.page }]}
        testID="auth-v2-sheet-lip"
      />
      <AuthDecorative>
        <View style={[styles.ring, styles.ringLarge]} />
        <View style={[styles.ring, styles.ringSmall]} />
      </AuthDecorative>
      <View style={[styles.column, { paddingTop: insets.top + v2Space.xs }]}>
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
              <X color={v2OnHomeGreen} size={22} />
            </AuthDecorative>
          </Pressable>
          <SpringPressable
            accessibilityLabel={languageName}
            accessibilityRole="button"
            contentStyle={[styles.chip, { backgroundColor: v2OnWalletHero.soft }]}
            hitSlop={CHIP_HIT_SLOP}
            onPress={() => onLanguagePress()}
            pressScale={motion.scale.subtlePress}
            testID="auth-v2-language-chip"
          >
            <AuthDecorative>
              <Globe color={v2OnHomeGreen} size={16} />
            </AuthDecorative>
            <Text style={[styles.chipLabel, { color: v2OnHomeGreen }]}>{languageLabel}</Text>
          </SpringPressable>
        </View>

        <AuthDecorative>
          <Image alt="" source={logoMarkImage} style={styles.logo} testID="auth-v2-band-logo" />
        </AuthDecorative>
        <Text accessibilityRole="header" style={[styles.headline, { color: v2OnHomeGreen }]}>
          {tc("Get paid back every time you shop")}
        </Text>

        {inviterName ? (
          <View
            accessibilityLiveRegion="polite"
            style={[styles.invite, { backgroundColor: v2OnWalletHero.soft }]}
            testID="auth-v2-invite-banner"
          >
            <AuthDecorative>
              <View style={[styles.avatar, { backgroundColor: v2OnHomeGreen }]}>
                <Text style={[styles.avatarInitial, { color: colors.primary }]}>
                  {inviterName.slice(0, 1).toUpperCase()}
                </Text>
              </View>
            </AuthDecorative>
            <Text style={[styles.inviteText, { color: v2OnHomeGreen }]}>
              {tc("{name} invited you", { name: inviterName })}
            </Text>
          </View>
        ) : (
          <View accessibilityRole="list" style={styles.checks} testID="auth-v2-band-checks">
            {checks.map((check) => (
              <View key={check} role="listitem" style={styles.checkRow}>
                <AuthDecorative>
                  <View style={[styles.checkDot, { backgroundColor: v2OnWalletHero.soft }]}>
                    <Check color={v2OnHomeGreen} size={12} weight="bold" />
                  </View>
                </AuthDecorative>
                <Text style={[styles.checkText, { color: v2OnHomeGreen }]}>{check}</Text>
              </View>
            ))}
          </View>
        )}
      </View>
    </View>
  );
}

export type AuthWelcomeSheetTitleV2Props = Pick<CustomerAuthV2Welcome, "header">;

/*
 * The intent header at the top of the sheet: "Log in or sign up", or the shop
 * intent. One question for both new and returning members: the server
 * decides which after the code, and nothing here hints at it.
 */
export function AuthWelcomeSheetTitleV2({ header }: AuthWelcomeSheetTitleV2Props) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const tc = useCopy();
  const title =
    header.kind === "shop"
      ? header.brandName
        ? tc("Sign in to get cashback at {brand}", { brand: header.brandName })
        : tc("Sign in to get your cashback")
      : tc("Log in or sign up");

  return (
    <View testID="auth-v2-sheet-title">
      <Text accessibilityRole="header" style={[styles.sheetTitle, { color: surfaces.inkStrong }]}>
        {title}
      </Text>
      <Text style={[styles.subtitle, { color: colors.muted }]}>
        {tc("One account for cashback at every brand.")}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  sheetLip: {
    borderTopLeftRadius: v2Shape.sheet,
    borderTopRightRadius: v2Shape.sheet,
    bottom: 0,
    height: v2Shape.sheet,
    left: 0,
    position: "absolute",
    right: 0,
    zIndex: 1,
  },
  band: {
    overflow: "hidden",
    // The sheet overlaps the band's last `v2Shape.sheet` dp.
    paddingBottom: v2Space.module + v2Shape.sheet,
    width: "100%",
  },
  ring: {
    borderColor: v2OnWalletHero.ring,
    borderWidth: 24,
    pointerEvents: "none",
    position: "absolute",
  },
  ringLarge: {
    borderRadius: RING_LARGE / 2,
    height: RING_LARGE,
    right: -RING_LARGE / 3,
    top: -RING_LARGE / 4,
    width: RING_LARGE,
  },
  ringSmall: {
    borderRadius: RING_SMALL / 2,
    bottom: v2Space.xl,
    height: RING_SMALL,
    right: -RING_SMALL / 2,
    width: RING_SMALL,
  },
  column: {
    alignSelf: "center",
    maxWidth: AUTH_WELCOME_COLUMN_MAX_WIDTH,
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
  logo: {
    borderRadius: v2Shape.logo,
    height: LOGO,
    marginTop: v2Space.sm,
    width: LOGO,
  },
  headline: {
    fontSize: 22,
    lineHeight: 28,
    fontWeight: "800",
    marginTop: v2Space.sm,
  },
  checks: {
    gap: v2Space.xs,
    marginTop: v2Space.md,
  },
  checkRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: v2Space.xs,
  },
  checkDot: {
    alignItems: "center",
    borderRadius: CHECK_DOT / 2,
    height: CHECK_DOT,
    justifyContent: "center",
    width: CHECK_DOT,
  },
  checkText: {
    // flex: 1, not flexShrink: Android measures bold text a little narrow
    // when the row sizes to its content, and wrapped the last word onto a
    // clipped second line ("Withdraw to your").
    flex: 1,
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "600",
  },
  invite: {
    alignItems: "center",
    alignSelf: "flex-start",
    borderRadius: v2Shape.pill,
    flexDirection: "row",
    gap: v2Space.xs,
    marginTop: v2Space.md,
    paddingLeft: v2Space.xxs,
    paddingRight: v2Space.sm,
    paddingVertical: v2Space.xxs,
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
  sheetTitle: {
    fontSize: 22,
    lineHeight: 28,
    fontWeight: "800",
  },
  subtitle: {
    fontSize: 15,
    lineHeight: 22,
    marginTop: v2Space.xs,
  },
});
