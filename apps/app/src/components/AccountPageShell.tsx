import { Link, useLocalSearchParams, usePathname } from "expo-router";
import {
  Banknote as BanknoteIcon,
  ChevronDown as ChevronDownIcon,
  ChevronUp as ChevronUpIcon,
  ExternalLink as ExternalLinkIcon,
  Hourglass as HourglassIcon,
  Info as InfoIcon,
  LogOut as LogOutIcon,
  WalletCards as WalletCardsIcon,
} from "@mobile/theme/icons";
import { Text } from "@mobile/theme/AppText";
import {
  useCallback,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import {
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { RefreshControl } from "@mobile/components/RefreshControl";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Path as SvgPath } from "react-native-svg";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { HideAmountsEye, MaskedAmountPair } from "@mobile/wallet/MaskedAmount";
import { LinearGradientFill } from "@mobile/components/GradientFill";
import { MaskedUserIdRow } from "@mobile/components/MaskedUserIdRow";
import { getProfileMenuIcon } from "@mobile/components/profileMenuIcons";
import { LogoutConfirmCard } from "@mobile/components/LogoutConfirmCard";
import { useCopy } from "@mobile/i18n/useCopy";
import { useMobileLogout } from "@mobile/auth/useMobileLogout";
import { normalizePathname } from "@mobile/auth/routeGuard";
import {
  buildFaqsSectionHref,
  isFaqsSubNavItemActive,
  isProfileMenuItemActive,
  isProfileSectionPath,
  isProfileSubNavItemActive,
  parseFaqsSectionParam,
  shouldAutoExpandFaqsSubNav,
  shouldAutoExpandProfileSubNav,
} from "@mobile/navigation/profileSectionNav";
import { customerFaqGroups } from "@mobile/design/faqCatalog";
import { GoGoPassAvatar } from "@mobile/components/GoGoPassAvatar";
import { ProfileAvatarImage } from "@mobile/components/ProfileAvatarImage";
import { GoGoPassBadge } from "@mobile/components/GoGoPassBadge";
import { CustomerDesktopFooter } from "@mobile/components/CustomerDesktopFooter";
import { CustomerMobileBottomNav } from "@mobile/components/CustomerMobileBottomNav";
import {
  useBottomNavHosted,
  useHostedActiveTabPress,
} from "@mobile/navigation/bottomNavHost";
import { useScreenFocused } from "@mobile/navigation/useScreenFocused";
import {
  bottomNavScrollProps,
  resolveBottomNavReselectAction,
} from "@mobile/components/bottomNavScrollCollapse";
import { filterHiddenProfileMenuItems } from "@mobile/config/featureFlags";
import { FeatureBetaBadge } from "@mobile/components/FeatureBetaBadge";
import {
  profileRowShowsBeta,
  resolveMarketLiveFeature,
  useSessionAppChrome,
} from "@mobile/navigation/appChrome";
import { useProductAccessMe } from "@mobile/productAccess";
import {
  getAccountShellFrameMetrics,
  getDesktopShellOffset,
  mobileShellLayout,
  profileHubSubNavItems,
  shouldShowProfileRail,
  webAccountPageSurface,
  webProfileWalletHeroSurface,
  webProfileWalletSummary,
  webWalletSummaryMetrics,
} from "@mobile/design/webDesignParity";
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { getThemeSurfaces, type ThemeSurfaces } from "@mobile/theme/themeSurfaces";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useUiFontFamilyVersion } from "@mobile/theme/uiFontFamily";
import { radii, shadows, spacing, typography } from "@mobile/theme/tokens";
import { useLegalProfileMenuItems } from "@mobile/legal/legalNavigation";
import { usePullToRefresh } from "@mobile/hooks/usePullToRefresh";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";

export type AccountRouteId = "wallet" | "quest" | "favorite" | "profile";
type WalletMetric = (typeof webWalletSummaryMetrics)[number];

export function AccountPageShell({
  activeRouteId,
  children,
  contentEdgeToEdge = false,
  onRefresh,
  overlay,
  refreshOnBand = false,
  stickyHeader,
  scrollRef,
  showProfileRail = false,
  showTitle = true,
  tabletContentMode = "capped",
  title,
}: {
  activeRouteId: AccountRouteId;
  children: ReactNode;
  /**
   * Drop the shell's content gutters so a child surface runs to the screen edges.
   *
   * Opt-IN: 24 screens mount this shell, and all but the caller expect the gutters —
   * a default of `true` would silently reflow every account page. NOTE this also
   * removes the bottom-nav clearance, so an opting-in screen owns that clearance
   * itself or its last rows sit under the nav (founder-accepted for /profile/info).
   */
  contentEdgeToEdge?: boolean;
  /** Refresh the data owned by this route. The shell keeps the native indicator controlled. */
  onRefresh?: () => Promise<unknown> | unknown;
  /**
   * The page paints a coloured band at its top and over its own overscroll
   * (Quest's green band). Opt-IN: the pull-to-refresh spinner is drawn white so
   * it shows on the band (every page's spinner already sits below the status
   * bar and above the content).
   */
  refreshOnBand?: boolean;
  /**
   * Full-screen layer (confirm dialogs, sheets) rendered as a SIBLING of the
   * ScrollView rather than inside it. react-native-web's ScrollView sets
   * `transform: translateZ(0)`, which makes it the containing block for any
   * `position: fixed` descendant — so an overlay passed as `children` anchors to
   * the scroll content box and lands off-screen for a scrolled user. Anything
   * that must cover the viewport belongs here, not in `children`.
   */
  overlay?: ReactNode;
  /**
   * Chrome pinned above the page scroller (filter bars, not dialogs).
   *
   * Opt-IN: ~45 screens mount this shell and expect their children to scroll
   * as one. A default node would pin chrome onto every account page.
   *
   * Sibling of the ScrollView, never a child of it. react-native-web's
   * ScrollView sets `transform: translateZ(0)`, which makes it the containing
   * block for any `position: fixed` / sticky descendant — the same trap the
   * overlay slot exists to dodge. Anything that must stay on screen while
   * the list moves belongs here, not in `children`.
   */
  stickyHeader?: ReactNode;
  /**
   * Handle on the page ScrollView the shell owns. A child that needs to move
   * the page — e.g. the wallet returning a paging shopper to the top of the
   * transaction list (#1420) — cannot reach it any other way on native, where
   * there is no DOM to scrollIntoView.
   */
  scrollRef?: RefObject<ScrollView | null>;
  showProfileRail?: boolean;
  showTitle?: boolean;
  /**
   * Tablet (768-1023px) content width strategy. "capped" (default) centers the
   * content within a tablet max-width so single-column screens don't stretch.
   * "fluid" keeps the full-bleed frame for screens whose content is sized from
   * the raw viewport width (e.g. Quest's grids).
   */
  tabletContentMode?: "capped" | "fluid";
  title: string;
}) {
  const styles = useAccountPageShellStyles();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const reducedMotion = useReducedMotion();
  const ownedScrollRef = useRef<ScrollView | null>(null);
  const effectiveScrollRef = scrollRef ?? ownedScrollRef;
  const scrollOffsetRef = useRef(0);
  // Owned here (not in DesktopProfileRail) so the confirm card can render in the
  // overlay slot below, outside the ScrollView. Only the boolean lives here —
  // useMobileLogout needs a QueryClientProvider, so it stays inside
  // DesktopRailLogoutConfirm, which mounts only once the user opens the dialog.
  const [railLogoutOpen, setRailLogoutOpen] = useState(false);
  const isDesktop = width >= mobileShellLayout.desktopBreakpoint;
  const pathname = normalizePathname(usePathname() ?? "/");
  // Desktop OR early medium rail on profile hubs. Desktop header stays gated
  // on desktopBreakpoint alone (CustomerDesktopRouteChrome).
  const showDesktopRail = shouldShowProfileRail({
    width,
    height,
    pathname,
    showProfileRail,
    isProfilePath: isProfileSectionPath,
  });
  const bottomNavHosted = useBottomNavHosted();
  // Backs the Quest/Profile TABS and half a dozen STACK routes, so it cannot
  // simply drop the dock — only the copy the (tabs) layout already renders.
  const showBottomNav = !isDesktop && !showDesktopRail;
  const renderOwnBottomNav = showBottomNav && !bottomNavHosted;
  const useDesktopHomepageFooter = isDesktop && !showDesktopRail;
  const useDesktopFullBleedChrome = isDesktop && (useDesktopHomepageFooter || showDesktopRail);
  // The rounded surface card wraps content whenever the rail shows, plus the
  // mobile hub screens (profile/wallet) that opt in via showProfileRail.
  const useProfileSurface = showDesktopRail || (!isDesktop && showProfileRail);
  const useRailRowLayout = showDesktopRail;
  // Profile rail pages AND Quest adopt the homepage/navbar shell width + gutter
  // so content left/right edges match Top Brands / header chrome. Other non-rail
  // account pages keep the legacy 1180/16 frame.
  const alignToHomepageShell = showDesktopRail || activeRouteId === "quest";
  const frameMetrics = getAccountShellFrameMetrics(width, {
    alignToNavbarShell: alignToHomepageShell,
    tabletFluid: tabletContentMode === "fluid",
  });
  // Rail and quest desktop pages use full-bleed scroll so the footer can break out to
  // the viewport edge; only mobile/tablet non-rail layouts keep the legacy padded frame.
  const desktopFooterHorizontalOffset = getDesktopShellOffset(width);

  // Route resources render their own retry/error state; the shared hook keeps a
  // rejected refresh from becoming an unhandled promise when native invokes this
  // callback or when a shopper reselects the active tab, and holds the spinner
  // until the route's data settles.
  const { onRefresh: handleRefresh, refreshing } = usePullToRefresh(
    () => onRefresh?.(),
  );

  const handleScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      const offsetY = event.nativeEvent?.contentOffset?.y ?? Number.NaN;
      if (Number.isFinite(offsetY)) {
        scrollOffsetRef.current = offsetY;
      }
      bottomNavScrollProps.onScroll(event);
    },
    [],
  );

  const handleActiveTabPress = useCallback(
    (routeId: string) => {
      if (routeId !== activeRouteId) {
        return;
      }

      const action = resolveBottomNavReselectAction({
        canRefresh: Boolean(onRefresh),
        offsetY: scrollOffsetRef.current,
        refreshing,
      });
      if (action === "scroll-to-top") {
        effectiveScrollRef.current?.scrollTo({
          animated: !reducedMotion,
          y: 0,
        });
        scrollOffsetRef.current = 0;
      } else if (action === "refresh") {
        void handleRefresh();
      }
    },
    [activeRouteId, effectiveScrollRef, handleRefresh, onRefresh, reducedMotion, refreshing],
  );
  // Registered on the hosted dock (the (tabs) layout's) while this tab is focused,
  // so a re-tap reaches this page and never a tab behind it.
  useHostedActiveTabPress(handleActiveTabPress, useScreenFocused());

  return (
    <View style={styles.viewport}>
      <View style={[styles.frame, useDesktopFullBleedChrome ? null : { maxWidth: frameMetrics.maxWidth }]}>
        {stickyHeader ? (
          <View style={styles.stickyHeader} testID="account-page-sticky-header">
            {stickyHeader}
          </View>
        ) : null}
        <ScrollView
          alwaysBounceVertical={Boolean(onRefresh)}
          style={stickyHeader ? styles.scrollFill : undefined}
          // Feeds scroll direction to the bottom nav so it shrinks to icons-only on
          // the way down. Harmless when the nav is hidden — nothing reads the value.
          onScroll={handleScroll}
          scrollEventThrottle={bottomNavScrollProps.scrollEventThrottle}
          contentContainerStyle={[
            styles.page,
            isDesktop ? null : styles.pageMinFill,
            useDesktopFullBleedChrome ? styles.pageDesktopFullBleed : null,
            {
              paddingBottom: contentEdgeToEdge
                ? 0
                : showBottomNav
                  ? mobileShellLayout.bottomNavClearance + 18
                  : 0,
              paddingHorizontal: contentEdgeToEdge
                ? 0
                : useDesktopFullBleedChrome
                  ? 0
                  : frameMetrics.paddingHorizontal,
              paddingTop: contentEdgeToEdge
                ? 0
                : Math.max(spacing.md, insets.top + spacing.md),
            },
          ]}
          ref={effectiveScrollRef}
          refreshControl={
            // Mounted at every width once the page can refresh. Adding or removing
            // it changes the scroller's tree on every platform, which would remount
            // the page at the desktop line, so desktop widths switch the pull off
            // instead (Android honours `enabled`; the web has no pull; iOS ignores
            // `enabled`, and no iOS window is that wide today).
            onRefresh ? (
              <RefreshControl
                enabled={!isDesktop}
                onRefresh={handleRefresh}
                // The scroller starts under the status bar on a phone: the spinner sits below it, not by the clock.
                progressViewOffset={insets.top}
                refreshing={refreshing}
                style={styles.refreshSpinner}
                tintColor={refreshOnBand ? colors.onPrimary : colors.primaryDark}
              />
            ) : undefined
          }
          showsVerticalScrollIndicator={false}
        >
          {/*
            One tree at every width: the desktop cap, the surface card and the rail
            come and go as styles on these three Views, never as different
            elements, so a fold, a rotation or a resized window keeps the page
            mounted with its state. A wrapper the layout does not use takes
            `display: contents`, so it adds no box and its child lays out as before.
          */}
          <View
            style={
              showDesktopRail
                ? [
                    styles.desktopContentCap,
                    {
                      maxWidth: frameMetrics.maxWidth,
                      paddingHorizontal: frameMetrics.paddingHorizontal,
                    },
                  ]
                : styles.layoutPassThrough
            }
          >
            <View
              style={
                useProfileSurface
                  ? [
                      styles.profileSurface,
                      useRailRowLayout
                        ? styles.profileSurfaceDesktop
                        : styles.profileSurfaceMobile,
                    ]
                  : styles.layoutPassThrough
              }
            >
              {showDesktopRail ? (
                <DesktopProfileRail onLogoutPress={() => setRailLogoutOpen(true)} />
              ) : null}
              <View
                style={
                  useProfileSurface
                    ? [
                        styles.profileContent,
                        useRailRowLayout
                          ? styles.profileContentDesktop
                          : [styles.profileContentMobile, styles.profileContentMobileInner],
                      ]
                    : [
                        styles.questContent,
                        // Let an edge-to-edge child grow into the `pageMinFill` height, so a
                        // page with little content still paints its surface to the bottom
                        // instead of stopping mid-screen over the page background.
                        contentEdgeToEdge ? styles.questContentFill : null,
                        useDesktopHomepageFooter
                          ? [
                              styles.questContentDesktopCap,
                              // Match homepage vertical rhythm (64 top) + horizontal shell gutters.
                              {
                                maxWidth: frameMetrics.maxWidth,
                                paddingHorizontal: frameMetrics.paddingHorizontal,
                                paddingTop: mobileShellLayout.desktopHomeTopGap,
                              },
                            ]
                          : null,
                      ]
                }
              >
                {useProfileSurface && showTitle ? (
                  <Text style={[styles.mobileTitle, useRailRowLayout ? styles.desktopSrTitle : null]}>
                    {title}
                  </Text>
                ) : null}
                {children}
              </View>
            </View>
          </View>
          {isDesktop ? (
            <View
              style={[
                styles.desktopHomepageFooterCap,
                { maxWidth: mobileShellLayout.desktopContentMaxWidth },
              ]}
            >
              <CustomerDesktopFooter
                horizontalPadding={desktopFooterHorizontalOffset}
                viewportWidth={width}
              />
            </View>
          ) : null}
        </ScrollView>
        {renderOwnBottomNav ? (
          <CustomerMobileBottomNav
            activeRouteId={activeRouteId}
            bottomInset={insets.bottom}
            onActiveTabPress={handleActiveTabPress}
          />
        ) : null}
        {/* Overlay layer: sibling of the ScrollView (never inside it) and last in
            DOM order so it paints above the bottom nav. */}
        {railLogoutOpen ? (
          <DesktopRailLogoutConfirm onCancel={() => setRailLogoutOpen(false)} />
        ) : null}
        {overlay}
      </View>
    </View>
  );
}

/**
 * Mounted only while the desktop rail's logout dialog is open, so `useMobileLogout`
 * (which needs a QueryClientProvider) is never called on a plain shell render.
 */
function DesktopRailLogoutConfirm({ onCancel }: { onCancel: () => void }) {
  const { logout, pending } = useMobileLogout();
  return <LogoutConfirmCard onCancel={onCancel} onConfirm={logout} pending={pending} />;
}

/**
 * Persistent desktop profile sidebar (web parity with `SubProfile`). Renders the
 * full menu, the "Profile" accordion sub-nav, external links (new tab), and Log
 * Out. Active state is derived from the current route via `usePathname`.
 */
function DesktopProfileRail({ onLogoutPress }: { onLogoutPress: () => void }) {
  const styles = useAccountPageShellStyles();
  const { colors } = useTheme();
  const tc = useCopy();
  const pathname = normalizePathname(usePathname() ?? "/");
  const [profileSubOpen, setProfileSubOpen] = useState(() => shouldAutoExpandProfileSubNav(pathname));
  const profileMenuItems = useLegalProfileMenuItems();
  const chrome = useSessionAppChrome();
  const access = useProductAccessMe();
  // FAQs accordion (same submenu pattern as Profile): one sub-item per FAQ
  // group, addressed by ?section=. Groups already carry the market's referral
  // gate, so no second filter pass here.
  const { section: faqsSectionParam } = useLocalSearchParams<{
    section?: string | string[];
  }>();
  const faqsSection = parseFaqsSectionParam(faqsSectionParam);
  const [faqsSubOpen, setFaqsSubOpen] = useState(() =>
    shouldAutoExpandFaqsSubNav(pathname),
  );
  const faqsGroups = customerFaqGroups({
    referralLive: resolveMarketLiveFeature(chrome.features.referral, true),
  });

  return (
    <View style={styles.desktopRail} testID="account-profile-rail">
      {filterHiddenProfileMenuItems(profileMenuItems, chrome.features, access).map((item) => {
        const isExternal = "external" in item && item.external === true;
        const active = isProfileMenuItemActive(item, pathname);
        const label = tc(item.label);
        const Icon = getProfileMenuIcon(item.label);
        const iconColor = active ? colors.white : colors.primaryDark;

        // "Profile" is an accordion that reveals the hub sub-nav.
        if (item.href === "/profile") {
          return (
            <View key={item.label} style={styles.railAccordion}>
              <MotionPressable
                accessibilityLabel={label}
                accessibilityRole="button"
                accessibilityState={{ expanded: profileSubOpen, selected: active }}
                onPress={() => setProfileSubOpen((open) => !open)}
                pressScale={0.98}
                style={StyleSheet.flatten([styles.railRow, active ? styles.railRowActive : null])}
              >
                <Icon color={iconColor} size={22} strokeWidth={typography.iconStrokeWidth} />
                <Text style={[styles.railLabel, active ? styles.railLabelActive : null]}>{label}</Text>
                {profileSubOpen ? (
                  <ChevronUpIcon color={iconColor} size={20} strokeWidth={typography.iconStrokeWidth} />
                ) : (
                  <ChevronDownIcon color={iconColor} size={20} strokeWidth={typography.iconStrokeWidth} />
                )}
              </MotionPressable>
              {profileSubOpen ? (
                <View style={styles.railSubNav}>
                  {filterHiddenProfileMenuItems(profileHubSubNavItems, chrome.features, access).map((sub) => {
                    const subActive = isProfileSubNavItemActive(pathname, sub.href);
                    return (
                      <Link asChild href={sub.href as never} key={sub.href}>
                        <MotionPressable
                          accessibilityLabel={tc(sub.label)}
                          accessibilityRole="button"
                          accessibilityState={{ selected: subActive }}
                          pressScale={0.98}
                          style={StyleSheet.flatten([
                            styles.railSubRow,
                            subActive ? styles.railSubRowActive : null,
                          ])}
                        >
                          <View style={{ alignItems: "center", flexDirection: "row", flex: 1 }}>
                            <Text style={[styles.railSubLabel, subActive ? styles.railSubLabelActive : null]}>
                              {tc(sub.label)}
                            </Text>
                            {profileRowShowsBeta(sub.href, chrome) ? <FeatureBetaBadge /> : null}
                          </View>
                        </MotionPressable>
                      </Link>
                    );
                  })}
                </View>
              ) : null}
            </View>
          );
        }

        // "FAQs" is an accordion that reveals one sub-item per FAQ group,
        // mirroring the Profile hub sub-nav above.
        if (item.href === "/faqs") {
          return (
            <View key={item.label} style={styles.railAccordion}>
              <MotionPressable
                accessibilityLabel={label}
                accessibilityRole="button"
                accessibilityState={{ expanded: faqsSubOpen, selected: active }}
                onPress={() => setFaqsSubOpen((open) => !open)}
                pressScale={0.98}
                style={StyleSheet.flatten([styles.railRow, active ? styles.railRowActive : null])}
              >
                <Icon color={iconColor} size={22} strokeWidth={typography.iconStrokeWidth} />
                <Text style={[styles.railLabel, active ? styles.railLabelActive : null]}>{label}</Text>
                {faqsSubOpen ? (
                  <ChevronUpIcon color={iconColor} size={20} strokeWidth={typography.iconStrokeWidth} />
                ) : (
                  <ChevronDownIcon color={iconColor} size={20} strokeWidth={typography.iconStrokeWidth} />
                )}
              </MotionPressable>
              {faqsSubOpen ? (
                <View style={styles.railSubNav}>
                  {faqsGroups.map((group) => {
                    const subHref = buildFaqsSectionHref(group.id);
                    const subActive = isFaqsSubNavItemActive(
                      pathname,
                      faqsSection,
                      subHref,
                    );
                    return (
                      <Link
                        asChild
                        href={{ pathname: "/faqs", params: { section: group.id } } as never}
                        key={group.id}
                      >
                        <MotionPressable
                          accessibilityLabel={tc(group.subLabel)}
                          accessibilityRole="button"
                          accessibilityState={{ selected: subActive }}
                          pressScale={0.98}
                          style={StyleSheet.flatten([
                            styles.railSubRow,
                            subActive ? styles.railSubRowActive : null,
                          ])}
                        >
                          <View style={{ alignItems: "center", flexDirection: "row", flex: 1 }}>
                            <Text style={[styles.railSubLabel, subActive ? styles.railSubLabelActive : null]}>
                              {tc(group.subLabel)}
                            </Text>
                          </View>
                        </MotionPressable>
                      </Link>
                    );
                  })}
                </View>
              ) : null}
            </View>
          );
        }

        // External destinations open in a new tab and are never "active".
        if (isExternal) {
          return (
            <Link
              asChild
              href={item.href as never}
              key={item.label}
              rel="noopener noreferrer"
              target="_blank"
            >
              <MotionPressable
                accessibilityLabel={label}
                accessibilityRole="link"
                pressScale={0.98}
                style={styles.railRow}
              >
                <Icon color={colors.primaryDark} size={22} strokeWidth={typography.iconStrokeWidth} />
                <Text style={styles.railLabel}>{label}</Text>
                <ExternalLinkIcon
                  color={colors.primaryDark}
                  size={16}
                  strokeWidth={typography.iconStrokeWidth}
                />
              </MotionPressable>
            </Link>
          );
        }

        return (
          <Link asChild href={item.href as never} key={item.label}>
            <MotionPressable
              accessibilityLabel={label}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              pressScale={0.98}
              style={StyleSheet.flatten([styles.railRow, active ? styles.railRowActive : null])}
            >
              <Icon color={iconColor} size={22} strokeWidth={typography.iconStrokeWidth} />
              <Text style={[styles.railLabel, active ? styles.railLabelActive : null]}>{label}</Text>
              {profileRowShowsBeta(item.href, chrome) ? <FeatureBetaBadge /> : null}
            </MotionPressable>
          </Link>
        );
      })}

      <MotionPressable
        accessibilityLabel={tc("Log Out")}
        accessibilityRole="button"
        onPress={onLogoutPress}
        pressScale={0.98}
        style={styles.railRow}
      >
        <LogOutIcon color={colors.primaryDark} size={22} strokeWidth={typography.iconStrokeWidth} />
        <Text style={styles.railLabel}>{tc("Log Out")}</Text>
      </MotionPressable>
      {/* The confirm card is NOT rendered here: the rail sits inside the ScrollView,
          whose translateZ(0) would trap the dialog's position:fixed. The shell renders
          it in the overlay slot instead. */}
    </View>
  );
}

// ENG.svg (owner reference, approved 2026-08-12): the frosted panel's exact
// masked outline — shoulders at y84.3, centre dip to y97.07, 19.63pt corner
// radii. Stretched (preserveAspectRatio="none") so the curve tracks the box.
// ENG.svg dip only: the panel is ONE uninterrupted gradient surface and the
// notch is this flat header-green intrusion drawn over its top edge — no
// gradient joint exists. Percentage Svg width still left a right-edge seam on
// native (2026-09-04); fade and dip take onLayout size instead.
/*
 * Widened from "0.327 84.297 352.452 12.769" so the dip is EXACTLY centred.
 *
 * The exported box left 112.974 units of gap to the dip's left shoulder and 113.427 to its
 * right — a fifth of a pixel once rendered, invisible but genuinely lopsided in the source.
 * Starting at 0 and running to 352.653 puts 113.301 on both sides, which is the same number
 * as the path's own left shoulder. The path is untouched.
 */
const WALLET_HERO_NOTCH_VIEWBOX = "0 84.297 352.653 12.769";
const WALLET_HERO_NOTCH_DIP_HEIGHT = 13;
/**
 * Mint-bezel inset shared by the green band and the frosted panel.
 *
 * The band already sat 14pt inside the card. The panel used to be full card
 * width, so its 20pt top corners landed in the bezel and read as shoulders
 * beside the band (iPhone screenshots 2026-08-25). Same inset on both keeps
 * the pocket overlap on the green, not on the frame.
 */
const WALLET_HERO_BEZEL_INSET = 14;
const WALLET_HERO_NOTCH_PATH =
  "M113.301 84.2969C122.012 84.2969 129.379 91.3678 137.188 95.231C139.562 96.4054 142.235 97.0654 145.063 97.0654H207.589C210.417 97.0654 213.091 96.4053 215.464 95.231C223.273 91.3678 230.64 84.2969 239.352 84.2969L113.301 84.2969Z";

/*
 * The approved frosted fade, on one surface — the notch dip is a flat green overlay, so
 * there is no second gradient to join.
 *
 * PAINTED WITH LinearGradientFill, NOT A CSS GRADIENT: this used to be a `backgroundImage`
 * string, which is a react-native-web property. React Native has no CSS gradients, so the
 * shipped iOS and Android app silently dropped it and rendered the flat fallback colour
 * instead. Then the Svg replacement used width/height "100%", which native does not always
 * resolve against the parent — founder screenshots 2026-09-04 showed a vertical seam on the
 * right of the pocket. Numeric onLayout size is the same contract as MobileTabletHomeHeader.
 *
 * Light, owner call 2026-08-12 ("Option B · mint bezel"): the fade stops in mint
 * so the card does not dissolve into the page.
 *
 * Dark, night pocket 2026-09-09: charcoal/green ground, no white stop — the old
 * fade ended on the light page grey and read as a flashlight on Dark.
 */
const WALLET_HERO_PANEL_STOPS = {
  dark: [
    ["0", "#1C3D32"],
    ["0.22", "#1A2E28"],
    ["0.55", "#1C2A25"],
    ["1", "#1A1F1D"],
  ],
  light: [
    ["0", "#A9DBC6"],
    ["0.18", "#CFE9DE"],
    ["0.55", "#E4F1EA"],
    ["1", "#EDF6F1"],
  ],
} as const;

/** The panel's fade, painted behind its content. */
function WalletHeroPanelFade({
  isDark,
  size,
}: {
  isDark: boolean;
  size: { height: number; width: number };
}) {
  return (
    <LinearGradientFill
      direction="toBottom"
      size={size}
      stops={WALLET_HERO_PANEL_STOPS[isDark ? "dark" : "light"]}
    />
  );
}

const COMPACT_WALLET_HERO_MAX_WIDTH = 560;
const COMPACT_WALLET_AVATAR_SIZE = 52;
const DESKTOP_WALLET_AVATAR_SIZE = 64;

export function AccountWalletHeroCard({
  amount = "0.00",
  avatarUrl,
  currency = "USD",
  lastUpdated = null,
  maskedId = "****",
  tier,
  title = "USER",
  userId = webProfileWalletSummary.userId,
}: {
  amount?: string;
  avatarUrl?: string | null;
  currency?: string;
  lastUpdated?: string | null;
  maskedId?: string;
  tier?: string;
  title?: string;
  userId?: string;
}) {
  const styles = useAccountPageShellStyles();
  const { colors } = useTheme();
  const tc = useCopy();
  const { width } = useWindowDimensions();
  const isCompact = width < COMPACT_WALLET_HERO_MAX_WIDTH;
  const avatarSize = isCompact ? COMPACT_WALLET_AVATAR_SIZE : DESKTOP_WALLET_AVATAR_SIZE;
  const [panelSize, setPanelSize] = useState<{ height: number; width: number } | null>(
    null,
  );

  return (
    <View style={styles.walletHeroCard} testID="account-wallet-hero">
      <View style={styles.walletHeroTopBand}>
        <GoGoPassAvatar size={avatarSize} tier={tier}>
          <ProfileAvatarImage
            accessibilityLabel={tc("Profile avatar")}
            avatarUrl={avatarUrl}
            size={avatarSize}
            style={[styles.walletAvatar, { height: avatarSize, width: avatarSize }]}
          />
        </GoGoPassAvatar>
        <View style={styles.walletHeroUser}>
          <View style={styles.walletHeroNameRow}>
            <GoGoPassBadge tier={tier} />
            <Text
              numberOfLines={2}
              style={[styles.walletHeroName, isCompact ? styles.walletHeroNameCompact : null]}
            >
              {title}
            </Text>
          </View>
          <MaskedUserIdRow
            iconColor="#83F2D6"
            maskedId={maskedId}
            rowStyle={styles.walletHeroIdRow}
            showReveal={false}
            textStyle={styles.walletHeroId}
            userId={userId}
          />
        </View>
      </View>
      <View style={styles.walletHeroPanel}>
        <View
          onLayout={(event) => {
            const { height, width: panelWidth } = event.nativeEvent.layout;
            if (panelWidth <= 0 || height <= 0) {
              return;
            }
            setPanelSize((prev) =>
              prev && prev.width === panelWidth && prev.height === height
                ? prev
                : { height, width: panelWidth },
            );
          }}
          style={styles.walletHeroPanelBody}
        >
          {/* Behind the notch on purpose: the dip is drawn over the panel's top edge, so a
              fade painted after it would cover the dip. */}
          {panelSize ? (
            <WalletHeroPanelFade isDark={colors.isDark} size={panelSize} />
          ) : null}
          {panelSize ? (
            <Svg
              height={WALLET_HERO_NOTCH_DIP_HEIGHT}
              preserveAspectRatio="none"
              style={styles.walletHeroNotchDip}
              viewBox={WALLET_HERO_NOTCH_VIEWBOX}
              width={panelSize.width}
            >
              <SvgPath
                d={WALLET_HERO_NOTCH_PATH}
                fill={webProfileWalletHeroSurface.headerColor}
              />
            </Svg>
          ) : null}
        <View style={styles.walletKickerRow}>
          <Text style={styles.walletKicker}>{tc("Total Cashback Available")}</Text>
          <HideAmountsEye />
        </View>
        <View style={styles.walletAmountRow}>
          <MaskedAmountPair
            amount={amount}
            amountStyle={[styles.walletAmount, isCompact ? styles.walletAmountCompact : null]}
            currency={currency}
            currencyStyle={styles.walletCurrency}
          />
        </View>
        {lastUpdated ? <Text style={styles.walletUpdated}>{lastUpdated}</Text> : null}
        <Link asChild href="/withdraw">
          <MotionPressable pressScale={0.98} style={styles.walletWithdrawButton}>
            <Text style={styles.walletWithdrawText}>{tc("Withdraw")}</Text>
            <BanknoteIcon
              color={colors.onPrimary}
              size={16}
              strokeWidth={typography.iconStrokeWidth}
            />
          </MotionPressable>
        </Link>
        </View>
      </View>
    </View>
  );
}

export function CashbackSummaryBreakdown() {
  const styles = useAccountPageShellStyles();
  const { colors } = useTheme();
  return (
    <View style={styles.cashbackSummaryCard}>
      <View style={styles.cashbackSummaryHeader}>
        <View style={styles.cashbackSummaryCopy}>
          <Text style={styles.cashbackSummaryTitle}>Cashback Summary</Text>
          <Text style={styles.cashbackSummarySubtitle}>
            A simple snapshot of your rewards — what we track, what is confirming, and what you have
            already received.
          </Text>
        </View>
        <View style={styles.cashbackHelpIcon}>
          <InfoIcon color={colors.muted} size={22} strokeWidth={typography.iconStrokeWidth} />
        </View>
      </View>
      <View style={styles.metricStack}>
        {webWalletSummaryMetrics.map((metric, index) => (
          <CashbackMetricTile key={metric.label} metric={metric} primary={index === 0} />
        ))}
      </View>
    </View>
  );
}

function CashbackMetricTile({ metric, primary }: { metric: WalletMetric; primary?: boolean }) {
  const styles = useAccountPageShellStyles();
  const { colors } = useTheme();
  const Icon = primary
    ? WalletCardsIcon
    : metric.label === "Withdrawable — GoGoCash" ||
        metric.label === "Withdrawable — MyCashback"
      ? HourglassIcon
      : BanknoteIcon;

  return (
    <View style={[styles.metricTile, primary ? styles.metricTilePrimary : null]}>
      <View style={styles.metricIcon}>
        <Icon color={colors.primaryDark} size={20} strokeWidth={typography.iconStrokeWidth} />
      </View>
      <View style={styles.metricCopy}>
        <Text style={styles.metricTitle}>{metric.label}</Text>
        <Text style={styles.metricHint}>{metric.hint}</Text>
      </View>
      <View style={styles.metricAmountWrap}>
        <Text style={styles.metricAmount}>{metric.amount}</Text>
        <Text style={styles.metricCurrency}>{metric.currency}</Text>
      </View>
    </View>
  );
}

function useAccountPageShellStyles() {
  const { colors, resolved } = useTheme();
  const fontVersion = useUiFontFamilyVersion();
  return useMemo(
    () => createAccountPageShellStyles(colors, getThemeSurfaces(colors, resolved)),
    [colors, fontVersion, resolved],
  );
}

export function createAccountPageShellStyles(colors: ThemeColors, surfaces: ThemeSurfaces) {
  return StyleSheet.create({
  viewport: {
    alignItems: "center",
    backgroundColor: colors.background,
    flex: 1,
  },
  frame: {
    backgroundColor: colors.background,
    flex: 1,
    position: "relative",
    width: "100%",
  },
  stickyHeader: {
    flexShrink: 0,
    width: "100%",
    zIndex: 2,
  },
  scrollFill: {
    flex: 1,
  },
  page: {},
  /**
   * iOS draws the spinner by its layer's zPosition; once it is offset below the
   * status bar the page would cover it, so 1 keeps it on top (also over Quest's
   * band painted into the overscroll).
   */
  refreshSpinner: {
    zIndex: 1,
  },
  pageMinFill: {
    minHeight: "100%",
  },
  pageDesktopFullBleed: {
    paddingHorizontal: 0,
  },
  /**
   * A shell wrapper this layout does not use: no box of its own, so its child
   * lays out in the wrapper's parent (RN 0.77+ and the web both support it).
   * Keeping the wrapper in the tree is what keeps the page mounted.
   */
  layoutPassThrough: {
    display: "contents",
  },
  desktopContentCap: {
    alignSelf: "center",
    flexGrow: 0,
    // Shared desktop page rhythm: clear the sticky header, separate sections.
    gap: mobileShellLayout.desktopPageSectionGap,
    paddingTop: mobileShellLayout.desktopPageTopGap,
    width: "100%",
  },
  profileSurface: {
    borderColor: colors.border,
    borderRadius: webAccountPageSurface.cardRadius,
    borderWidth: 1,
    flexDirection: "row",
    overflow: "hidden",
    width: "100%",
  },
  profileSurfaceMobile: {
    /*
     * Flat, founder call 2026-09-13. This is the shell's answer to the frame's
     * content sheet, and that sheet is raised by its 34pt radius against the
     * page wash with no shadow at all. The two now agree: the surface is the
     * ground, and only what sits ON it lifts — which keeps every rung of the
     * elevation ladder spent on content rather than on the page itself.
     *
     * It was a hand-typed `"0 4px 10px rgba(0, 0, 0, 0.1)"`, then
     * `elevationCss(colors, "raised")` once #2673 found that literal was the
     * `raised` level spelled out. The depth is gone rather than re-tokenised.
     */
    backgroundColor: surfaces.profileSurfaceMobile,
    padding: 8,
  },
  profileSurfaceDesktop: {
    backgroundColor: colors.card,
    boxShadow: shadows.cardCss,
  },
  desktopRail: {
    borderColor: colors.border,
    borderRightWidth: 1,
    gap: spacing.sm,
    padding: spacing.lg,
    width: webAccountPageSurface.railWidth,
  },
  railRow: {
    alignItems: "center",
    borderRadius: radii.md,
    flexDirection: "row",
    gap: spacing.md,
    minHeight: 52,
    paddingHorizontal: spacing.md,
  },
  railRowActive: {
    backgroundColor: colors.primary,
  },
  railLabel: {
    color: colors.ink,
    flex: 1,
    fontFamily: typography.family,
    // Web parity: SubProfile menu rows use `text-base` (16px) + leading-normal.
    fontSize: 17,
    fontWeight: typography.bodyWeight,
    lineHeight: 24,
  },
  railLabelActive: {
    // Selected rail item: white text on the green pill, but normal weight (not bold) —
    // inherits railLabel's typography.bodyWeight.
    color: colors.onPrimary,
  },
  railAccordion: {
    gap: spacing.sm,
  },
  railSubNav: {
    gap: spacing.xs,
    paddingLeft: spacing.lg,
  },
  railSubRow: {
    alignItems: "center",
    borderRadius: radii.md,
    flexDirection: "row",
    minHeight: 44,
    paddingHorizontal: spacing.md,
  },
  railSubRowActive: {
    backgroundColor: colors.primary,
  },
  railSubLabel: {
    color: colors.ink,
    flex: 1,
    fontFamily: typography.family,
    // Web parity: SubProfile accordion sub-items use `text-sm` (14px).
    fontSize: typography.label,
    fontWeight: typography.bodyWeight,
    lineHeight: 20,
  },
  railSubLabelActive: {
    // Selected sub-nav item: white text, normal weight (not bold).
    color: colors.onPrimary,
  },
  profileContent: {
    flex: 1,
    gap: spacing.lg,
    minWidth: 0,
  },
  profileContentMobile: {
    gap: spacing.md,
  },
  profileContentMobileInner: {
    backgroundColor: surfaces.profileContentInner,
    borderRadius: 24,
    padding: 16,
  },
  profileContentDesktop: {
    padding: spacing.md,
  },
  mobileTitle: {
    color: colors.ink,
    fontFamily: typography.family,
    fontSize: 28,
    fontWeight: "600",
    letterSpacing: 0,
  },
  desktopSrTitle: {
    height: 0,
    overflow: "hidden",
  },
  questContent: {
    gap: spacing.lg,
    width: "100%",
  },
  /**
   * Opt-in companion to `contentEdgeToEdge`: without it the fill chain breaks here and
   * a short page's surface stops wherever its content ends.
   */
  questContentFill: {
    flexGrow: 1,
  },
  questContentDesktopCap: {
    alignSelf: "center",
    // Homepage section stack gap between hero and the two-column body.
    gap: mobileShellLayout.desktopHomeStackGap,
  },
  desktopHomepageFooterCap: {
    alignSelf: "center",
    width: "100%",
  },
  walletHeroCard: {
    // Light: 2026-08-12 Option B mint bezel. Dark: night pocket on colors.card
    // so the hero is not a grey/white flashlight on the dark page.
    backgroundColor: pickThemed(colors, "#E3F4EC", colors.card),
    borderColor: pickThemed(colors, "#BFE3D4", "rgba(255,255,255,0.14)"),
    borderRadius: 20,
    borderWidth: 1,
    boxShadow: pickThemed(
      colors,
      "0 8px 24px rgba(0, 90, 66, 0.14)",
      "0 10px 30px rgba(12,20,18,0.22)",
    ),
    overflow: "hidden",
    width: "100%",
  },
  walletHeroTopBand: {
    alignItems: "flex-start",
    backgroundColor: webProfileWalletHeroSurface.headerColor,
    // Top corners only: the bottom edge hides beneath the frosted panel, and
    // rounded bottom corners peeked out as steps at wide card widths.
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    flexDirection: "row",
    gap: spacing.md,
    justifyContent: "space-between",
    margin: WALLET_HERO_BEZEL_INSET,
    marginBottom: 0,
    minHeight: 96,
    padding: 17,
    // Skirt beneath the frosted panel's notch strip (ENG.svg: the green block
    // continues under the panel), deep enough that the dip never clears it.
    paddingBottom: 48,
  },
  walletAvatar: {
    // Fallback tint behind transparent regions of the avatar PNG. The circular crop is
    // owned by ProfileAvatarImage, so no borderRadius here.
    backgroundColor: "#FFDDE7",
  },
  walletHeroUser: {
    alignItems: "flex-end",
    flex: 1,
    gap: 3,
    minWidth: 0,
  },
  walletHeroNameRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 6,
    justifyContent: "flex-end",
    minWidth: 0,
  },
  walletHeroName: {
    color: colors.white,
    fontFamily: typography.family,
    fontSize: 20,
    fontWeight: "700",
    textAlign: "right",
  },
  walletHeroNameCompact: {
    fontSize: 20,
    lineHeight: 22,
  },
  // ENG.svg: the id sits under the username in reference mint, copy-only.
  walletHeroId: {
    color: "#83F2D6",
    fontFamily: typography.family,
    fontSize: 15,
    fontVariant: ["tabular-nums"],
    fontWeight: "600",
    letterSpacing: 0.4,
  },
  walletHeroIdRow: {
    justifyContent: "flex-end",
    maxWidth: "100%",
  },
  walletHeroPanel: {
    // Pull the notch strip up over the green band's skirt; the opaque body
    // below the strip hides the band's straight bottom edge.
    marginBottom: WALLET_HERO_BEZEL_INSET,
    marginHorizontal: WALLET_HERO_BEZEL_INSET,
    marginTop: -28,
  },
  walletHeroNotchDip: {
    left: 0,
    pointerEvents: "none",
    position: "absolute",
    right: 0,
    top: 0,
  },
  walletHeroPanelBody: {
    alignItems: "center",
    // Base colour under the Svg fade — if the paint ever fails, the card is still a card.
    backgroundColor: pickThemed(colors, "#E4F1EA", colors.panelRaised),
    borderBottomLeftRadius: 16,
    borderBottomRightRadius: 16,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    gap: 5,
    overflow: "hidden",
    paddingBottom: 22,
    paddingHorizontal: 24,
    paddingTop: 30,
    position: "relative",
  },
  walletKicker: {
    color: pickThemed(colors, "#2F4A41", colors.muted),
    fontFamily: typography.family,
    fontSize: 15,
    fontWeight: "500",
    textAlign: "center",
  },
  walletKickerRow: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "center",
  },
  walletAmountRow: {
    alignItems: "flex-end",
    flexDirection: "row",
    gap: spacing.xs,
    marginTop: 2,
  },
  walletAmount: {
    color: pickThemed(colors, "#123B30", colors.ink),
    fontFamily: typography.family,
    fontSize: 34,
    fontWeight: "800",
    lineHeight: 40,
  },
  walletAmountCompact: {
    fontSize: 34,
    lineHeight: 38,
  },
  walletCurrency: {
    color: pickThemed(colors, "#123B30", colors.ink),
    fontFamily: typography.family,
    fontSize: 15,
    fontWeight: "800",
    paddingBottom: 5,
  },
  walletUpdated: {
    color: pickThemed(colors, "rgba(47, 74, 65, 0.8)", "rgba(232,236,234,0.72)"),
    fontFamily: typography.family,
    fontSize: 13,
    fontWeight: "500",
  },
  walletWithdrawButton: {
    alignItems: "center",
    alignSelf: "center",
    backgroundColor: "#00CC99",
    borderRadius: radii.chip,
    flexDirection: "row",
    gap: 7,
    justifyContent: "center",
    marginTop: 10,
    minHeight: 40,
    paddingHorizontal: 26,
  },
  walletWithdrawText: {
    color: colors.onPrimary,
    fontFamily: typography.family,
    fontSize: 17,
    fontWeight: "600",
  },
  cashbackSummaryCard: {
    backgroundColor: colors.card,
    borderColor: colors.border,
    borderRadius: radii.md,
    borderWidth: 1,
    boxShadow: "0 2px 16px rgba(0,0,0,0.06)",
    gap: spacing.lg,
    overflow: "hidden",
    padding: spacing.lg,
  },
  cashbackSummaryHeader: {
    alignItems: "flex-start",
    flexDirection: "row",
    gap: spacing.md,
  },
  cashbackSummaryCopy: {
    flex: 1,
    gap: spacing.xs,
  },
  cashbackSummaryTitle: {
    color: colors.ink,
    fontFamily: typography.family,
    fontSize: typography.title,
    fontWeight: "600",
  },
  cashbackSummarySubtitle: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: typography.caption,
    lineHeight: 18,
  },
  cashbackHelpIcon: {
    paddingTop: 2,
  },
  metricStack: {
    gap: spacing.md,
  },
  metricTile: {
    alignItems: "center",
    backgroundColor: colors.card,
    borderColor: colors.border,
    borderRadius: radii.md,
    borderWidth: 1,
    flexDirection: "row",
    gap: spacing.md,
    padding: spacing.md,
  },
  metricTilePrimary: {
    backgroundColor: surfaces.metricTilePrimaryBackground,
    borderColor: surfaces.metricTilePrimaryBorder,
  },
  metricIcon: {
    alignItems: "center",
    backgroundColor: surfaces.metricIconBackground,
    borderRadius: 12,
    height: 36,
    justifyContent: "center",
    width: 36,
  },
  metricCopy: {
    flex: 1,
    gap: 3,
  },
  metricTitle: {
    color: colors.ink,
    fontFamily: typography.family,
    fontSize: 15,
    fontWeight: "600",
  },
  metricHint: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: 13,
    lineHeight: 15,
  },
  metricAmountWrap: {
    alignItems: "flex-end",
  },
  metricAmount: {
    color: colors.primaryDark,
    fontFamily: typography.family,
    fontSize: 22,
    fontWeight: "600",
  },
  metricCurrency: {
    color: colors.primaryDark,
    fontFamily: typography.family,
    fontSize: typography.caption,
    fontWeight: "500",
  },
});
}
