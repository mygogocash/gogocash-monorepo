import { resolveProfileDisplayName, resolveProfileUserId } from "@mobile/account/profileIdentity";
import { useId } from "react";
import { Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import Svg, { Defs, LinearGradient, RadialGradient, Rect, Stop } from "react-native-svg";

import { LinearGradientFill } from "@mobile/components/GradientFill";
import { Copy as CopyIcon, Link2 as LinkIcon, User as UserIcon } from "@mobile/theme/icons";
import { Text } from "@mobile/theme/AppText";

import { resolveReferralInviteLink } from "@mobile/auth/referralInviteUrl";
import type { MobileSession } from "@mobile/auth/session";
import { getMobileEnv } from "@mobile/config/env";
import { GoGoPassAvatar } from "@mobile/components/GoGoPassAvatar";
import { ProfileAvatarImage } from "@mobile/components/ProfileAvatarImage";
import { ProfileStatusPill } from "@mobile/components/ProfileStatusPill";
import { mobileShellLayout, webProfileHeroCard } from "@mobile/design/webDesignParity";
import { useProfileAvatarUpload } from "@mobile/hooks/useProfileAvatarUpload";
import { useCopy } from "@mobile/i18n/useCopy";
import { copyToClipboard } from "@mobile/lib/clipboard";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { readMembershipTier } from "@mobile/lib/membershipTier";
import { useToast } from "@mobile/hooks/useToast";
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { resolveProfileHeroForegroundColors } from "@mobile/theme/profileHeroContrast";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, spacing, typography } from "@mobile/theme/tokens";

// Owner redesign 2026-08-12, from GoGoCash_E2E_Customer_Card_Shadow.svg. The SVG
// card is 1460 units wide and the phone card is 343pt, so every length below is
// the SVG value / 4.256 and every colour is copied verbatim. The desktop column
// scales the same design up; it is not a second design.
const DESKTOP_AVATAR_SIZE = 96;
const COMPACT_AVATAR_SIZE = 66; // r 140
const COMPACT_LAYOUT_MAX_WIDTH = 560;

/**
 * Profile hero — the owner's SVG card: a green gradient panel with the member
 * avatar, name and status pill, then one row per copyable identifier. Each row
 * carries a mint icon badge, its label over its value, and a copy button.
 *
 * Two owner amendments sit on top of the SVG:
 *   1. glyphs come from `@mobile/theme/icons` (phosphor, the app's own set), not
 *      the SVG's hand-drawn paths, so the card cannot drift from other screens;
 *   2. the pill shows only the product name for a paying member — see
 *      `ProfileStatusPill`.
 *
 * Behaviour is unchanged from the previous hero: avatar upload on desktop,
 * copy-to-clipboard with a toast, middle-ellipsis on the long invite link.
 */
export function ProfileHeroCard({ session }: { session: MobileSession }) {
  const tc = useCopy();
  const toast = useToast();
  const styles = useThemedStyles(createProfileHeroCardStyles);
  const { colors } = useTheme();
  const { width } = useWindowDimensions();
  const isCompact = width < COMPACT_LAYOUT_MAX_WIDTH;
  const avatarSize = isCompact ? COMPACT_AVATAR_SIZE : DESKTOP_AVATAR_SIZE;

  const username = resolveProfileDisplayName(session);
  const userId = resolveProfileUserId(session);
  const mobileEnv = getMobileEnv();
  const invite = resolveReferralInviteLink({
    frontendUrl: mobileEnv.frontendUrl,
    userId,
    useFixtures: mobileEnv.accountDataSource === "fixtures",
  });
  const tier = readMembershipTier(session.membership_tier);
  const avatarUrl =
    typeof session.avatar_url === "string" && session.avatar_url.trim()
      ? session.avatar_url.trim()
      : null;
  const isDesktop = width >= mobileShellLayout.desktopBreakpoint;
  const {
    avatarUrl: uploadedAvatarUrl,
    pickAndUpload,
    reviewTerms,
    termsRequired,
    uploading,
  } = useProfileAvatarUpload(avatarUrl);
  const displayAvatarUrl = uploadedAvatarUrl ?? avatarUrl;

  const copyValue = async (value: string, successMessage: string) => {
    const copied = await copyToClipboard(value);
    toast.show(tc(copied ? successMessage : webProfileHeroCard.copyFailedToast));
    if (copied) playHaptic("valueCopied");
  };

  const handleLongPressUserId = () => {
    playHaptic("longPressMenu");
    void copyValue(userId, webProfileHeroCard.userIdCopiedToast);
  };

  const handleUserIdAccessibilityAction = (event: {
    nativeEvent: { actionName: string };
  }) => {
    if (event.nativeEvent.actionName === "copy") {
      void copyValue(userId, webProfileHeroCard.userIdCopiedToast);
    }
  };

  const userIdCopyAction = [
    {
      name: "copy",
      label: tc(webProfileHeroCard.userIdCopyAria),
    },
  ] as const;

  // Copy glyph sits on the solid #376C63 button in dark (6.0:1) and on the mint
  // wash in light, where the dark green reads instead.
  const foregrounds = resolveProfileHeroForegroundColors(colors);
  const iconColor = foregrounds.copyIcon;
  // Row badge glyph: #142C28 on the mint badge is the SVG's own pairing.
  const badgeIconColor = foregrounds.badgeIcon;
  const badgeIconSize = isCompact ? 18 : 22;
  const rowStyle = [styles.metaRow, isCompact ? null : styles.metaRowWide];
  // Dark-only fades, painted per instance (an element is safely rendered twice).
  const metaRowFill = colors.isDark ? (
    <LinearGradientFill direction="diagonal135" stops={META_ROW_STOPS} />
  ) : null;
  const badgeFill = colors.isDark ? (
    <LinearGradientFill direction="diagonal135" stops={ROW_ICON_BADGE_STOPS} />
  ) : null;

  return (
    <View
      style={[
        styles.banner,
        isCompact ? styles.bannerCompact : null,
        colors.isDark ? styles.bannerDark : null,
      ]}
    >
      {colors.isDark ? (
        <LinearGradientFill direction="diagonal135" stops={BANNER_DARK_STOPS} />
      ) : (
        <ProfileBannerLightArtwork />
      )}
      <View style={[styles.headerBand, isCompact ? styles.headerBandCompact : null]}>
        <Pressable
          accessibilityHint={isDesktop ? tc("Upload a profile photo") : undefined}
          accessibilityLabel={tc("Avatar")}
          accessibilityRole={isDesktop ? "button" : "image"}
          disabled={!isDesktop || uploading}
          // #1440 — after a 428 the badge reads "Review Terms now" and the same
          // press opens the Terms prompt instead of re-picking a file, so the
          // control does what its label says. Re-picking would only re-fire the
          // refusal: /profile is outside the legal gate's path allowlist.
          onPress={
            isDesktop
              ? termsRequired
                ? reviewTerms
                : () => void pickAndUpload()
              : undefined
          }
          style={styles.avatarPressable}
        >
          <GoGoPassAvatar ringWidth={isCompact ? 3 : 4} size={avatarSize} tier={tier}>
            <ProfileAvatarImage
              accessibilityLabel={tc("Avatar")}
              avatarUrl={displayAvatarUrl}
              size={avatarSize}
              style={styles.avatarImage}
            />
          </GoGoPassAvatar>
          {isDesktop ? (
            <View style={[styles.avatarUploadBadge, { pointerEvents: "none" }]}>
              <Text style={styles.avatarUploadBadgeText}>
                {termsRequired
                  ? tc("Review Terms now")
                  : uploading
                    ? tc("Uploading…")
                    : tc("Change photo")}
              </Text>
            </View>
          ) : null}
        </Pressable>

        <View style={styles.identityHeader}>
          <Text numberOfLines={2} style={[styles.name, isCompact ? styles.nameCompact : null]}>
            {username}
          </Text>
          <ProfileStatusPill compact={isCompact} tier={tier} />
        </View>
      </View>

      <View style={[styles.metaStack, isCompact ? null : styles.metaStackWide]}>
        <View style={rowStyle}>
          {metaRowFill}
          <View
            // Decorative: the row is named in words directly beside it.
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={[styles.rowIconBadge, isCompact ? null : styles.rowIconBadgeWide]}
          >
            {badgeFill}
            <UserIcon
              color={badgeIconColor}
              size={badgeIconSize}
              strokeWidth={typography.iconStrokeWidth}
            />
          </View>
          <View style={styles.rowText}>
            <Text style={[styles.rowLabel, isCompact ? null : styles.rowLabelWide]}>
              {tc(webProfileHeroCard.userIdLabel)}
            </Text>
            <Pressable
              accessibilityActions={userIdCopyAction}
              accessibilityLabel={`${tc(webProfileHeroCard.userIdLabel)}: ${userId}`}
              onAccessibilityAction={handleUserIdAccessibilityAction}
              onLongPress={handleLongPressUserId}
            >
              <Text numberOfLines={1} style={[styles.rowValue, isCompact ? null : styles.rowValueWide]}>
                {userId}
              </Text>
            </Pressable>
          </View>
          <Pressable
            accessibilityActions={userIdCopyAction}
            accessibilityLabel={tc(webProfileHeroCard.userIdCopyAria)}
            accessibilityRole="button"
            // 28pt painted box clears WCAG 2.2 SC 2.5.8 (24pt) on web, where
            // react-native-web 0.21 ignores hitSlop; +8 either side restores the
            // 44pt Apple HIG target on native.
            hitSlop={8}
            onAccessibilityAction={handleUserIdAccessibilityAction}
            onLongPress={handleLongPressUserId}
            onPress={() => void copyValue(userId, webProfileHeroCard.userIdCopiedToast)}
            style={[styles.iconButton, isCompact ? null : styles.iconButtonWide]}
          >
            <CopyIcon color={iconColor} size={isCompact ? 16 : 19} strokeWidth={typography.iconStrokeWidth} />
          </Pressable>
        </View>

        <Pressable
          accessibilityLabel={tc(webProfileHeroCard.inviteLinkCopyAria)}
          accessibilityRole="button"
          hitSlop={8}
          onPress={() => void copyValue(invite.inviteUrl, webProfileHeroCard.inviteLinkCopiedToast)}
          style={rowStyle}
        >
          {metaRowFill}
          <View
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={[styles.rowIconBadge, isCompact ? null : styles.rowIconBadgeWide]}
          >
            {badgeFill}
            <LinkIcon
              color={badgeIconColor}
              size={badgeIconSize}
              strokeWidth={typography.iconStrokeWidth}
            />
          </View>
          <View style={styles.rowText}>
            <Text numberOfLines={1} style={[styles.rowLabel, isCompact ? null : styles.rowLabelWide]}>
              {tc(webProfileHeroCard.inviteLinkLabel)}
            </Text>
            <Text
              ellipsizeMode="middle"
              numberOfLines={1}
              style={[styles.rowValue, isCompact ? null : styles.rowValueWide]}
            >
              {invite.displayLink}
            </Text>
          </View>
          <View style={[styles.iconButton, isCompact ? null : styles.iconButtonWide]}>
            <CopyIcon color={iconColor} size={isCompact ? 16 : 19} strokeWidth={typography.iconStrokeWidth} />
          </View>
        </Pressable>
      </View>
    </View>
  );
}

// Web-only light banner background — the background layers of the owner's
// Desktop/svg.svg (2026-08-12: "make the card background as smooth as the svg
// file"). A #00A148 base, a #83F2D6→white radial sheen anchored top-right, and a
// #0064D6 wash fading out toward the bottom-right. Both gradients are copied
// verbatim, including their user-space transforms.
//
// Two deliberate differences from the file, and from the banner this replaces:
//   - Only the background comes across. svg.svg's content (bank glyph, name,
//     masked card number, the pink "Default" chip) belongs to a different card.
//   - The artwork is full-bleed: the file's rounded card path is replaced by a
//     plain rect over the same 336x183 drawing box, so the container's
//     borderRadius is the only corner. The previous banner baked rx="24" and was
//     stretched, so its corner ellipse never matched the clip and leaked a
//     sliver of the flat base colour at the edges.
//
// The old banner also drew three large white circles clipped to the right edge —
// the hard arcs on the card — and was authored 696x173 (4.02:1) for a card that
// is roughly 1.73:1, which squashed its sheen to over twice the intended height.
// At 336x183 (1.84:1) the same stretch is nearly 1:1, which is what makes this
// read as smooth.
//
// Rendered with react-native-svg (exact port of the owner's 336x183 artwork:
// base fill, mint radial sheen, blue corner cast) and stretched to fill via
// preserveAspectRatio="none". Light theme only: dark paints its fade below.
function ProfileBannerLightArtwork() {
  // Unique per mount: on web every Svg shares one document, and a constant id
  // would let one instance's gradients paint another's.
  const id = useId().replace(/[^a-zA-Z0-9]/g, "");
  return (
    <Svg
      height="100%"
      preserveAspectRatio="none"
      style={[StyleSheet.absoluteFill, { pointerEvents: "none" }]}
      viewBox="4 4 336 183"
      width="100%"
    >
      <Defs>
        <RadialGradient
          cx="0"
          cy="0"
          gradientTransform="matrix(-358.675 174.318 -357.37 -177.911 335.432 33.2225)"
          gradientUnits="userSpaceOnUse"
          id={`bannerRadial${id}`}
          r="1"
        >
          <Stop stopColor="#83F2D6" />
          <Stop offset="0.470937" stopColor="white" />
        </RadialGradient>
        <LinearGradient
          gradientUnits="userSpaceOnUse"
          id={`bannerSheen${id}`}
          x1="-8.68882"
          x2="120.143"
          y1="4"
          y2="173.897"
        >
          <Stop stopColor="#0064D6" />
          <Stop offset="1" stopColor="#83F2D6" stopOpacity="0" />
        </LinearGradient>
      </Defs>
      <Rect fill="#00A148" height="183" width="336" x="4" y="4" />
      <Rect fill={`url(#bannerRadial${id})`} height="183" width="336" x="4" y="4" />
      <Rect fill={`url(#bannerSheen${id})`} height="183" width="336" x="4" y="4" />
    </Svg>
  );
}

// The dark card's three fades, svg-painted so the phone shows them too. These
// were web-only backgroundImage strings; native silently painted each style's
// flat fallback colour instead (the exact wallet-hero defect). Colours and
// stop positions carried byte-for-byte from the web design:
// banner:   linear-gradient(135deg, #126958 0%, #07594B 52%, #034A40 100%)
// meta row: linear-gradient(135deg, #2B675E 0%, #1E514A 100%)
// badge:    linear-gradient(135deg, #F3FFFB 0%, #DDF8F0 100%)
const BANNER_DARK_STOPS = [
  ["0", "#126958"],
  ["0.52", "#07594B"],
  ["1", "#034A40"],
] as const;
const META_ROW_STOPS = [
  ["0", "#2B675E"],
  ["1", "#1E514A"],
] as const;
const ROW_ICON_BADGE_STOPS = [
  ["0", "#F3FFFB"],
  ["1", "#DDF8F0"],
] as const;

function createProfileHeroCardStyles(colors: ThemeColors) {
  const foregrounds = resolveProfileHeroForegroundColors(colors);

  return StyleSheet.create({
    banner: {
      // Base under the svg paint on BOTH platforms now: the light artwork's own
      // base, and the dark card's mid stop. Covers any first-frame svg latency.
      backgroundColor: pickThemed(colors, "#00A148", "#07594B"),
      // Light keeps radii.lg — the owner has not asked to change it, and the
      // banner is now full-bleed so any radius clips cleanly. Dark overrides
      // this with the SVG's rx 74.
      borderRadius: radii.lg,
      gap: spacing.md,
      overflow: "hidden",
      padding: spacing.lg,
      width: "100%",
    },
    // Dark only: the owner's card rect — rx 74, stroke #4A665F at 3 units, drop
    // shadow dy 18 / blur 22 / black 42%.
    bannerDark: {
      borderColor: "#4A665F",
      borderRadius: 18,
      borderWidth: 1,
      boxShadow: "0 4px 10px rgba(0, 0, 0, 0.42)",
    },
    bannerCompact: {
      gap: 15, // avatar bottom -> first row = 65
      padding: spacing.md, // 66 top / 77 left
    },
    headerBand: {
      alignItems: "center",
      flexDirection: "row",
      gap: spacing.lg,
      width: "100%",
    },
    headerBandCompact: {
      gap: 17, // 71
    },
    avatarPressable: {
      alignItems: "center",
      position: "relative",
    },
    avatarImage: {
      height: "100%",
      width: "100%",
    },
    avatarUploadBadge: {
      backgroundColor: "rgba(16, 53, 34, 0.72)",
      borderRadius: 999,
      bottom: -4,
      paddingHorizontal: spacing.sm,
      paddingVertical: 4,
      position: "absolute",
    },
    avatarUploadBadgeText: {
      color: colors.white,
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: "600",
    },
    identityHeader: {
      alignItems: "flex-start",
      flex: 1,
      gap: 5,
      justifyContent: "center",
      minWidth: 0,
    },
    name: {
      color: pickThemed(colors, colors.ink, "#FAFAFA"),
      fontFamily: typography.family,
      fontSize: 22,
      fontWeight: "700",
      lineHeight: 26,
    },
    nameCompact: {
      fontSize: 20, // 74
      lineHeight: 22,
    },
    metaStack: {
      gap: 7, // 29
      width: "100%",
    },
    metaStackWide: {
      gap: 9,
    },
    // The SVG's field rect: gradient #2B675E -> #1E514A (midpoint #255C54 is the
    // native fallback), stroke #4A6B64, rx 48, height 222, shadow dy 7 / blur 8.
    metaRow: {
      alignItems: "center",
      backgroundColor: pickThemed(colors, "rgba(255, 255, 255, 0.94)", "#255C54"),
      borderColor: pickThemed(colors, "rgba(255, 255, 255, 0.65)", "#4A6B64"),
      borderRadius: 11,
      borderWidth: 1,
      overflow: "hidden",
      boxShadow: pickThemed(
        colors,
        "0 2px 10px rgba(16, 53, 34, 0.08)",
        "0 2px 4px rgba(0, 29, 24, 0.32)",
      ),
      flexDirection: "row",
      gap: 10,
      height: 52,
      paddingHorizontal: 9,
      width: "100%",
    },
    metaRowWide: {
      borderRadius: 13,
      gap: 12,
      height: 62,
      paddingHorizontal: 11,
    },
    // r 70 mint disc: gradient #F3FFFB -> #DDF8F0, stroke #CFEDE5.
    rowIconBadge: {
      alignItems: "center",
      backgroundColor: pickThemed(colors, colors.white, "#F3FFFB"),
      borderColor: pickThemed(colors, "rgba(16, 53, 34, 0.10)", "#CFEDE5"),
      borderRadius: radii.chip,
      borderWidth: 1,
      flexShrink: 0,
      overflow: "hidden",
      height: 33,
      justifyContent: "center",
      width: 33,
    },
    rowIconBadgeWide: {
      height: 40,
      width: 40,
    },
    rowText: {
      flex: 1,
      gap: 2,
      minWidth: 0,
    },
    rowLabel: {
      color: foregrounds.rowLabel,
      fontFamily: typography.family,
      fontSize: 13, // 42
      fontWeight: "700",
      letterSpacing: 0.8,
      textTransform: "uppercase",
    },
    rowLabelWide: {
      fontSize: 13,
    },
    rowValue: {
      color: foregrounds.rowValue,
      fontFamily: typography.family,
      fontSize: 13, // 50
      fontVariant: ["tabular-nums"],
      fontWeight: "500",
      minWidth: 0,
    },
    rowValueWide: {
      fontSize: 15,
    },
    // rx 28 solid button, 120x116.
    iconButton: {
      alignItems: "center",
      backgroundColor: pickThemed(colors, colors.primarySoft, "#376C63"),
      borderRadius: radii.chip,
      flexShrink: 0,
      height: 28,
      justifyContent: "center",
      width: 28,
    },
    iconButtonWide: {
      borderRadius: radii.chip,
      height: 34,
      width: 34,
    },
  });
}
