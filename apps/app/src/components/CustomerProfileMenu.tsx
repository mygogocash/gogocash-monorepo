import { Link } from "expo-router";
import { useId } from "react";
import {
  Linking,
  Platform,
  ScrollView,
  StyleSheet,
  View,
  type TextStyle,
} from "react-native";
import Svg, { Defs, LinearGradient, RadialGradient, Rect, Stop } from "react-native-svg";

// Re-exported so the shared wallet hero card stays reachable from this module and
// the profile-menu parity guard keeps locking the popover to the web-parity sources.
// The desktop popover itself renders the popper-variant `PopoverWalletHeroCard`
// below (web parity: WalletSummaryHeroCard variant="popper"), which the page-variant
// `AccountWalletHeroCard` cannot reproduce (different avatar size, radius, type scale).
export { AccountWalletHeroCard } from "@mobile/components/AccountPageShell";
import { GoGoPassAvatar } from "@mobile/components/GoGoPassAvatar";
import { ProfileAvatarImage } from "@mobile/components/ProfileAvatarImage";
import { GoGoPassBadge } from "@mobile/components/GoGoPassBadge";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { getProfileMenuIcon, type ProfileMenuIcon } from "@mobile/components/profileMenuIcons";
import {
  resolveProfileDisplayName,
  resolveProfileLastUpdated,
  resolveProfileMaskedId,
} from "@mobile/account/profileIdentity";
import { resolveProfileCurrency } from "@mobile/account/resolveProfileWalletAmount";
import { useProfileWalletAmount } from "@mobile/account/useProfileWalletAmount";
import type { MobileSession } from "@mobile/auth/session";
import { useMobileLogout } from "@mobile/auth/useMobileLogout";
import { webProfileWalletHeroSurface, webProfileWalletSummary } from "@mobile/design/webDesignParity";
import { filterHiddenProfileMenuItems } from "@mobile/config/featureFlags";
import { FeatureBetaBadge } from "@mobile/components/FeatureBetaBadge";
import { profileRowShowsBeta, useSessionAppChrome } from "@mobile/navigation/appChrome";
import { useProductAccessMe } from "@mobile/productAccess";
import { useCopy } from "@mobile/i18n/useCopy";
import { ExternalLink as ExternalLinkIcon, LogOut as LogOutIcon } from "@mobile/theme/icons";
import { Text } from "@mobile/theme/AppText";
import { MaskedAmountPair } from "@mobile/wallet/MaskedAmount";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { typography } from "@mobile/theme/tokens";
import { useLegalProfileMenuItems } from "@mobile/legal/legalNavigation";

function deriveSummary(session: MobileSession) {
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  return {
    title: resolveProfileDisplayName(session),
    tier: str(session.membership_tier) ?? webProfileWalletSummary.membershipTier,
    avatarUrl: str(session.avatar_url),
    maskedId: resolveProfileMaskedId(session),
    lastUpdated: resolveProfileLastUpdated(),
    currency: resolveProfileCurrency(session.region),
  };
}

/*
 * The popper wallet card's frosted glass wash, svg-painted so the PHONE shows
 * it too — it was a web-only backgroundImage stack that native silently
 * dropped for the flat `glassFallbackColor`. Exact layer order and colours
 * from `webProfileWalletHeroSurface.glassBackgroundImage` (the parity string,
 * still quoted there as reference data): a #8FC4F2->#BFEAF0->#B6E8D4 horizontal
 * base, a 14% white veil, then three soft radial washes. CSS farthest-corner
 * radii are approximated as bounding-box fractions — decorative frosting, not
 * geometry.
 */
function HeroGlassWash() {
  const id = useId().replace(/[^a-zA-Z0-9]/g, "");
  return (
    <Svg
      height="100%"
      style={[StyleSheet.absoluteFill, { pointerEvents: "none" }]}
      width="100%"
    >
      <Defs>
        <LinearGradient id={`glassBase${id}`} x1="0" x2="1" y1="0" y2="0">
          <Stop offset="0" stopColor="#8FC4F2" />
          <Stop offset="0.48" stopColor="#BFEAF0" />
          <Stop offset="1" stopColor="#B6E8D4" />
        </LinearGradient>
        <RadialGradient cx="0.94" cy="-0.08" id={`glassTopGlow${id}`} rx="1.4" ry="1.4">
          <Stop offset="0" stopColor="rgba(84, 203, 137, 0.38)" />
          <Stop offset="0.56" stopColor="rgba(84, 203, 137, 0)" />
        </RadialGradient>
        <RadialGradient cx="0.15" cy="0.92" id={`glassMistWash${id}`} rx="0.85" ry="0.92">
          <Stop offset="0" stopColor="rgba(230, 247, 237, 0.78)" />
          <Stop offset="0.34" stopColor="rgba(230, 247, 237, 0.48)" />
          <Stop offset="0.68" stopColor="rgba(230, 247, 237, 0)" />
        </RadialGradient>
        <RadialGradient cx="0.67" cy="0.82" id={`glassMintGlow${id}`} rx="1.06" ry="1.06">
          <Stop offset="0" stopColor="rgba(138, 219, 174, 0.72)" />
          <Stop offset="0.28" stopColor="rgba(138, 219, 174, 0.52)" />
          <Stop offset="0.62" stopColor="rgba(138, 219, 174, 0)" />
        </RadialGradient>
      </Defs>
      <Rect fill={`url(#glassBase${id})`} height="100%" width="100%" />
      <Rect fill="rgba(255, 255, 255, 0.14)" height="100%" width="100%" />
      <Rect fill={`url(#glassTopGlow${id})`} height="100%" width="100%" />
      <Rect fill={`url(#glassMistWash${id})`} height="100%" width="100%" />
      <Rect fill={`url(#glassMintGlow${id})`} height="100%" width="100%" />
    </Svg>
  );
}

/**
 * Wallet hero card — pixel parity with the web `WalletSummaryHeroCard`
 * variant="popper" (src/components/common/WalletSummaryHeroCard.tsx) shown at the
 * top of the desktop profile popover: a ~352px-wide, rounded-13, ~260px-tall card
 * with a #00AA80 header band (GoGoPass 52px ring avatar + GOGOPASS badge + white
 * name + #83F2D6 masked id) over a frosted glass panel ("Total Cashback Available"
 * label, 40px amount + 18px currency, 12px "Last Updated", and a #00CC99 Withdraw
 * pill). Routes to /withdraw and closes the popover on press, like the web Link.
 */
function PopoverWalletHeroCard({
  amount,
  avatarUrl,
  currency,
  lastUpdated,
  maskedId,
  onWithdraw,
  tier,
  title,
}: {
  amount: string;
  avatarUrl: string | null;
  currency: string;
  lastUpdated: string | null;
  maskedId: string;
  onWithdraw: () => void;
  tier?: string;
  title: string;
}) {
  const styles = useThemedStyles(createProfileMenuStyles);
  const tc = useCopy();
  return (
    <View style={styles.heroCard}>
      {/* Header band: #00AA80, avatar left, GOGOPASS badge + name + masked id right. */}
      <View style={styles.heroHeader}>
        <GoGoPassAvatar ringWidth={3} size={52} tier={tier}>
          <View style={styles.heroAvatarFrame}>
            <ProfileAvatarImage
              accessibilityLabel={tc("Profile avatar")}
              avatarUrl={avatarUrl}
              size={52}
              style={styles.heroAvatarImage}
            />
          </View>
        </GoGoPassAvatar>
        <View style={styles.heroUser}>
          <View style={styles.heroNameRow}>
            <GoGoPassBadge tier={tier} />
            <Text numberOfLines={1} style={styles.heroName}>
              {title}
            </Text>
          </View>
          <Text numberOfLines={1} style={styles.heroMaskedId}>
            {maskedId}
          </Text>
        </View>
      </View>

      {/* Frosted glass panel: cashback label + amount + last-updated + Withdraw. */}
      <View style={styles.heroGlass}>
        <HeroGlassWash />
        <Text style={styles.heroKicker}>{tc("Accumulated cashback from GoGoCash")}</Text>
        <View style={styles.heroAmountRow}>
          <MaskedAmountPair
            amount={amount}
            amountStyle={styles.heroAmount}
            currency={currency}
            currencyStyle={styles.heroCurrency}
          />
        </View>
        {lastUpdated ? <Text style={styles.heroUpdated}>{lastUpdated}</Text> : null}
        <Link asChild href="/withdraw" onPress={onWithdraw}>
          <MotionPressable
            accessibilityLabel={tc("Withdraw")}
            accessibilityRole="link"
            pressScale={0.98}
            style={styles.heroWithdraw}
          >
            {/* #1227 — no trailing glyph: the old one read as a `$` bubble. */}
            <Text style={styles.heroWithdrawText}>{tc("Withdraw")}</Text>
          </MotionPressable>
        </Link>
      </View>
    </View>
  );
}

// Match the web's <a target="_blank" rel="noopener noreferrer"> for external rows:
// open in a new tab on web, or the system browser on native. (expo-router's <Link
// asChild> drops target/rel onto a custom child, so external links can't rely on it.)
function openExternalUrl(url: string) {
  if (typeof window !== "undefined" && typeof window.open === "function") {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  void Linking.openURL(url);
}

function MenuRow({
  external,
  href,
  icon: Icon,
  label,
  onClose,
  showBeta = false,
}: {
  external?: boolean;
  href: string;
  icon: ProfileMenuIcon;
  label: string;
  onClose: () => void;
  showBeta?: boolean;
}) {
  const styles = useThemedStyles(createProfileMenuStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const row = (
    <MotionPressable
      accessibilityLabel={tc(label)}
      accessibilityRole="link"
      onPress={
        external
          ? () => {
              onClose();
              openExternalUrl(href);
            }
          : undefined
      }
      pressScale={0.98}
      style={styles.row}
    >
      <Icon color={colors.primaryDark} size={24} strokeWidth={typography.iconStrokeWidth} />
      <Text numberOfLines={1} style={styles.rowLabel}>
        {tc(label)}
      </Text>
      {showBeta ? <FeatureBetaBadge /> : null}
      {external ? (
        <ExternalLinkIcon
          color={colors.primaryDark}
          size={16}
          strokeWidth={typography.iconStrokeWidth}
        />
      ) : null}
    </MotionPressable>
  );

  // Internal routes navigate in-app via expo-router <Link>; external links open out.
  if (external) {
    return row;
  }
  return (
    <Link asChild href={href as never} onPress={onClose}>
      {row}
    </Link>
  );
}

/**
 * Desktop account dropdown content — parity with the web `ProfileHeaderPopperContent`:
 * the wallet hero card + the profile menu rows + log out. Rendered inside the
 * popover panel by `CustomerProfileNav`; `onNavigate` closes the popover.
 */
export function CustomerProfileMenu({
  session,
  onNavigate,
}: {
  session: MobileSession;
  onNavigate: () => void;
}) {
  const styles = useThemedStyles(createProfileMenuStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const { amount: walletAmount } = useProfileWalletAmount();
  const { logout, pending: logoutPending } = useMobileLogout();
  const summary = deriveSummary(session);
  const profileMenuItems = useLegalProfileMenuItems();
  const chrome = useSessionAppChrome();
  const access = useProductAccessMe();

  return (
    <ScrollView
      contentContainerStyle={styles.content}
      showsVerticalScrollIndicator
      style={styles.scroller}
    >
      <PopoverWalletHeroCard
        amount={walletAmount}
        avatarUrl={summary.avatarUrl}
        currency={summary.currency}
        lastUpdated={summary.lastUpdated}
        maskedId={summary.maskedId}
        onWithdraw={onNavigate}
        tier={summary.tier}
        title={summary.title}
      />

      <View style={styles.menuGroup}>
        {filterHiddenProfileMenuItems(profileMenuItems, chrome.features, access).map((item) => (
          <MenuRow
            external={"external" in item && item.external === true}
            href={item.href}
            icon={getProfileMenuIcon(item.label)}
            key={item.label}
            label={item.label}
            onClose={onNavigate}
            showBeta={profileRowShowsBeta(item.href, chrome)}
          />
        ))}
      </View>

      <View style={styles.divider} />

      <MotionPressable
        accessibilityLabel={tc("Log Out")}
        accessibilityRole="button"
        accessibilityState={{ disabled: logoutPending }}
        disabled={logoutPending}
        pressScale={0.98}
        style={styles.row}
        onPress={() => {
          onNavigate();
          void logout();
        }}
      >
        <LogOutIcon
          color={colors.primaryDark}
          size={24}
          strokeWidth={typography.iconStrokeWidth}
        />
        <Text style={styles.rowLabel}>{tc("Log Out")}</Text>
      </MotionPressable>
    </ScrollView>
  );
}

function createProfileMenuStyles(colors: ThemeColors) {
  // Web frosted glass keeps its mint/blue wash in every theme; body copy stays
  // #3B3B3B and must not follow colors.ink (light in dark mode).
  const heroGlassInk = "#3B3B3B";

  return StyleSheet.create({
  scroller: {
    maxHeight: 560,
  },
  content: {
    // Web ProfileHeaderPopperContent: items-center gap-[14px].
    alignItems: "center",
    gap: 14,
    paddingBottom: 4,
  },
  // --- Popover wallet hero card (web WalletSummaryHeroCard variant="popper") ---
  heroCard: {
    // h-[260px] w-full max-w-[352px] rounded-[13px] shadow-[3px_-2px_4px_rgba(0,0,0,0.05)]
    backgroundColor: webProfileWalletHeroSurface.outerColor,
    borderRadius: 13,
    boxShadow: "3px -2px 4px rgba(0, 0, 0, 0.05)",
    height: 260,
    maxWidth: 352,
    overflow: "hidden",
    width: "100%",
  },
  heroHeader: {
    // bg-[#00AA80] px-[18px] pt-4 pb-3, items-start justify-between gap-3
    alignItems: "flex-start",
    backgroundColor: webProfileWalletHeroSurface.headerColor,
    flexDirection: "row",
    gap: 12,
    justifyContent: "space-between",
    paddingBottom: 12,
    paddingHorizontal: 18,
    paddingTop: 16,
  },
  heroAvatarFrame: {
    backgroundColor: "#FFDBE3",
    borderRadius: 26,
    height: "100%",
    overflow: "hidden",
    width: "100%",
  },
  heroAvatarImage: {
    height: "100%",
    width: "100%",
  },
  heroUser: {
    alignItems: "flex-end",
    flexShrink: 1,
    gap: 4,
    minWidth: 0,
  },
  heroNameRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 6,
  },
  heroName: {
    // text-base font-medium leading-normal text-white, textShadow 2px 2px 4px rgba(0,0,0,0.3)
    color: colors.white,
    fontFamily: typography.family,
    fontSize: 17,
    fontWeight: "500",
    lineHeight: 24,
    // react-native-web deprecates the per-prop textShadow* in favor of the CSS
    // `textShadow` shorthand, while RN core's TextStyle only models textShadow*.
    // Branch per platform: web gets the shorthand (warning-free), native keeps the
    // valid props. Cast the web-only key since RN's TextStyle type omits it.
    ...Platform.select<TextStyle>({
      web: { textShadow: "2px 2px 4px rgba(0, 0, 0, 0.3)" } as unknown as TextStyle,
      default: {
        textShadowColor: "rgba(0, 0, 0, 0.3)",
        textShadowOffset: { height: 2, width: 2 },
        textShadowRadius: 4,
      },
    }),
  },
  heroMaskedId: {
    // text-xs font-normal leading-normal text-[#83F2D6]
    color: "#83F2D6",
    fontFamily: typography.family,
    fontSize: 13,
    fontWeight: "400",
    lineHeight: 16,
  },
  heroGlass: {
    // rounded-t-[16px] rounded-b-[13px] border border-white/40 bg-white/20 -mt-2 px-5 pt-4 pb-5
    alignItems: "center",
    backgroundColor: webProfileWalletHeroSurface.glassFallbackColor,
    borderColor: webProfileWalletHeroSurface.glassBorderColor,
    borderBottomLeftRadius: 13,
    borderBottomRightRadius: 13,
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    borderWidth: 1,
    flex: 1,
    gap: 16,
    justifyContent: "center",
    marginTop: -8,
    overflow: "hidden",
    paddingBottom: 20,
    paddingHorizontal: 20,
    paddingTop: 16,
  },
  heroKicker: {
    // text-xs font-normal leading-normal, text-[#3B3B3B]
    color: heroGlassInk,
    fontFamily: typography.family,
    fontSize: 13,
    fontWeight: "400",
    lineHeight: 16,
    textAlign: "center",
  },
  heroAmountRow: {
    // items-baseline justify-center gap-1
    alignItems: "baseline",
    flexDirection: "row",
    gap: 4,
    justifyContent: "center",
  },
  heroAmount: {
    // text-[40px] font-semibold leading-none. The web's tracking-tight is
    // intentionally NOT reproduced: negative letterSpacing clips DM Sans in RN
    // (project typography-parity guard), and the page-variant card omits it too.
    color: heroGlassInk,
    fontFamily: typography.family,
    fontSize: 40,
    fontWeight: "600",
    letterSpacing: 0,
    lineHeight: 40,
  },
  heroCurrency: {
    // text-lg font-semibold leading-none
    color: heroGlassInk,
    fontFamily: typography.family,
    fontSize: 20,
    fontWeight: "600",
    lineHeight: 25,
  },
  heroUpdated: {
    // text-xs font-normal text-[#3B3B3B]
    color: heroGlassInk,
    fontFamily: typography.family,
    fontSize: 13,
    fontWeight: "400",
    textAlign: "center",
  },
  heroWithdraw: {
    // h-11 min-h-[44px] w-full rounded-full bg-[#00CC99] px-6, gap-2, centered
    alignItems: "center",
    backgroundColor: colors.primary,
    borderRadius: 999,
    flexDirection: "row",
    gap: 8,
    height: 44,
    justifyContent: "center",
    paddingHorizontal: 24,
    width: "100%",
  },
  heroWithdrawText: {
    // text-base font-medium text-white
    color: colors.onPrimary,
    fontFamily: typography.family,
    fontSize: 17,
    fontWeight: "500",
  },
  // --- Menu list ---
  menuGroup: {
    flexDirection: "column",
    width: "100%",
  },
  row: {
    alignItems: "center",
    borderRadius: 16,
    flexDirection: "row",
    gap: 16,
    height: 52,
    paddingHorizontal: 16,
    width: "100%",
  },
  rowLabel: {
    color: colors.ink,
    flex: 1,
    fontFamily: typography.family,
    fontSize: 17,
    fontWeight: "400",
  },
  divider: {
    backgroundColor: colors.border,
    height: 1,
    marginVertical: 4,
    width: "100%",
  },
});
}
