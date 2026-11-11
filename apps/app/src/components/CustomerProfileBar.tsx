import { StyleSheet, View } from "react-native";
import { elevationCss } from "@mobile/theme/elevation";
import { Text } from "@mobile/theme/AppText";
import Svg, { Path } from "react-native-svg";

import { LinearGradientFill } from "@mobile/components/GradientFill";

import { resolveProfileDisplayName } from "@mobile/account/profileIdentity";
import { resolveProfileCurrency } from "@mobile/account/resolveProfileWalletAmount";
import { useProfileWalletAmount } from "@mobile/account/useProfileWalletAmount";
import type { MobileSession } from "@mobile/auth/session";
import { isGoGoPassEnabled } from "@mobile/config/featureFlags";
import { GoGoPassAvatar } from "@mobile/components/GoGoPassAvatar";
import { GoGoPassMark } from "@mobile/components/GoGoPassMark";
import { ProfileAvatarImage } from "@mobile/components/ProfileAvatarImage";
import { isGoGoPassSubscriber, readMembershipTier } from "@mobile/lib/membershipTier";
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { typography } from "@mobile/theme/tokens";
import { MaskedAmountText } from "@mobile/wallet/MaskedAmount";

const AVATAR_SIZE = 34;

// Flat 16x9 chevron — parity with the web `ArrowIcon`. Points down; rotates 180°
// (to point up) while the account popover is open, mirroring `rotate-180`.
function ProfileChevron({ open }: { open?: boolean }) {
  const styles = useThemedStyles(createProfileBarStyles);
  const { colors } = useTheme();
  return (
    <View style={open ? styles.chevronOpen : undefined}>
      <Svg fill="none" height={9} viewBox="0 0 16 9" width={16}>
        <Path
          clipRule="evenodd"
          d="M15.0039 0.146381C15.1991 -0.0486164 15.5157 -0.0487854 15.7109 0.146381C15.9059 0.341567 15.9058 0.658176 15.7109 0.853412L8.69234 7.87001C8.59432 7.97444 8.47611 8.05821 8.34468 8.11513C8.21334 8.17195 8.07178 8.20201 7.92867 8.20205C7.78539 8.20205 7.64316 8.17205 7.51168 8.11513C7.38504 8.06026 7.27062 7.98089 7.17476 7.88173L0.146442 0.853412C-0.0488114 0.65815 -0.0488169 0.341641 0.146442 0.146381C0.341712 -0.0487556 0.658252 -0.0488319 0.853474 0.146381L7.89351 7.18642C7.89794 7.19107 7.90326 7.19458 7.90914 7.19716C7.91522 7.19979 7.92205 7.20205 7.92867 7.20205C7.93522 7.202 7.94218 7.19977 7.9482 7.19716C7.95399 7.19456 7.95947 7.19103 7.96383 7.18642L7.97457 7.1747L15.0039 0.146381Z"
          fill={colors.primary}
          fillRule="evenodd"
        />
      </Svg>
    </View>
  );
}

/**
 * Signed-in header pill — parity with the Next.js web `ProfileBar`
 * (src/features/profile/component/ProfileBar.tsx): GoGoPass ring avatar + name
 * (+ a small gold verification mark for members — NOT the full "GOGOPASS" pill,
 * which competes with the name at this size) + wallet balance in mint + a flat
 * chevron, in a soft gradient panel. Falls back to the web mock summary so fields
 * missing from the session still render the design. `open` rotates the chevron
 * while the account popover is open; the wrapping press lives in the header.
 */
export function CustomerProfileBar({ open, session }: { open?: boolean; session: MobileSession }) {
  const styles = useThemedStyles(createProfileBarStyles);
  const { colors } = useTheme();
  const { amount } = useProfileWalletAmount();
  const username = resolveProfileDisplayName(session);
  const tier = readMembershipTier(session.membership_tier);
  const avatarUrl =
    typeof session.avatar_url === "string" && session.avatar_url.trim()
      ? session.avatar_url.trim()
      : null;
  const currency = resolveProfileCurrency(session.region);
  // GoGoPass rollout flag: hidden builds also drop the member-only name styling.
  const premium = isGoGoPassEnabled() && isGoGoPassSubscriber(tier);

  return (
    <View style={styles.panel}>
      {/* Svg so native paints the soft fade too; dark keeps the solid card. */}
      {colors.isDark ? null : (
        <LinearGradientFill direction="toBottom" stops={SOFT_PANEL_STOPS} />
      )}
      <GoGoPassAvatar ringWidth={2} size={AVATAR_SIZE} tier={tier}>
        <ProfileAvatarImage
          accessibilityLabel="Avatar"
          avatarUrl={avatarUrl}
          size={AVATAR_SIZE}
          style={styles.avatarImage}
        />
      </GoGoPassAvatar>

      <View style={styles.identity}>
        <View style={styles.nameRow}>
          <Text
            numberOfLines={1}
            style={[styles.name, premium ? styles.namePremium : styles.nameFree]}
          >
            {username}
          </Text>
          <GoGoPassMark marginLeft={5} size={13} tier={tier} />
        </View>
        <MaskedAmountText numberOfLines={1} style={styles.balance} text={`${amount} ${currency}`} />
      </View>

      <ProfileChevron open={open} />
    </View>
  );
}

// The gc-soft-panel fade (180deg), svg-painted so native shows it too. Was a
// web-only backgroundImage that phones silently dropped for the flat card.
const SOFT_PANEL_STOPS = [
  ["0", "rgba(255, 255, 255, 0.96)"],
  ["1", "rgba(247, 250, 244, 0.92)"],
] as const;

function createProfileBarStyles(colors: ThemeColors) {
  return StyleSheet.create({
  panel: {
    alignItems: "center",
    backgroundColor: colors.card,
    borderColor: pickThemed(colors, "rgba(195, 209, 196, 0.75)", colors.border),
    borderRadius: 999,
    overflow: "hidden",
    borderWidth: 1,
    /*
     * `raised`, spelled out before. The literal is that level character for
     * character, so this restated a token rather than choosing a look — and a
     * light value used unchanged on dark is no shadow at all there.
     */
    boxShadow: elevationCss(colors, "raised"),
    flexDirection: "row",
    gap: 10,
    height: 48,
    paddingHorizontal: 8,
  },
  avatarImage: {
    height: "100%",
    width: "100%",
  },
  identity: {
    minWidth: 0,
    paddingRight: 2,
  },
  nameRow: {
    alignItems: "center",
    flexDirection: "row",
  },
  name: {
    fontFamily: typography.family,
    fontSize: 15,
    lineHeight: 16,
  },
  namePremium: {
    color: colors.ink,
    fontWeight: "600",
  },
  nameFree: {
    color: "#87948B",
    fontWeight: "400",
  },
  balance: {
    color: colors.primary,
    fontFamily: typography.family,
    fontSize: 15,
    fontVariant: ["tabular-nums"],
    fontWeight: "500",
    lineHeight: 18,
    marginTop: 2,
  },
  chevronOpen: {
    transform: [{ rotate: "180deg" }],
  },
});
}

