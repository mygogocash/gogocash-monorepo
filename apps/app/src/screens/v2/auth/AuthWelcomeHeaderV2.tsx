import { Image, Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SpringPressable } from "@mobile/components/SpringPressable";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { ChevronLeft, Globe, X } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape, v2Space, v2Surfaces, v2Type } from "@mobile/theme/v2Tokens";

import logoMarkImage from "../../../../assets/nav/logo.png";
import {
  AUTH_V2_COLUMN_MAX_WIDTH,
  AUTH_V2_TARGET,
  AuthDecorative,
} from "./authV2Parts";
import type { CustomerAuthV2Welcome } from "./authV2ViewModel";

const AVATAR = 28;
const LOGO = 36;
const CHIP_HEIGHT = 32;
const CHIP_HIT_SLOP = (AUTH_V2_TARGET - CHIP_HEIGHT) / 2;

export type AuthWelcomeTopBarV2Props = {
  /** `back` returns to the welcome intro; `close` leaves sign-in. */
  kind: "back" | "close";
  onPress(): void;
  languageLabel: string;
  onLanguagePress(): void;
  /** The intro shows the GoGoCash mark between Close and the language chip. */
  logo?: boolean;
};

/*
 * The plain top bar of the Gojek sign-in flow (owner call 2026-09-30): the way
 * out on the left and the language chip on the right, on the page colour, so
 * a member can switch language before they have an account. 44pt targets.
 */
export function AuthWelcomeTopBarV2({
  kind,
  onPress,
  languageLabel,
  onLanguagePress,
  logo = false,
}: AuthWelcomeTopBarV2Props) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const insets = useSafeAreaInsets();
  const tc = useCopy();
  const Icon = kind === "back" ? ChevronLeft : X;

  return (
    <View style={[styles.column, { paddingTop: insets.top + v2Space.xs }]}>
      <View style={styles.topBar}>
        <Pressable
          accessibilityLabel={
            kind === "back" ? tc("Back") : tc("Close sign in")
          }
          accessibilityRole="button"
          hitSlop={v2Space.xxs}
          onPress={() => onPress()}
          style={styles.close}
          testID={kind === "back" ? "auth-v2-back" : "auth-v2-close"}
        >
          <AuthDecorative>
            <Icon color={surfaces.inkStrong} size={24} />
          </AuthDecorative>
        </Pressable>
        {logo ? (
          // Centred on the bar, whatever the widths of Close and the chip.
          <View style={styles.logoSlot}>
            <AuthDecorative>
              <Image
                alt=""
                source={logoMarkImage}
                style={styles.logo}
                testID="auth-v2-intro-logo"
              />
            </AuthDecorative>
          </View>
        ) : null}
        <SpringPressable
          accessibilityLabel={`${tc("Language")}: ${languageLabel}`}
          accessibilityRole="button"
          contentStyle={[
            styles.chip,
            {
              backgroundColor: colors.card,
              borderColor: surfaces.borderSubtle,
            },
          ]}
          hitSlop={CHIP_HIT_SLOP}
          onPress={() => onLanguagePress()}
          pressScale={motion.scale.subtlePress}
          testID="auth-v2-language-chip"
        >
          <AuthDecorative>
            <Globe color={colors.muted} size={16} />
          </AuthDecorative>
          <Text style={[styles.chipLabel, { color: colors.ink }]}>
            {languageLabel}
          </Text>
        </SpringPressable>
      </View>
    </View>
  );
}

/** "{name} invited you" for a friend who arrived by an invite link. */
export function AuthInviteChipV2({ inviterName }: { inviterName: string }) {
  const { colors } = useTheme();
  const tc = useCopy();
  return (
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
  );
}

export type AuthWelcomeTitleV2Props = Pick<
  CustomerAuthV2Welcome,
  "header" | "inviterName"
>;

/*
 * The phone screen's title (Gojek: "Welcome to Gojek!" / "Enter or create an
 * account in a few easy steps."). One question for new and returning members:
 * the server decides which after the code. A shop intent keeps its own line.
 */
export function AuthWelcomeTitleV2({
  header,
  inviterName,
}: AuthWelcomeTitleV2Props) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const tc = useCopy();
  const shop = header.kind === "shop";
  const title = shop
    ? header.brandName
      ? tc("Sign in to get cashback at {brand}", { brand: header.brandName })
      : tc("Sign in to get your cashback")
    : tc("Welcome to GoGoCash!");
  const subtitle = shop
    ? tc("One account for cashback at every brand.")
    : tc("Enter or create an account in a few easy steps.");

  return (
    <View style={styles.column} testID="auth-v2-welcome-title">
      <Text
        accessibilityRole="header"
        style={[styles.title, { color: surfaces.inkStrong }]}
      >
        {title}
      </Text>
      <Text style={[styles.subtitle, { color: colors.muted }]}>{subtitle}</Text>
      {inviterName ? <AuthInviteChipV2 inviterName={inviterName} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  column: {
    alignSelf: "center",
    maxWidth: AUTH_V2_COLUMN_MAX_WIDTH,
    paddingHorizontal: v2Space.gutter,
    width: "100%",
  },
  topBar: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    minHeight: AUTH_V2_TARGET,
  },
  logoSlot: {
    alignItems: "center",
    left: 0,
    pointerEvents: "none",
    position: "absolute",
    right: 0,
  },
  logo: {
    borderRadius: v2Shape.strip,
    height: LOGO,
    width: LOGO,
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
    borderWidth: 1,
    flexDirection: "row",
    gap: 6,
    height: CHIP_HEIGHT,
    paddingHorizontal: v2Space.sm,
  },
  chipLabel: {
    ...v2Type.caption,
    fontWeight: "700",
  },
  title: {
    ...v2Type.headline,
    marginTop: v2Space.md,
  },
  subtitle: {
    ...v2Type.body,
    marginTop: v2Space.xs,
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
    ...v2Type.caption,
    fontWeight: "700",
  },
  inviteText: {
    flexShrink: 1,
    ...v2Type.body,
    fontWeight: "600",
  },
});
