import * as Application from "expo-application";
import Constants from "expo-constants";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useRef, useState, type ReactNode } from "react";
import {
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import Animated from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { CustomerAccountResourceState } from "@mobile/account/CustomerAccountResourceState";
import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import { detectLineMiniAppRuntime } from "@mobile/account/lineAppSignInCompleteness";
import {
  resolveProfileDisplayName,
  resolveProfileEmail,
  resolveProfileInitials,
  resolveProfileMaskedId,
  resolveProfilePhone,
  resolveProfileUserId,
} from "@mobile/account/profileIdentity";
import { isProfileResourceBlocking, isUserProfileResponse } from "@mobile/api/profileTypes";
import { countReferralInvites } from "@mobile/api/referralMapper";
import { isReferralPointList } from "@mobile/api/referralTypes";
import { useMobileLogout } from "@mobile/auth/useMobileLogout";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { useGoGoPassChromeAnswer } from "@mobile/billing/useGoGoPassChromeAnswer";
import { resolveSupportChatEntryEnabled } from "@mobile/chat/supportChatLinks";
import {
  bottomNavScrollProps,
  resolveBottomNavReselectAction,
} from "@mobile/components/bottomNavScrollCollapse";
import { LinearGradientFill } from "@mobile/components/GradientFill";
import { LineMiniAppSignInSetupCard } from "@mobile/components/LineMiniAppSignInSetupCard";
import { LogoutConfirmCard } from "@mobile/components/LogoutConfirmCard";
import { openExternalUrl } from "@mobile/components/openExternalUrl";
import { useSessionEntrance } from "@mobile/components/v2/useSessionEntrance";
import {
  filterHiddenProfileMenuItems,
  isGoGoPassEnabled,
  isSupportChatEnabled,
} from "@mobile/config/featureFlags";
import {
  getToastBottomClearance,
  profileHubSubNavItems,
  webProfileWalletSummary,
} from "@mobile/design/webDesignParity";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useSyncProfileSessionFields } from "@mobile/hooks/useSyncProfileSessionFields";
import { useActiveLocale, useCopy } from "@mobile/i18n/useCopy";
import { useLegalProfileMenuItems } from "@mobile/legal/legalNavigation";
import { isGoGoPassSubscriber, readMembershipTier } from "@mobile/lib/membershipTier";
import { profileRowShowsBeta, useSessionAppChrome } from "@mobile/navigation/appChrome";
import type { BottomNavRouteId } from "@mobile/navigation/bottomNavActiveRoute";
import {
  useHostedActiveTabPress,
  useSuppressHostedBottomNav,
} from "@mobile/navigation/bottomNavHost";
import { withoutGoGoPassInLineMiniApp } from "@mobile/navigation/customerServiceRegistry";
import { useProductAccessMe } from "@mobile/productAccess";
import {
  HowYouEarnSheet,
  trackHowCashbackWorksReplay,
} from "@mobile/screens/v2/home/GuestWelcomeCards";
import { Text } from "@mobile/theme/AppText";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2HeroGradient, v2Space, v2Surfaces } from "@mobile/theme/v2Tokens";

import { MeCashbackStrip } from "./MeCashbackStrip";
import { MeGoGoPassCard } from "./MeGoGoPassCard";
import { MeIdentityCard } from "./MeIdentityCard";
import { MeQuickTiles } from "./MeQuickTiles";
import { MeManageAccountGroup, MeSettingsGroups } from "./MeSettingsGroups";
import {
  ME_LOCALE_ENDONYMS,
  ME_V2_FIXED_DESTINATIONS,
  isMeGoGoPassCardNavigable,
  resolveMeGoGoPassTarget,
  resolveMeGoGoPassView,
  resolveMeSecondaryIdentity,
  resolveMeV2Menu,
  toGoGoPassClientPlatform,
  type MeV2Row,
} from "./meV2Model";
import { useMeGoGoPassStatus } from "./useMeGoGoPassStatus";

const WASH_HEIGHT = 220;

function resolveAppVersion(): string | null {
  const version = Application.nativeApplicationVersion || Constants.expoConfig?.version || null;
  if (!version) return null;
  const build = Application.nativeBuildVersion || null;
  return build ? `${version} (${build})` : version;
}

/** First-load rise, once per app session per block (Gojek does not replay on refocus). */
function Rise({ children, id, index }: { children: ReactNode; id: string; index: number }) {
  const { style } = useSessionEntrance(`me-v2:${id}`, index, "rise");
  return <Animated.View style={style}>{children}</Animated.View>;
}

/*
 * v2 "Me" tab (Gojek-pattern profile). Mounted by app/(tabs)/profile.tsx only
 * when useCustomerShellVariant() === "v2"; legacy mobile and desktop keep
 * CustomerProfileScreen untouched.
 *
 * Every destination comes from the legacy hub's own lists and filters
 * (profileHubSubNavItems + useLegalProfileMenuItems, through
 * filterHiddenProfileMenuItems and the same "Profile" exclusion), re-laid out
 * by resolveMeV2Menu — FE-080: nothing reachable today becomes unreachable.
 * Logout keeps the shared confirm card + useMobileLogout; deletion keeps its
 * existing route.
 */
export function CustomerMeV2Screen() {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const tc = useCopy();
  const locale = useActiveLocale();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const reducedMotion = useReducedMotion();
  const session = useMobileSessionSnapshot();
  const chrome = useSessionAppChrome();
  const access = useProductAccessMe();
  const legalMenuItems = useLegalProfileMenuItems();
  const { logout, pending: logoutPending } = useMobileLogout();
  const [logoutOpen, setLogoutOpen] = useState(false);
  // Welcome 2.0: Home's dismissible "How cashback works" card stays reachable
  // here, in Help & privacy (brief §4.2).
  const howCashbackWorksLive = chrome.features.welcome_v2 === "live";
  const [howCashbackWorksOpen, setHowCashbackWorksOpen] = useState(false);
  // Web and the LINE browser can leave Me with Back while the dialog is open,
  // and the tab navigator keeps Me mounted. Close it on blur so the dock
  // suppression, which every tab shares, is always released.
  useFocusEffect(useCallback(() => () => setLogoutOpen(false), []));
  useSuppressHostedBottomNav(logoutOpen);

  const profileResource = useCustomerAccountResource({
    fixtureData: webProfileWalletSummary,
    resourceId: "profile",
  });
  useSyncProfileSessionFields(profileResource.data, profileResource.requestIdentity);

  // Money: backend responses only (fixtureData null), read by the strip.
  const wallet = useCustomerAccountResource<null, unknown>({
    fixtureData: null,
    resourceId: "wallet",
  });
  const transactions = useCustomerAccountResource<null, unknown>({
    fixtureData: null,
    resourceId: "walletTransactions",
  });

  // Same lists, same filters, same "Profile" exclusion as the legacy hub.
  // GoGoPass (row and card) is additionally withheld in the LINE MINI App.
  const inLineMiniApp = detectLineMiniAppRuntime();
  const subNavItems = filterHiddenProfileMenuItems(profileHubSubNavItems, chrome.features, access);
  const hubMenuItems = (items: readonly (typeof legalMenuItems)[number][]) =>
    withoutGoGoPassInLineMiniApp(
      items.filter((item) => item.label !== "Profile"),
      inLineMiniApp,
    );
  const offerMenuItems = hubMenuItems(
    filterHiddenProfileMenuItems(legalMenuItems, chrome.features, access),
  );
  // The market's app-chrome gate (rollback, country, cohort) hides the
  // GoGoPass OFFER. It never hides a paying member (brief section 10: "Paid
  // members keep their benefits"): while the build ships GoGoPass outside
  // LINE, the status is read whatever the chrome says, and a member keeps the
  // card (billing-issue warning included) and the GoGoPass row.
  const membershipOfferVisible = offerMenuItems.some(
    (item) => item.href === ME_V2_FIXED_DESTINATIONS.membership,
  );
  const gogopassReadable = isGoGoPassEnabled() && !inLineMiniApp;
  const gogopass = useMeGoGoPassStatus(gogopassReadable);
  // The promo and win-back sell, so like /membership they need the market's
  // real "live" answer, never the compiled default a failed cold-start fetch
  // settles the session chrome on.
  const gogopassChrome = useGoGoPassChromeAnswer(gogopassReadable);
  const gogopassOfferVisible =
    membershipOfferVisible && gogopassChrome.settled && gogopassChrome.gogopass === "live";
  const gogopassMember = gogopass.data?.enabled === true && gogopass.data.isActive === true;
  const menuItems =
    gogopassMember && !membershipOfferVisible
      ? hubMenuItems(
          filterHiddenProfileMenuItems(
            legalMenuItems,
            { ...chrome.features, gogopass: "live" },
            access,
          ),
        )
      : offerMenuItems;
  const inviteVisible = menuItems.some((item) => item.href === "/referral");

  const referral = useCustomerAccountResource<null, unknown>({
    enabled: inviteVisible,
    fixtureData: null,
    resourceId: "referral",
  });
  const invitedCount =
    referral.source === "backend" &&
    referral.status === "ready" &&
    isReferralPointList(referral.data)
      ? countReferralInvites(referral.data)
      : null;

  const gogopassView = resolveMeGoGoPassView({
    visible: gogopassReadable,
    offerVisible: gogopassOfferVisible,
    state: gogopass.state,
    data: gogopass.data,
    platform: toGoGoPassClientPlatform(Platform.OS),
    now: Date.now(),
  });
  const gogopassTarget = resolveMeGoGoPassTarget(gogopassView);
  const membershipCardNavigable = isMeGoGoPassCardNavigable(gogopassView);
  // "Help & chat" (in-app support chat, S13): this page is the v2 shell's own.
  const supportChatEnabled = resolveSupportChatEntryEnabled({
    shellVariant: "v2",
    flagEnabled: isSupportChatEnabled(),
    feature: chrome.features.support_chat,
  });
  const menu = resolveMeV2Menu({
    subNavItems,
    menuItems,
    membershipCardNavigable,
    supportChatEnabled,
  });

  // Pull-to-refresh and active-tab reselect share one in-flight guard. The
  // latest refetchers live in a ref so the tab handler registers once.
  const [refreshing, setRefreshing] = useState(false);
  const refreshingRef = useRef(false);
  const refetchAllRef = useRef<() => Promise<unknown>>(async () => undefined);
  refetchAllRef.current = () =>
    Promise.all([
      profileResource.retry(),
      wallet.retry(),
      transactions.retry(),
      referral.retry(),
      gogopass.refetch(),
    ]);
  const runRefresh = useCallback(async () => {
    if (refreshingRef.current) return;
    refreshingRef.current = true;
    setRefreshing(true);
    try {
      await refetchAllRef.current();
    } catch (error) {
      // Each block renders its own retry state; never an unhandled rejection.
      console.warn("[CustomerMeV2Screen] pull to reload failed", error);
    } finally {
      refreshingRef.current = false;
      setRefreshing(false);
    }
  }, []);

  const scrollRef = useRef<ScrollView | null>(null);
  const offsetRef = useRef(0);
  const handleScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const offsetY = event.nativeEvent?.contentOffset?.y ?? Number.NaN;
    if (Number.isFinite(offsetY)) offsetRef.current = offsetY;
    bottomNavScrollProps.onScroll(event);
  }, []);
  const handleActiveTabPress = useCallback(
    (routeId: BottomNavRouteId) => {
      if (routeId !== "profile") return;
      const action = resolveBottomNavReselectAction({
        canRefresh: true,
        offsetY: offsetRef.current,
        refreshing: refreshingRef.current,
      });
      if (action === "scroll-to-top") {
        scrollRef.current?.scrollTo({ animated: !reducedMotion, y: 0 });
        offsetRef.current = 0;
      } else if (action === "refresh") {
        void runRefresh();
      }
    },
    [reducedMotion, runRefresh],
  );
  useHostedActiveTabPress(handleActiveTabPress, "profile");

  const navigate = useCallback((href: string) => router.push(href as never), [router]);
  const openRow = useCallback(
    (row: MeV2Row) => (row.external ? openExternalUrl(row.href) : navigate(row.href)),
    [navigate],
  );
  const isBeta = useCallback((href: string) => profileRowShowsBeta(href, chrome), [chrome]);
  const openGoGoPass = () => {
    if (gogopassTarget?.kind === "external") openExternalUrl(gogopassTarget.url);
    else if (gogopassTarget) navigate(gogopassTarget.href);
  };

  const hasSession = Boolean(session?.access_token);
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

  const profile = isUserProfileResponse(profileResource.data) ? profileResource.data : null;
  const profileUsername = profile?.username?.trim() || null;
  const name = profileUsername || resolveProfileDisplayName(session) || tc("Profile");
  const initials = resolveProfileInitials(
    profileUsername ? { ...(session ?? {}), username: profileUsername } : session,
  );
  const avatarUrl =
    (typeof session?.avatar_url === "string" && session.avatar_url.trim()) ||
    profile?.avatar_url?.trim() ||
    null;
  const tier =
    readMembershipTier(profile?.membership_tier) ?? readMembershipTier(session?.membership_tier);
  const version = resolveAppVersion();

  return (
    <View style={[styles.root, { backgroundColor: surfaces.page }]} testID="me-v2-screen">
      <ScrollView
        alwaysBounceVertical
        contentContainerStyle={[
          styles.content,
          {
            paddingTop: insets.top + v2Space.sm,
            paddingBottom: getToastBottomClearance(insets.bottom) + v2Space.module,
          },
        ]}
        onScroll={handleScroll}
        ref={scrollRef}
        refreshControl={
          <RefreshControl
            onRefresh={() => void runRefresh()}
            refreshing={refreshing}
            tintColor={colors.primaryDark}
          />
        }
        scrollEventThrottle={bottomNavScrollProps.scrollEventThrottle}
        showsVerticalScrollIndicator={false}
      >
        <View
          accessibilityElementsHidden
          aria-hidden
          importantForAccessibility="no-hide-descendants"
          style={[styles.wash, { height: insets.top + WASH_HEIGHT, pointerEvents: "none" }]}
        >
          <LinearGradientFill direction="toBottom" stops={v2HeroGradient(colors)} />
        </View>
        <Rise id="title" index={0}>
          <Text accessibilityRole="header" style={[styles.title, { color: surfaces.inkStrong }]}>
            {tc("Me")}
          </Text>
        </Rise>
        <Rise id="identity" index={1}>
          <MeIdentityCard
            avatarUrl={avatarUrl}
            initials={initials}
            maskedId={resolveProfileMaskedId(session)}
            name={name}
            onEdit={() => navigate(ME_V2_FIXED_DESTINATIONS.editProfile)}
            secondary={resolveMeSecondaryIdentity({
              phone: resolveProfilePhone(session),
              email: resolveProfileEmail(session),
            })}
            subscriber={isGoGoPassEnabled() && isGoGoPassSubscriber(tier)}
            userId={resolveProfileUserId(session)}
          >
            <MeCashbackStrip
              onOpenWallet={() => navigate(ME_V2_FIXED_DESTINATIONS.wallet)}
              onWithdraw={() => navigate(ME_V2_FIXED_DESTINATIONS.withdraw)}
              transactions={transactions}
              wallet={wallet}
            />
          </MeIdentityCard>
        </Rise>
        <LineMiniAppSignInSetupCard
          inLineMiniApp={inLineMiniApp}
          phone={resolveProfilePhone(session)}
        />
        {gogopassView.kind !== "hidden" ? (
          <Rise id="gogopass" index={2}>
            <MeGoGoPassCard
              onOpen={openGoGoPass}
              onRetry={() => void gogopass.refetch()}
              view={gogopassView}
            />
          </Rise>
        ) : null}
        {menu.invite || menu.favorite ? (
          <Rise id="tiles" index={3}>
            <MeQuickTiles
              favorite={
                menu.favorite
                  ? { ...menu.favorite, showBeta: isBeta(menu.favorite.href) }
                  : null
              }
              invite={menu.invite ? { ...menu.invite, showBeta: isBeta(menu.invite.href) } : null}
              invitedCount={invitedCount}
              onNavigate={navigate}
            />
          </Rise>
        ) : null}
        <MeSettingsGroups
          groups={menu.groups}
          isBeta={isBeta}
          languageLabel={ME_LOCALE_ENDONYMS[locale] ?? ""}
          onOpen={openRow}
          onOpenHowCashbackWorks={
            howCashbackWorksLive
              ? () => {
                  trackHowCashbackWorksReplay();
                  setHowCashbackWorksOpen(true);
                }
              : undefined
          }
          wrap={(index, node) =>
            index < 2 ? (
              <Rise id={`group-${index}`} index={4 + index}>
                {node}
              </Rise>
            ) : (
              node
            )
          }
        />
        <MeManageAccountGroup
          onDeleteAccount={() => navigate(ME_V2_FIXED_DESTINATIONS.accountDeletion)}
          onLogOut={() => setLogoutOpen(true)}
        />
        {version ? (
          <Text style={[styles.footer, { color: colors.textSoft }]} testID="me-v2-version">
            {`GoGoCash · ${tc("Version {version}", { version })}`}
          </Text>
        ) : null}
      </ScrollView>
      {/* Sibling of the ScrollView, never inside it: RNW's ScrollView sets
          translateZ(0), which would anchor the dialog's fixed layer to the
          scroll content. The hosted dock stands down while it is open. */}
      {logoutOpen ? (
        <LogoutConfirmCard
          onCancel={() => setLogoutOpen(false)}
          onConfirm={() => void logout()}
          pending={logoutPending}
        />
      ) : null}
      <HowYouEarnSheet
        onClose={() => setHowCashbackWorksOpen(false)}
        visible={howCashbackWorksOpen}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  content: {
    paddingHorizontal: v2Space.gutter,
    gap: v2Space.md,
  },
  wash: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
  },
  title: {
    fontSize: 28,
    lineHeight: 36,
    fontWeight: "800",
    paddingTop: 4,
  },
  footer: {
    fontSize: 13,
    lineHeight: 18,
    textAlign: "center",
    marginTop: 8,
  },
});
