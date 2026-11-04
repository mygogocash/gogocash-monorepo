import { Link, useRouter } from "expo-router";
import {
  ChevronDown as ChevronDownIcon,
  ChevronRight as ChevronRightIcon,
  ChevronUp as ChevronUpIcon,
  Copy as CopyIcon,
  ExternalLink as ExternalLinkIcon,
  LogOut as LogOutIcon,
  UserPlus as InviteIcon,
  UserRound as ProfileIcon,
} from "@mobile/theme/icons";
import { Text } from "@mobile/theme/AppText";
import { useState } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";

import { detectLineMiniAppRuntime } from "@mobile/account/lineAppSignInCompleteness";
import {
  resolveProfileDisplayName,
  resolveProfileLastUpdated,
  resolveProfileMaskedId,
  resolveProfilePhone,
} from "@mobile/account/profileIdentity";
import type { ReferralPointRecord } from "@mobile/api/referralTypes";
import { isReferralPointList } from "@mobile/api/referralTypes";
import { countReferralInvites } from "@mobile/api/referralMapper";
import { useProfileWalletAmount } from "@mobile/account/useProfileWalletAmount";
import { CustomerAccountResourceState } from "@mobile/account/CustomerAccountResourceState";
import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import { AccountPageShell, AccountWalletHeroCard } from "@mobile/components/AccountPageShell";
import { LineMiniAppSignInSetupCard } from "@mobile/components/LineMiniAppSignInSetupCard";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { ProfileInfoPanel } from "@mobile/components/ProfileInfoPanel";
import { useToast } from "@mobile/hooks/useToast";
import { useCopy } from "@mobile/i18n/useCopy";
import { useMobileLogout } from "@mobile/auth/useMobileLogout";
import { mapUserProfileToWalletSummary } from "@mobile/api/profileMapper";
import { isProfileResourceBlocking, isUserProfileResponse } from "@mobile/api/profileTypes";
import { readMembershipTier } from "@mobile/lib/membershipTier";
import {
  filterHiddenProfileMenuItems,
  isChatHubEnabled,
  isHomeWidgetsEnabled,
  isSupportChatEnabled,
} from "@mobile/config/featureFlags";
import { isDesignMixOn } from "@mobile/design/designMix";
import { WIDGET_CUSTOMIZE_COPY, WIDGET_CUSTOMIZE_HREF } from "@mobile/widgets/widgetCustomizeCopy";
import { FeatureBetaBadge } from "@mobile/components/FeatureBetaBadge";
import { profileRowShowsBeta, useSessionAppChrome } from "@mobile/navigation/appChrome";
import { useProductAccessMe } from "@mobile/productAccess";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { useReferralInviteLink } from "@mobile/auth/useReferralInviteLink";
import { copyToClipboard } from "@mobile/lib/clipboard";
import { playHaptic } from "@mobile/lib/hapticMoment";
import {
  mobileShellLayout,
  profileHubSubNavItems,
  webProfileWalletSummary,
} from "@mobile/design/webDesignParity";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { pickThemed } from "@mobile/theme/colorPalettes";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, spacing, typography } from "@mobile/theme/tokens";
import { LogoutConfirmCard } from "@mobile/components/LogoutConfirmCard";
import { getProfileMenuIcon, type ProfileMenuIcon } from "@mobile/components/profileMenuIcons";
import { useSyncProfileSessionFields } from "@mobile/hooks/useSyncProfileSessionFields";
import { useLegalProfileMenuItems } from "@mobile/legal/legalNavigation";
import { ProfileGuidePage, type GuideProfileItem } from "@mobile/screens/guide/profile/ProfileGuide";

/** The feed's own page title, which the catalog already carries in Thai and Vietnamese (a bare "Updates" has none). */
const UPDATES_ROW_LABEL = "GoGoCash updates";

export function CustomerProfileScreen() {
  const styles = useThemedStyles(createProfileScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const profileMenuItems = useLegalProfileMenuItems();
  const session = useMobileSessionSnapshot();
  const chrome = useSessionAppChrome();
  const access = useProductAccessMe();
  const { amount: profileWalletAmount, refresh: refreshWalletAmount } = useProfileWalletAmount();
  const { width } = useWindowDimensions();
  const isDesktop = width >= mobileShellLayout.desktopBreakpoint;
  const sessionWalletSummary = {
    ...getSessionWalletSummary(session),
    amount: profileWalletAmount,
  };
  const [profileSubNavOpen, setProfileSubNavOpen] = useState(true);
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false);
  const { logout: handleLogout, pending: logoutPending } = useMobileLogout();
  const profileResource = useCustomerAccountResource({
    fixtureData: webProfileWalletSummary,
    resourceId: "profile",
  });
  // Precedence: live backend doc > session overlay > fixture. In fixtures mode
  // resource.data is the fixture summary, which the live-doc guard rejects, so
  // the session overlay path is byte-identical to the pre-live behavior.
  const walletSummary = isUserProfileResponse(profileResource.data)
    ? mapUserProfileToWalletSummary(profileResource.data, sessionWalletSummary)
    : sessionWalletSummary;
  useSyncProfileSessionFields(
    profileResource.data,
    profileResource.requestIdentity,
  );
  // Pull to refresh re-reads what the page shows: the profile and the card's money.
  const refreshProfile = () => Promise.all([profileResource.retry(), refreshWalletAmount()]);

  const avatarUrl =
    typeof session?.avatar_url === "string" && session.avatar_url.trim()
      ? session.avatar_url.trim()
      : isUserProfileResponse(profileResource.data) &&
          typeof profileResource.data.avatar_url === "string" &&
          profileResource.data.avatar_url.trim()
        ? profileResource.data.avatar_url.trim()
        : null;

  const hasSession = Boolean(session?.access_token);
  const lineMiniAppSignInSetup = (
    <LineMiniAppSignInSetupCard
      inLineMiniApp={detectLineMiniAppRuntime()}
      phone={resolveProfilePhone(session)}
    />
  );

  if (isProfileResourceBlocking(profileResource.status, hasSession)) {
    return (
      <CustomerAccountResourceState
        emptyBody={tc("Complete your profile setup to unlock account actions.")}
        emptyTitle={tc("No profile details yet")}
        resource={profileResource}
        resourceLabel="profile"
      />
    );
  }

  // Design guide (owner approved, 2026-10-08): the phone Profile is the drawn page.
  if (!isDesktop && isDesignMixOn("guideProfile")) {
    const guideItems: GuideProfileItem[] = [
      ...filterHiddenProfileMenuItems(profileHubSubNavItems, chrome.features, access),
      ...filterHiddenProfileMenuItems(profileMenuItems, chrome.features, access),
    ].map((item) => ({
      beta: profileRowShowsBeta(item.href, chrome),
      external: "external" in item && item.external === true,
      href: item.href,
      label: item.label,
    }));
    if (isDesignMixOn("supportChat") && isSupportChatEnabled()) guideItems.push({ beta: true, external: false, href: "/wallet/support", label: "Chat with us" });
    if (isDesignMixOn("updatesHub") && isChatHubEnabled()) guideItems.push({ beta: true, external: false, href: "/wallet/updates", label: UPDATES_ROW_LABEL });
    // Owner, 2026-10-23: the widget's Customize page, phone-only and only where the widget exists.
    if (isHomeWidgetsEnabled()) guideItems.push({ beta: false, external: false, href: WIDGET_CUSTOMIZE_HREF, label: WIDGET_CUSTOMIZE_COPY.title });
    return (
      <AccountPageShell
        activeRouteId="profile"
        contentEdgeToEdge
        onRefresh={refreshProfile}
        overlay={
          logoutConfirmOpen ? (
            <LogoutConfirmCard onCancel={() => setLogoutConfirmOpen(false)} onConfirm={handleLogout} pending={logoutPending} />
          ) : null
        }
        showTitle={false}
        title={tc("Profile")}
      >
        <ProfileGuidePage
          identity={{
            amount: walletSummary.amount,
            currency: walletSummary.currency,
            maskedId: walletSummary.maskedId,
            name: walletSummary.username,
            userId: walletSummary.userId,
          }}
          items={guideItems}
          onLogout={() => setLogoutConfirmOpen(true)}
        />
      </AccountPageShell>
    );
  }

  return (
    <AccountPageShell
      activeRouteId="profile"
      onRefresh={refreshProfile}
      // Sibling of the ScrollView, not scroll content: RNW's ScrollView sets
      // transform: translateZ(0), which would anchor the dialog's position:fixed
      // overlay to the scroll content box (invisible until the user scrolls up).
      overlay={
        logoutConfirmOpen ? (
          <LogoutConfirmCard
            onCancel={() => setLogoutConfirmOpen(false)}
            onConfirm={handleLogout}
            pending={logoutPending}
          />
        ) : null
      }
      showProfileRail
      showTitle={false}
      title={tc("Profile")}
    >
      {isDesktop ? (
        <>
          {lineMiniAppSignInSetup}
          <ProfileInfoPanel
            profileResource={profileResource}
            session={session ?? {}}
          />
        </>
      ) : (
      <View style={styles.profileHubStack}>
        <AccountWalletHeroCard
          amount={walletSummary.amount}
          avatarUrl={avatarUrl}
          currency={walletSummary.currency}
          lastUpdated={walletSummary.lastUpdated}
          maskedId={walletSummary.maskedId}
          tier={walletSummary.tier}
          title={walletSummary.username}
          userId={walletSummary.userId}
        />
        {lineMiniAppSignInSetup}
        <View style={styles.profilePanelShell}>
          <ProfilePanelHeader
            onPress={() => setProfileSubNavOpen((open) => !open)}
            profileSubNavOpen={profileSubNavOpen}
          />
          {profileSubNavOpen ? (
            <View style={styles.profileSubNavGroup}>
              {filterHiddenProfileMenuItems(profileHubSubNavItems, chrome.features, access).map((item) => (
                <Link asChild href={item.href as never} key={item.href}>
                  <MotionPressable pressScale={0.98} style={styles.profileSubNavRow}>
                    <Text style={styles.profileSubNavText}>{tc(item.label)}</Text>
                    {profileRowShowsBeta(item.href, chrome) ? <FeatureBetaBadge /> : null}
                  </MotionPressable>
                </Link>
              ))}
            </View>
          ) : null}
          <View style={styles.profileNavGroup}>
            {filterHiddenProfileMenuItems(profileMenuItems, chrome.features, access)
              .filter((item) => item.label !== "Profile")
              .map((item) =>
                item.label === "Invite your Friends" ? (
                  <InviteFriendsRow
                    href={item.href}
                    key={item.label}
                    showBeta={profileRowShowsBeta(item.href, chrome)}
                  />
                ) : (
                  <ProfileNavRow
                    external={"external" in item && item.external === true}
                    href={item.href}
                    icon={getProfileMenuIcon(item.label)}
                    key={item.label}
                    label={item.label}
                    showBeta={profileRowShowsBeta(item.href, chrome)}
                  />
                )
              )}
            {/* Local design mix (designMix.ts): v2-only chat surfaces reachable from the legacy Profile. */}
            {isDesignMixOn("supportChat") && isSupportChatEnabled() ? (
              <ProfileNavRow
                external={false}
                href="/wallet/support"
                icon={getProfileMenuIcon("Chat with us")}
                label="Chat with us"
                showBeta
              />
            ) : null}
            {isDesignMixOn("updatesHub") && isChatHubEnabled() ? (
              <ProfileNavRow
                external={false}
                href="/wallet/updates"
                icon={getProfileMenuIcon("Updates")}
                label={UPDATES_ROW_LABEL}
                showBeta
              />
            ) : null}
            {/* Phone-only: the widget's Customize page, where the widget exists (never web or a release lane). */}
            {isHomeWidgetsEnabled() ? (
              <ProfileNavRow
                external={false}
                href={WIDGET_CUSTOMIZE_HREF}
                icon={getProfileMenuIcon(WIDGET_CUSTOMIZE_COPY.title)}
                label={WIDGET_CUSTOMIZE_COPY.title}
              />
            ) : null}
            <MotionPressable
              accessibilityLabel={tc("Log Out")}
              accessibilityRole="button"
              onPress={() => setLogoutConfirmOpen(true)}
              pressScale={0.98}
              style={styles.logoutRow}
            >
              <LogOutIcon
                color={colors.primaryDark}
                size={24}
                strokeWidth={typography.iconStrokeWidth}
              />
              <Text style={styles.profileRowText}>{tc("Log Out")}</Text>
            </MotionPressable>
          </View>
        </View>
      </View>
      )}
    </AccountPageShell>
  );
}

function ProfilePanelHeader({
  onPress,
  profileSubNavOpen,
}: {
  onPress: () => void;
  profileSubNavOpen: boolean;
}) {
  const styles = useThemedStyles(createProfileScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  return (
    <MotionPressable
      {...({ "aria-expanded": profileSubNavOpen } as { "aria-expanded": boolean })}
      accessibilityRole="button"
      accessibilityState={{ expanded: profileSubNavOpen }}
      onPress={onPress}
      pressScale={0.98}
      style={styles.profilePanelHeader}
    >
      <View style={styles.profilePanelHeaderIconRing}>
        <ProfileIcon color={colors.white} size={24} strokeWidth={typography.iconStrokeWidth} />
      </View>
      <Text style={styles.profilePanelTitle}>{tc("Profile")}</Text>
      {profileSubNavOpen ? (
        <ChevronUpIcon color={colors.white} size={22} strokeWidth={typography.iconStrokeWidth} />
      ) : (
        <ChevronDownIcon color={colors.white} size={22} strokeWidth={typography.iconStrokeWidth} />
      )}
    </MotionPressable>
  );
}

function InviteFriendsRow({ href, showBeta = false }: { href: string; showBeta?: boolean }) {
  const styles = useThemedStyles(createProfileScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const router = useRouter();
  const toast = useToast();
  const [rowHovered, setRowHovered] = useState(false);
  /*
   * The real number of people invited. `Invited : 2` was a hardcoded literal, so every
   * member saw 2 — and it was absent from the catalog, so Thai members saw English too.
   * Counted by PERSON: a reversal is a second record for a referral that already has an add.
   */
  const referralResource = useCustomerAccountResource({
    fixtureData: [] as ReferralPointRecord[],
    resourceId: "referral",
  });
  const invitedCount =
    referralResource.status === "ready" && isReferralPointList(referralResource.data)
      ? countReferralInvites(referralResource.data)
      : referralResource.status === "empty"
        ? 0
        : null;

  const { inviteUrl } = useReferralInviteLink();

  const handleCopyLink = () => {
    void copyInviteLink(inviteUrl).then((copied) => {
      // Confirm the copy with a transient toast, reusing the existing translated
      // catalog string (key walletTransactionsCopied) so Thai resolves too.
      if (!copied) return;
      toast.show(tc("Copied to clipboard"));
      playHaptic("valueCopied");
    });
  };

  return (
    <View style={[styles.inviteRow, rowHovered ? styles.inviteRowHovered : null]}>
      {/* Stacked (founder call 2026-08-14, option C): the destination is the whole top row
          and Copy Link sits beneath it at full width, so the two controls never share a line
          and neither has to be guessed at. */}
      <MotionPressable
        accessibilityLabel={tc("Open referral page")}
        accessibilityRole="button"
        hoverLift={false}
        onHoverIn={() => setRowHovered(true)}
        onHoverOut={() => setRowHovered(false)}
        onPress={() => router.push(href as never)}
        pressScale={0.98}
        style={styles.inviteLinkRow}
      >
        <InviteIcon color={colors.primaryDark} size={24} strokeWidth={typography.iconStrokeWidth} />
        <View style={styles.inviteCopy}>
          <View style={{ alignItems: "center", flexDirection: "row", flex: 1, gap: 0 }}>
            <Text numberOfLines={2} style={styles.inviteTitle}>
              {tc("Invite your Friends")}
            </Text>
            {showBeta ? <FeatureBetaBadge /> : null}
          </View>
          {/* Only once the count is REAL. Rendering it early would show a default number,
              which is the same defect this replaced wearing a new costume. */}
          {invitedCount !== null ? (
            <Text style={styles.inviteSubtitle}>
              {tc("Invited : {count}").replace("{count}", String(invitedCount))}
            </Text>
          ) : null}
        </View>
        {/* The affordance the row was missing: its neighbours are plain rows, so this is
            what separates "goes somewhere" from "is a poster". */}
        <ChevronRightIcon
          color={colors.primaryDark}
          size={18}
          strokeWidth={typography.iconStrokeWidth}
        />
      </MotionPressable>
      <MotionPressable
        accessibilityRole="button"
        hoverLift={false}
        onHoverIn={() => setRowHovered(true)}
        onHoverOut={() => setRowHovered(false)}
        onPress={handleCopyLink}
        pressScale={0.98}
        style={styles.inviteCopyButtonWide}
      >
        <Text style={styles.copyButtonText}>{tc("Copy Link")}</Text>
        <View style={styles.copyButtonIcon}>
          <CopyIcon color={colors.onPrimary} size={16} strokeWidth={typography.iconStrokeWidth} />
        </View>
      </MotionPressable>
    </View>
  );
}

function copyInviteLink(inviteUrl: string): Promise<boolean> {
  // The member's own invite link, the one attribution credits. This copied the
  // design file's demo link (…/ref/mock-user-001) for everyone, so a friend who
  // joined through it credited nobody. No link yet: nothing is copied or claimed.
  if (!inviteUrl) return Promise.resolve(false);
  return copyToClipboard(inviteUrl);
}

function ProfileNavRow({
  external = false,
  href,
  icon: Icon,
  label,
  showBeta = false,
}: {
  external?: boolean;
  href: string;
  icon: ProfileMenuIcon;
  label: string;
  showBeta?: boolean;
}) {
  const styles = useThemedStyles(createProfileScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  return (
    <Link
      asChild
      href={href as never}
      rel={external ? "noopener noreferrer" : undefined}
      target={external ? "_blank" : undefined}
    >
      <MotionPressable pressScale={0.98} style={styles.profileRow}>
        <Icon color={colors.primaryDark} size={24} strokeWidth={typography.iconStrokeWidth} />
        <Text style={styles.profileRowText}>{tc(label)}</Text>
        {showBeta ? <FeatureBetaBadge /> : null}
        {external ? (
          <ExternalLinkIcon
            color={colors.primaryDark}
            size={16}
            strokeWidth={typography.iconStrokeWidth}
          />
        ) : null}
      </MotionPressable>
    </Link>
  );
}

function getSessionWalletSummary(session: ReturnType<typeof useMobileSessionSnapshot>) {
  const sessionId = typeof session?._id === "string" && session._id ? session._id : null;

  return {
    ...webProfileWalletSummary,
    // Live sessions must never leak fixture identity strings — the resolvers
    // fall back to masked session data in backend mode (fixtures keep parity).
    lastUpdated: resolveProfileLastUpdated(),
    maskedId: resolveProfileMaskedId(session ?? null),
    userId: sessionId ?? webProfileWalletSummary.userId,
    username: resolveProfileDisplayName(session ?? null),
    tier: readMembershipTier(session?.membership_tier) ?? "",
  };
}

function createProfileScreenStyles(colors: ThemeColors) {
  return StyleSheet.create({
  profileHubStack: {
    gap: spacing.md,
    width: "100%",
  },
  profilePanelShell: {
    backgroundColor: "transparent",
    borderWidth: 0,
    gap: 12,
    width: "100%",
  },
  profilePanelHeader: {
    alignItems: "center",
    backgroundColor: colors.primary,
    borderRadius: 16,
    flexDirection: "row",
    gap: 16,
    maxHeight: 52,
    minHeight: 52,
    paddingHorizontal: 16,
  },
  profilePanelHeaderIconRing: {
    alignItems: "center",
    borderWidth: 0,
    height: 24,
    justifyContent: "center",
    width: 24,
  },
  profilePanelTitle: {
    color: colors.white,
    flex: 1,
    fontFamily: typography.family,
    fontSize: 17,
    fontWeight: "500",
  },
  profileSubNavGroup: {
    gap: 8,
    paddingLeft: 12,
  },
  profileSubNavRow: {
    alignItems: "center",
    borderRadius: 12,
    flexDirection: "row",
    minHeight: 44,
    paddingHorizontal: 12,
  },
  profileSubNavText: {
    color: colors.ink,
    flex: 1,
    fontFamily: typography.family,
    fontSize: 15,
    fontWeight: typography.bodyWeight,
  },
  profileNavGroup: {
    gap: 12,
  },
  profileRow: {
    alignItems: "center",
    borderRadius: 16,
    flexDirection: "row",
    gap: 16,
    maxHeight: 52,
    minHeight: 52,
    paddingHorizontal: 16,
  },
  profileRowText: {
    color: colors.ink,
    flex: 1,
    fontFamily: typography.family,
    fontSize: 17,
    fontWeight: typography.bodyWeight,
  },
  inviteRow: {
    backgroundColor: pickThemed(colors, "#DCEBFF", colors.primarySoft),
    borderRadius: 18,
    gap: 10,
    minHeight: 64,
    overflow: "hidden",
    paddingHorizontal: 16,
    paddingVertical: 12,
    width: "100%",
  },
  inviteRowHovered: {
    backgroundColor: pickThemed(colors, "#C8DFFB", "#0A3329"),
  },
  inviteLinkRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 12,
    minHeight: 52,
    minWidth: 0,
    width: "100%",
  },
  /* Full width beneath the destination, at a real 40pt target rather than the 24pt pill
     that needed a hitSlop to be tappable at all. */
  inviteCopyButtonWide: {
    alignItems: "center",
    backgroundColor: colors.primary,
    borderRadius: radii.chip,
    flexDirection: "row",
    gap: spacing.xs,
    justifyContent: "center",
    /* A real 44 rather than the old 24pt pill propped up by a hitSlop — the button is
       full width now, so there is no reason for its tap target to be a fiction. */
    minHeight: 44,
    paddingHorizontal: 14,
    width: "100%",
  },
  inviteCardLinkArea: {
    alignItems: "center",
    backgroundColor: "transparent",
    flex: 1,
    flexDirection: "row",
    gap: 16,
    minHeight: 52,
    minWidth: 0,
  },
  inviteCopy: {
    flex: 1,
    gap: 2,
    minWidth: 0,
  },
  inviteTitle: {
    color: colors.ink,
    fontFamily: typography.family,
    fontSize: 17,
    fontWeight: typography.labelWeight,
    lineHeight: 20,
  },
  inviteSubtitle: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: typography.caption,
    lineHeight: 16,
  },
  copyButton: {
    alignItems: "center",
    backgroundColor: colors.primary,
    borderRadius: radii.chip,
    flexDirection: "row",
    flexShrink: 0,
    gap: spacing.xs,
    height: 32,
    justifyContent: "center",
    paddingHorizontal: 14,
  },
  copyButtonText: {
    color: colors.onPrimary,
    fontFamily: typography.family,
    fontSize: typography.caption,
    fontWeight: typography.labelWeight,
    lineHeight: typography.captionLineHeight,
  },
  copyButtonIcon: {
    alignItems: "center",
    height: 14,
    justifyContent: "center",
    width: 14,
  },
  logoutRow: {
    alignItems: "center",
    borderRadius: 16,
    flexDirection: "row",
    gap: 16,
    maxHeight: 52,
    minHeight: 52,
    paddingHorizontal: 16,
  },
});
}
