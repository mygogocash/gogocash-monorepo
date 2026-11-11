import { applyDesignMixSoonTags, DESIGN_MIX_HOME_SECTION_GAP, isDesignMixOn } from "@mobile/design/designMix";
import { useCustomerServices } from "@mobile/navigation/useCustomerServices";
import { resolveHomeCustomerServices } from "@mobile/navigation/customerServiceRegistry";
import { useHomeServicePreference } from "@mobile/navigation/homeServicePreference";
import { HomeServiceLauncher } from "./home/HomeServiceLauncher";
import { HomeGuideSheet } from "./guide/home/HomeGuide";

import { homeV2HeaderHeight } from "./home/HomeV2Header";
import { selectHomePromotions } from "./home/HomeV2PromotionsGrid";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useObserve } from "expo-observe";
import {
  ChevronUp as ChevronUpIcon,
  Search as SearchIcon,
} from "@mobile/theme/icons";
import { TextInput } from "@mobile/theme/AppText";
import {
  Animated,
  findNodeHandle,
  Platform,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { RefreshControl } from "@mobile/components/RefreshControl";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { liveHomeLayoutModuleIds } from "@gogocash/contracts";
import { trackGoLinkPasteResolved } from "@mobile/analytics/events";
import { useUiFlag } from "@mobile/analytics/uiFlags";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useToast } from "@mobile/hooks/useToast";

import {
  GoLinkGuidelineDialog,
  GoLinkResultDialog,
} from "@mobile/screens/CustomerGoLinkScreen";
import { CustomerDesktopHeader } from "@mobile/components/CustomerDesktopHeader";
import { CustomerDesktopFooter } from "@mobile/components/CustomerDesktopFooter";
import { CustomerCookieConsentBanner } from "@mobile/components/CustomerCookieConsentBanner";
import { AppOpenPopupModal } from "@mobile/components/AppOpenPopupModal";
import { CustomerLineOfficialFab } from "@mobile/components/CustomerLineOfficialFab";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { resolveMobileSessionIdentity } from "@mobile/auth/session";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { buildLoginRedirectWithCallback } from "@mobile/auth/routeGuard";
import {
  GOLINK_SIGN_IN_PROMPT,
  goLinkPasteSignInRoute,
} from "@mobile/features/goLinkSignInGate";
import { getMobileEnv } from "@mobile/config/env";
import { HOME_GOLINK_COVERED_BY_DEFAULT } from "@mobile/features/homePrimaryCta";
import {
  openGoLinkTracked,
  useGoLinkResolution,
} from "@mobile/features/useGoLinkResolution";
import {
  goLinkConsentWallBrand,
  goLinkFailureRemedy,
} from "@mobile/features/goLinkFailureRemedy";
import { type GoLinkOfferLike } from "@mobile/features/golinkResolve";
import { requestLegalAcceptancePrompt } from "@mobile/legal/legalAcceptanceRecheck";
import { ShopRedirectOverlay } from "@mobile/components/ShopRedirectOverlay";
import { resolvePublicOfferLogo } from "@mobile/api/offerLogo";
import {
  resolveHomeLandingRails,
  resolveLiveBrandCards,
} from "@mobile/account/brandCatalogResource";
import { CustomerAccountResourceState } from "@mobile/account/CustomerAccountResourceState";
import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import { usePublicCatalogPullToRefresh } from "@mobile/account/usePublicCatalogPullToRefresh";
import {
  getDesktopShellOffset,
  getResponsiveHomeLayoutMetrics,
  mobileShellLayout,
  webHomePromoSections,
  webHomeSearchPlaceholder,
  webHomeSectionOrder,
  webTopBrandCards,
} from "@mobile/design/webDesignParity";
import { useCopy } from "@mobile/i18n/useCopy";
import { useCatalogCountry } from "@mobile/i18n/useCatalogCountry";
import { normalizeSearchQuery } from "@mobile/search/searchHistoryCore";
import { parseSearchRouteQuery } from "@mobile/search/searchRoute";
import { getThemeSurfaces } from "@mobile/theme/themeSurfaces";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { motion } from "@mobile/theme/motion";
import { configureStageChange } from "@mobile/theme/stageChange";

import { createHomeScreenStyles } from "./home/customerHomeStyles";
import { HomePrimaryShopCta } from "./home/HomePrimaryShopCta";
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
import { useMarketGoLinkMode } from "@mobile/navigation/appChrome";
import { useSessionHomeComposer } from "@mobile/screens/home/homeComposer";
import { DesktopGoLinkBanner } from "./home/DesktopGoLinkBanner";
import { homeGoLinkShopNowRoute, homeIconStrokeWidth, webSearchInputFocusReset } from "./home/homeAssets";
import { DailyBonusSection } from "@mobile/ads/DailyBonusSection";
import {
  isDailyCheckinEnabled,
  isFlashSaleEnabled,
  isFloatingWidgetEnabled,
  isHomeMoreFeedEnabled,
} from "@mobile/config/featureFlags";
import { HomeV2DailyRewardsCard } from "./home/HomeV2DailyRewardsCard";
import { HomeV2MoreFeed, type HomeMoreFeedHandle } from "./home/moreFeed/HomeV2MoreFeed";
import { HomeV2FlashSaleBar } from "./home/flashSale/HomeV2FlashSaleBar";
import { HomeV2FloatingWidget } from "./home/floatingWidget/HomeV2FloatingWidget";
import { BackToTopPill } from "@mobile/components/v2/shops/BackToTopPill";
import { resolveListRate, shouldShowBackToTop } from "@mobile/components/v2/shops/shopListV2Model";
import { mapPublicShopCoupons } from "@mobile/api/shopCouponMapper";
import {
  resolveTopBrands,
  type TopBrandCard,
  type TopBrandsPayload,
} from "@mobile/account/topBrandResource";
import { useBangkokDayClock } from "@mobile/screens/v2/deals/useBangkokDayClock";
import { LineMiniAppStoreLaunchSection } from "@mobile/components/LineMiniAppStoreLaunchCard";
import { InviteePhonePrompt } from "@mobile/referral/InviteePhonePrompt";
import { useGuide } from "@mobile/design/guide/useGuide";
import { HomeHeroBanners } from "./home/HomeHeroBanners";
import { HomeFavoriteShopsRow } from "./home/HomeFavoriteShopsRow";
import { HomePromotionsBlock } from "./home/HomePromotionsBlock";
import { HomeSearchPopularPopover } from "./home/HomeSearchPopularPopover";
import { filterHomePromoSectionsForSurface } from "./home/homePromoVisibility";
import type { SearchAnchorFrame } from "./home/searchPopoverFrame";
import { HomeScreenThemeProvider } from "./home/homeScreenHooks";
import { BrowseShortcuts } from "./home/BrowseShortcuts";
import { MobileTabletHomeHeader } from "./home/MobileTabletHomeHeader";
import { PromoSection } from "./home/PromoSection";
import { TopBrandSection } from "./home/TopBrandSection";
import { BrandCategorySection } from "./home/BrandCategorySection";
import { resolveBrandCategoryTiles } from "./home/brandCategoryTiles";
import { withBrandRailDensity } from "./home/homeHelpers";
import {
  isHomeTopBrandsSection,
  scrollHomeTopBrandsIntoView,
} from "./home/homeSectionFocus";

export function CustomerHomeScreen() {
  const g = useGuide();
  const { colors, resolved } = useTheme();
  const surfaces = getThemeSurfaces(colors, resolved);
  const styles = useThemedStyles((palette) => createHomeScreenStyles(palette, surfaces));
  const homeTheme = useMemo(
    () => ({ styles, colors, surfaces }),
    [styles, colors, surfaces]
  );
  const session = useMobileSessionSnapshot();
  const snapshotIdentity = resolveMobileSessionIdentity(session);
  const homeOwnerRef = useRef(snapshotIdentity);
  if (!homeOwnerRef.current && snapshotIdentity) {
    homeOwnerRef.current = snapshotIdentity;
  }
  const mobileTabletGreetingName =
    typeof session?.username === "string" ? session.username.trim() || undefined : undefined;
  // Local design mix: the sheet arrow covers the main banner instead, and the
  // banner shows when Home opens (owner, 2026-10-07).
  const mixBannerCover = isDesignMixOn("homeBannerCover");
  const sheetCoveredByDefault = mixBannerCover ? false : HOME_GOLINK_COVERED_BY_DEFAULT;
  const [mobileTabletGoLinkCovered, setMobileTabletGoLinkCovered] = useState(
    sheetCoveredByDefault,
  );
  const reducedMotion = useReducedMotion();
  const goLinkToggleProgress = useRef(
    new Animated.Value(sheetCoveredByDefault ? 1 : 0),
  ).current;
  const desktopScrollRef = useRef<ScrollView>(null);
  const mobileScrollRef = useRef<ScrollView>(null);
  const mobileScrollOffsetRef = useRef(0);
  const topBrandsAnchorRef = useRef<View>(null);
  const tc = useCopy();
  const { show: showToast } = useToast();
  const region = useCatalogCountry();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { section: homeSectionParam, q: homeQueryParam } = useLocalSearchParams<{
    section?: string | string[];
    q?: string | string[];
  }>();
  const { fontScale, height: windowHeight, width } = useWindowDimensions();
  const brandRailDensity = useUiFlag<"control" | "test">(
    "discover-brand-rail-density-v1",
    "control",
    ["control", "test"],
  );
  const homeLayout = withBrandRailDensity(
    getResponsiveHomeLayoutMetrics(width),
    brandRailDensity,
  );
  const desktopFooterHorizontalOffset = getDesktopShellOffset(width);
  const [desktopGoLinkGuidelineOpen, setDesktopGoLinkGuidelineOpen] = useState(false);
  const [desktopGoLinkResultHref, setDesktopGoLinkResultHref] = useState("");
  // #1390 — the offer whose click-out hit a 428 Terms gate, or null. The result
  // dialog is already torn down when the mint answers, so the wall needs the
  // offer itself to name the merchant.
  const [consentWallOffer, setConsentWallOffer] = useState<GoLinkOfferLike | null>(
    null,
  );
  // The home hero card renders the same result dialog as the /golink screen —
  // it MUST carry the live resolution wiring too (regression: unwired, it fell
  // back to the fixtures demo product in backend mode).
  const { isAuthed, ready: authReady } = useAuthGuardSession();
  // Design mix (designMix.ts): a build with EXPO_PUBLIC_DESIGN_MIX set borrows
  // these v2 Home engagement pieces into the legacy Home (plan
  // 2026-09-27-v2-engagement). Each client flag is a fail-closed build-time
  // ceiling, and each surface also answers its own server kill switch. Desktop
  // returns before any of these mount. Release lanes pin the mix empty (off).
  const homeV2FeedOn = isDesignMixOn("homeMoreFeed") && isHomeMoreFeedEnabled();
  // Mixed into legacy Home, the bar sits in the page under the icon grid
  // instead of docking above the tab bar (owner, 2026-10-07).
  const homeFlashSaleInline = isDesignMixOn("homeFlashSale") && isFlashSaleEnabled();
  const homeV2WidgetOn = isDesignMixOn("homeFloatingWidget") && isFloatingWidgetEnabled();
  const homeDailyRewardsOn = isDesignMixOn("homeDailyRewards") && isDailyCheckinEnabled();
  const homeV2EngagementOn =
    homeDailyRewardsOn || homeV2FeedOn || homeFlashSaleInline || homeV2WidgetOn;
  const homeFeedRef = useRef<HomeMoreFeedHandle>(null);
  const [homeV2BackToTopVisible, setHomeV2BackToTopVisible] = useState(false);
  const [homeV2FrameSize, setHomeV2FrameSize] = useState<{
    readonly width: number;
    readonly height: number;
  } | null>(null);
  const handleHomeV2FrameLayout = useCallback((event: LayoutChangeEvent) => {
    const { height: frameHeight, width: frameWidth } = event.nativeEvent.layout;
    if (!(frameWidth > 0 && frameHeight > 0)) return;
    setHomeV2FrameSize((current) =>
      current && current.width === frameWidth && current.height === frameHeight
        ? current
        : { height: frameHeight, width: frameWidth },
    );
  }, []);
  const {
    live: liveGoLink,
    match: goLinkMatch,
    productPreview: goLinkProductPreview,
  } = useGoLinkResolution(Boolean(desktopGoLinkResultHref), desktopGoLinkResultHref);
  const [searchPopoverOpen, setSearchPopoverOpen] = useState(false);
  const [searchPopoverMounted, setSearchPopoverMounted] = useState(false);
  const [searchAnchorFrame, setSearchAnchorFrame] = useState<SearchAnchorFrame | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const searchQuerySeededRef = useRef(false);
  // UX-03: a desktop /search?q=… redirect lands here with the query intact —
  // seed the header field once so the intent stays visible. Mount-only (never
  // clobbers typing) and never auto-opens the popover.
  useEffect(() => {
    if (searchQuerySeededRef.current) {
      return;
    }
    searchQuerySeededRef.current = true;
    const seeded = parseSearchRouteQuery(homeQueryParam);
    if (seeded) {
      setSearchQuery(seeded);
    }
  }, [homeQueryParam]);
  // GoLink 3-state: "hidden" removes the surface, "comingSoon" shows it disabled.
  const goLinkMode = useMarketGoLinkMode();
  const homeComposer = useSessionHomeComposer();
  const liveHomeModules = liveHomeLayoutModuleIds(homeComposer);
  const brandCatalogResource = useCustomerAccountResource({
    fixtureData: webHomePromoSections,
    resourceId: "brandCatalog",
  });
  // Admin-curated homepage rails (GET /offer/landing-rails). Prefer these; the
  // fixture is the fallback when the API is unavailable / not in backend mode.
  const landingRailsResource = useCustomerAccountResource({
    fixtureData: { data: [] },
    resourceId: "landingRails",
  });
  // EAS Observe TTI for the default cold-start route. AppProviders already gates
  // this whole subtree behind fonts + session hydration, so by the time this screen
  // mounts the auth check is done; the brand catalog is the last thing standing
  // between a skeleton and a usable home screen.
  //
  // Marked when the catalog SETTLES, not only when it reaches "ready": "empty",
  // "error" and "offline" all render an actionable state (CustomerAccountResourceState
  // with a retry), so the screen genuinely is interactive. Waiting for "ready" alone
  // would emit no TTI at all for failed loads and bias the metric toward healthy
  // sessions. `catalogStatus` keeps the two apart on the dashboard — otherwise a fast
  // API error looks indistinguishable from a fast successful load.
  //
  // Imperative rather than <ObserveInteractiveMarker/> because the status is only
  // known at settle time, and the marker is fire-once on mount (changing its params
  // afterwards warns in development). The ref makes this fire exactly once.
  const { markInteractive } = useObserve();
  const catalogInteractiveMarkedRef = useRef(false);
  const brandCatalogStatus = brandCatalogResource.status;
  useEffect(() => {
    if (catalogInteractiveMarkedRef.current) return;
    if (brandCatalogStatus === "loading") return;
    catalogInteractiveMarkedRef.current = true;
    markInteractive({ params: { catalogStatus: brandCatalogStatus } });
  }, [brandCatalogStatus, markInteractive]);
  const { onRefresh: onPullToRefresh, refreshing } = usePublicCatalogPullToRefresh({
    includeHomeEngagement: homeV2EngagementOn,
  });
  const handleMobileScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      const offsetY = event.nativeEvent?.contentOffset?.y ?? Number.NaN;
      if (Number.isFinite(offsetY)) {
        mobileScrollOffsetRef.current = offsetY;
      }
      bottomNavScrollProps.onScroll(event);
      if (homeV2FeedOn && event.nativeEvent) {
        // The More feed pages from Home's own ScrollView (near the end, not in flight).
        homeFeedRef.current?.handleHomeScroll(event.nativeEvent);
        if (Number.isFinite(offsetY)) {
          setHomeV2BackToTopVisible(
            shouldShowBackToTop(offsetY, event.nativeEvent.layoutMeasurement?.height ?? 0),
          );
        }
      }
    },
    [homeV2FeedOn],
  );
  const scrollHomeV2ToTop = useCallback(({ animated }: { readonly animated: boolean }) => {
    mobileScrollRef.current?.scrollTo({ animated, y: 0 });
    mobileScrollOffsetRef.current = 0;
    setHomeV2BackToTopVisible(false);
  }, []);
  const handleActiveTabPress = useCallback(() => {
    const action = resolveBottomNavReselectAction({
      canRefresh: true,
      offsetY: mobileScrollOffsetRef.current,
      refreshing,
    });
    if (action === "scroll-to-top") {
      mobileScrollRef.current?.scrollTo({ animated: !reducedMotion, y: 0 });
      mobileScrollOffsetRef.current = 0;
    } else if (action === "refresh") {
      void onPullToRefresh();
    }
  }, [onPullToRefresh, reducedMotion, refreshing]);
  // v2 overlay geometry (plan "Bottom-inset rule"), in phone-frame coordinates.
  const homeV2HeaderOffset = homeV2HeaderHeight(insets.top);
  const homeV2DockTop = homeV2DockHeight(fontScale) + insets.bottom;
  const homeV2OverlayBottom = homeV2DockTop + HOME_V2_OVERLAY_GAP;
  // A dialog or wall is up: the pinned promos step aside.
  const homeV2OverlaysHidden =
    desktopGoLinkGuidelineOpen ||
    desktopGoLinkResultHref !== "" ||
    consentWallOffer !== null;
  const homeRefreshControl = (
    <RefreshControl
      onRefresh={onPullToRefresh}
      // On a phone or tablet the header's green runs up into the overscroll, so the spinner is
      // drawn white over it, below the status bar. The desktop layout scrolls under its own header.
      progressViewOffset={homeLayout.isDesktop ? 0 : insets.top}
      refreshing={refreshing}
      style={{ zIndex: 1 }}
      tintColor={homeLayout.isDesktop ? colors.primaryDark : colors.onPrimary}
    />
  );
  const promoSections = filterHomePromoSectionsForSurface(
    resolveHomeLandingRails(
      brandCatalogResource.source,
      landingRailsResource.data,
      brandCatalogResource.data,
      webHomePromoSections,
      region,
    ),
    {
      currentHostname:
        Platform.OS === "web" && typeof window !== "undefined"
          ? window.location.hostname
          : undefined,
      frontendUrl: getMobileEnv().frontendUrl,
    },
  );
  const liveCards = useMemo(
    () => resolveLiveBrandCards(brandCatalogResource.source, brandCatalogResource.data, [], region),
    [brandCatalogResource.source, brandCatalogResource.data, region],
  );
  const brandCategoryTiles = useMemo(() => resolveBrandCategoryTiles(liveCards), [liveCards]);
  const searchTopPadding = Math.max(8, insets.top + 8);
  const searchPopoverTop = searchTopPadding + 62;
  const openMobileSearch = useCallback(() => {
    const normalizedQuery = normalizeSearchQuery(searchQuery);
    router.push(
      normalizedQuery
        ? ({ pathname: "/search", params: { q: normalizedQuery } } as never)
        : ("/search" as never)
    );
  }, [router, searchQuery]);
  const openSearchPopover = useCallback(() => {
    setSearchPopoverMounted(true);
    setSearchPopoverOpen(true);
  }, []);
  const closeSearchPopover = useCallback(() => {
    setSearchPopoverOpen(false);
  }, []);
  const handleSearchPopoverExited = useCallback(() => {
    setSearchPopoverMounted(false);
  }, []);
  // #2587 — founder decision 2026-10-03: resolving a link requires sign-in.
  // The hero banner validated the paste; a guest goes to sign-in, returning to
  // GoGoLink, instead of opening a result whose preview the API would refuse.
  // Only a settled session read counts as a guest; the funnel records the stop
  // as `sign_in_required`.
  const handleGoLinkResultHref = useCallback(
    (href: string) => {
      const signInRoute = goLinkPasteSignInRoute({
        isAuthed,
        live: liveGoLink,
        ready: authReady,
      });
      if (signInRoute) {
        trackGoLinkPasteResolved({ status: "sign_in_required" });
        showToast(tc(GOLINK_SIGN_IN_PROMPT), { durationMs: motion.duration.toastLong });
        router.push(signInRoute as never);
        return;
      }
      setDesktopGoLinkResultHref(href);
    },
    [authReady, isAuthed, liveGoLink, router, showToast, tc],
  );
  const handleDesktopGoLinkShopNow = useCallback(() => {
    const pastedUrl = desktopGoLinkResultHref;
    const offer = goLinkMatch.offer;
    setDesktopGoLinkResultHref("");
    if (!liveGoLink) {
      router.push(homeGoLinkShopNowRoute as never);
      return;
    }
    if (!offer) {
      return;
    }
    if (!isAuthed) {
      router.push(buildLoginRedirectWithCallback("/") as never);
      return;
    }
    const requestIdentity = homeOwnerRef.current;
    if (!requestIdentity) {
      return;
    }
    void openGoLinkTracked(offer, pastedUrl, {
      apiUrl: getMobileEnv().apiUrl,
      // #1410 — the click-boundary coverage guard is Shopee TH scoped; without
      // the member's region it would over-block other regions.
      region,
      requestIdentity,
      // #1410 — same resolved-product hand-off as the GoGoLink sheet; this hero
      // shares the resolution hook, so it must not regress to the short link.
      resolvedUrl: goLinkProductPreview?.resolvedUrl ?? null,
      productTitle: goLinkProductPreview?.title ?? null,
      userId: requestIdentity.accountId,
    }).then((outcome) => {
      // #1390 — see `goLinkFailureRemedy`. Excluding `terms_required` from the
      // toast assumed the re-acceptance notice was on screen; for a member who
      // tapped "Not now" it is not, and this hero was the quietest dead end in
      // the app: dialog closed, nothing opened, nothing said.
      const remedy = goLinkFailureRemedy(outcome);
      if (remedy === "consent") {
        setConsentWallOffer(offer);
        return;
      }
      if (remedy === "coverage") {
        // #1410 — not retryable: the offer cannot preserve this product, so
        // "try again" would be false. Same explanation as the result dialog.
        showToast(tc("Cashback isn't available for this shop's products yet."), {
          durationMs: motion.duration.toastLong,
        });
        return;
      }
      if (remedy === "notice") {
        showToast(
          tc("Cashback tracking could not be activated. Please try again."),
          {
            durationMs: motion.duration.toastLong,
          },
        );
      }
    });
    // `region`, `tc`, and the preview are captured above; omitting them keeps a
    // stale closure alive — a stale region feeds the click-boundary coverage
    // guard the wrong scope (#1410), and a stale preview drops the resolved
    // product back to the pasted short link.
  }, [
    desktopGoLinkResultHref,
    goLinkMatch.offer,
    goLinkProductPreview,
    isAuthed,
    liveGoLink,
    region,
    router,
    showToast,
    tc,
  ]);

  const bottomNavHosted = useBottomNavHosted();
  // The dock lives in the (tabs) layout now; hand it this screen's
  // scroll-to-top / pull-to-refresh behaviour while Home is the focused tab.
  useHostedActiveTabPress(handleActiveTabPress, useScreenFocused());

  /**
   * #1390 — "Review Terms now" on the consent wall. Same order as Shop Detail's
   * `reviewTermsForFailedRedirect`: present first, tear down only once a gate
   * has taken the request, so a broadcast that reaches nobody leaves the cause
   * on screen instead of resolving to silence.
   */
  const reviewTermsForConsentWall = useCallback(() => {
    if (requestLegalAcceptancePrompt() === 0) {
      showToast(
        tc("We could not open the Terms right now. Please try again in a moment."),
        { durationMs: motion.duration.toastLong },
      );
      return;
    }
    setConsentWallOffer(null);
  }, [showToast, tc]);

  useEffect(() => {
    goLinkToggleProgress.stopAnimation();
    Animated.timing(goLinkToggleProgress, {
      duration: reducedMotion ? 0 : motion.duration.accordionChevron,
      easing: motion.easing.standard,
      toValue: mobileTabletGoLinkCovered ? 1 : 0,
      useNativeDriver: motion.useNativeDriver,
    }).start();
  }, [goLinkToggleProgress, mobileTabletGoLinkCovered, reducedMotion]);

  const goLinkToggleChevronRotate = goLinkToggleProgress.interpolate({
    inputRange: [0, 1],
    outputRange: ["0deg", "180deg"],
  });

  /**
   * Covering the GoLink banner reflows three siblings at once: the banner
   * unmounts, the sticky-search padding changes, and the content sheet rises.
   * Animating any one of them in isolation desynchronizes the other two (a
   * per-component height animation left the sheet floating over a stale gap —
   * verified live on the simulator), so the toggle configures ONE native
   * LayoutAnimation for the next layout pass and the UI thread moves the whole
   * tree together. Reduced motion keeps the instant snap, and react-native-web
   * treats configureNext as a no-op, so web behavior is unchanged.
   */
  const toggleMobileTabletGoLinkCovered = useCallback(() => {
    configureStageChange(reducedMotion);
    setMobileTabletGoLinkCovered((covered) => !covered);
  }, [reducedMotion]);

  const scrollToTopBrands = useCallback(() => {
    const scroll = homeLayout.isDesktop
      ? desktopScrollRef.current
      : mobileScrollRef.current;
    const anchor = topBrandsAnchorRef.current;
    scrollHomeTopBrandsIntoView(() => {
      if (!scroll || !anchor) return;
      const scrollHandle = findNodeHandle(scroll);
      if (!scrollHandle) return;
      anchor.measureLayout(
        scrollHandle,
        (_x, y) => {
          scroll.scrollTo({ animated: true, y: Math.max(0, y - 16) });
        },
        () => undefined,
      );
    });
  }, [homeLayout.isDesktop]);

  // Quest tips CTA (and similar) land on /?section=top-brands — scroll once the
  // Top Brands block has laid out.
  useEffect(() => {
    if (!isHomeTopBrandsSection(homeSectionParam)) return;
    const timer = setTimeout(scrollToTopBrands, 80);
    return () => clearTimeout(timer);
  }, [homeSectionParam, scrollToTopBrands]);

  // Local design mix (legacy phone/tablet Home): the main banner lives in the
  // header under the sheet arrow, and the two small banners move down to
  // "Promos" above Top Brands (owner, 2026-10-07).
  const mixLegacyPhone = !homeLayout.isDesktop;
  // Design guide (owner approved, 2026-10-08): the white sheet is the drawn Home; the green top stays.
  const homeGuide = mixLegacyPhone && isDesignMixOn("guideHome");
  const mixMainBannerUp = mixLegacyPhone && mixBannerCover;
  const mixPromotionsBelow = mixLegacyPhone && isDesignMixOn("homePromotionsBelow");
  const heroPart = mixMainBannerUp ? "side" : mixPromotionsBelow ? "main" : "all";
  const heroBanners =
    webHomeSectionOrder.includes("banner") && !(mixMainBannerUp && mixPromotionsBelow) ? (
      <HomeHeroBanners homeLayout={homeLayout} part={heroPart} />
    ) : null;
  const desktopGoLinkBanner =
    homeLayout.isDesktop && goLinkMode !== "hidden" ? (
      <DesktopGoLinkBanner
        comingSoon={goLinkMode === "comingSoon"}
        onOpenGuideline={() => setDesktopGoLinkGuidelineOpen(true)}
        onResultHref={handleGoLinkResultHref}
      />
    ) : null;
  // #497 — the explore bar belongs between the banners and Top Brands on
  // mobile/tablet. Desktop reaches the same destinations from the header nav
  // (CustomerDesktopHeader), so rendering it here too would duplicate them.
  const browseShortcuts = !homeLayout.isDesktop ? (
    <View style={styles.mobileTabletExploreBar}>
      <BrowseShortcuts />
    </View>
  ) : null;
  const topBrands = webHomeSectionOrder.includes("extra") ? (
    <View collapsable={false} ref={topBrandsAnchorRef}>
      <TopBrandSection
        brandCatalogData={brandCatalogResource.data}
        homeLayout={homeLayout}
      />
    </View>
  ) : null;
  const categories = (
    <BrandCategorySection isDesktop={homeLayout.isDesktop} tiles={brandCategoryTiles} />
  );
  const landingRails = promoSections
    .filter((section) => section.cards.length > 0)
    .map((section) => (
      <PromoSection homeLayout={homeLayout} key={section.id} {...section} />
    ));
  const catalogReady = brandCatalogResource.status === "ready";
  const mixServiceGrid =
    !homeLayout.isDesktop && isDesignMixOn("homeServiceGrid") ? (
      <HomeServiceGridOnly />
    ) : null;
  const mixDailyRewardsUp = mixServiceGrid !== null && homeDailyRewardsOn;
  const chromeSandwich = (
    <>
      {homeLayout.isDesktop ? <HomePrimaryShopCta /> : null}
      {desktopGoLinkBanner}
      {/* Local design mix: the new grid replaces the old category row (owner, 2026-10-07). */}
      {mixServiceGrid ? null : browseShortcuts}
      {mixServiceGrid}
      {mixServiceGrid && homeFlashSaleInline ? <HomeV2FlashSaleBar placement="inline" /> : null}
      {/* Owner, 2026-10-07: Daily Rewards moves up, under the Flash Sale bar. */}
      {mixDailyRewardsUp ? <HomeV2DailyRewardsCard /> : null}
      {mixLegacyPhone && isDesignMixOn("homeFavoriteShops") ? (
        <HomeFavoriteShopsRow brandCatalogData={brandCatalogResource.data} homeLayout={homeLayout} />
      ) : null}
      {mixPromotionsBelow && webHomeSectionOrder.includes("banner") ? (
        <HomePromotionsBlock homeLayout={homeLayout} />
      ) : null}
    </>
  );
  const homeSections = (
    <>
      {homeLayout.isDesktop ? <LineMiniAppStoreLaunchSection /> : null}
      {/* #2586 D18: classic phone and desktop Home; the design-guide sheet mounts its own. */}
      <InviteePhonePrompt />
      {liveHomeModules.includes("hero_banners") ? null : chromeSandwich}
      {liveHomeModules.map((moduleId) => {
        if (moduleId === "hero_banners") {
          return (
            <Fragment key={moduleId}>
              {heroBanners}
              {chromeSandwich}
            </Fragment>
          );
        }
        if (moduleId === "quest_promo") {
          if (mixDailyRewardsUp) return null;
          return homeDailyRewardsOn && !homeLayout.isDesktop ? (
            <HomeV2DailyRewardsCard key={moduleId} />
          ) : (
            <DailyBonusSection key={moduleId} />
          );
        }
        if (!catalogReady) return null;
        if (moduleId === "top_brands") {
          return <Fragment key={moduleId}>{topBrands}</Fragment>;
        }
        if (moduleId === "categories") {
          return <Fragment key={moduleId}>{categories}</Fragment>;
        }
        if (moduleId === "landing_rails") {
          return <Fragment key={moduleId}>{landingRails}</Fragment>;
        }
        return null;
      })}
      {catalogReady ? null : (
        <CustomerAccountResourceState
          embedded
          emptyBody={tc("No partner brands are available right now.")}
          emptyTitle={tc("Nothing to explore yet")}
          resource={brandCatalogResource}
          resourceLabel="catalog"
        />
      )}
      {!homeLayout.isDesktop && homeV2FeedOn ? (
        <HomeV2MoreFeedSection
          brandCatalogData={brandCatalogResource.data}
          excludePromotions={false}
          excludeTopBrands={catalogReady && liveHomeModules.includes("top_brands")}
          feedRef={homeFeedRef}
          railPosition={liveHomeModules.filter((moduleId) => moduleId !== "hero_banners").length + 1}
        />
      ) : null}
    </>
  );

  // DESKTOP: full-bleed chrome. The header and footer span the full viewport
  // width; only the content sections are capped at contentMaxWidth and centered.
  if (homeLayout.isDesktop) {
    return (
      <HomeScreenThemeProvider value={homeTheme}>
        <View style={styles.viewport}>
          <View style={styles.desktopShellFrame}>
            <CustomerDesktopHeader
              onSearchFocus={openSearchPopover}
              onSearchFrameChange={setSearchAnchorFrame}
              onSearchQueryChange={setSearchQuery}
              searchQuery={searchQuery}
              viewportWidth={width}
            />
            <ScrollView
              contentContainerStyle={[
                styles.desktopScrollContent,
                styles.pageDesktopFullBleed,
                {
                  paddingBottom: homeLayout.pageBottomPadding,
                  paddingTop: mobileShellLayout.desktopHomeTopGap,
                },
              ]}
              ref={desktopScrollRef}
              refreshControl={homeRefreshControl}
              showsVerticalScrollIndicator={false}
            >
              <View
                style={[
                  styles.desktopContentCap,
                  {
                    maxWidth: homeLayout.contentMaxWidth,
                    paddingHorizontal: homeLayout.contentHorizontalPadding,
                  },
                ]}
              >
                {homeSections}
              </View>
              <View
                style={[styles.desktopFooterCap, { maxWidth: homeLayout.contentMaxWidth }]}
              >
                <CustomerDesktopFooter
                  horizontalPadding={desktopFooterHorizontalOffset}
                  viewportWidth={width}
                />
              </View>
            </ScrollView>
          </View>
          {searchPopoverMounted ? (
            <HomeSearchPopularPopover
              anchor={searchAnchorFrame}
              horizontalPadding={homeLayout.contentHorizontalPadding}
              liveCards={liveCards}
              onClose={closeSearchPopover}
              onExited={handleSearchPopoverExited}
              onSelectRecent={(term) => setSearchQuery(term)}
              query={searchQuery}
              top={searchPopoverTop}
              viewportWidth={width}
              visible={searchPopoverOpen}
            />
          ) : null}
          {desktopGoLinkGuidelineOpen ? (
            <GoLinkGuidelineDialog onClose={() => setDesktopGoLinkGuidelineOpen(false)} />
          ) : null}
          {desktopGoLinkResultHref ? (
            <GoLinkResultDialog
              href={desktopGoLinkResultHref}
              live={liveGoLink}
              match={goLinkMatch}
              onClose={() => setDesktopGoLinkResultHref("")}
              onShopNow={handleDesktopGoLinkShopNow}
              productPreview={goLinkProductPreview}
            />
          ) : null}
          {/* #1390 — mounted in BOTH return branches, for the same reason the
              mobile branch's comment gives about the dialogs: a wall rendered
              in only one branch is a `consentWallOffer` that shows nothing on
              the other, which is the silence this fix exists to remove. */}
          {consentWallOffer ? (
            <ShopRedirectOverlay
              brand={goLinkConsentWallBrand(consentWallOffer)}
              failed
              failureKind="consent"
              logoUri={resolvePublicOfferLogo(consentWallOffer)}
              onCancel={() => setConsentWallOffer(null)}
              onReviewTerms={reviewTermsForConsentWall}
            />
          ) : null}
          <AppOpenPopupModal />
          <CustomerCookieConsentBanner isDesktop />
          <CustomerLineOfficialFab />
        </View>
      </HomeScreenThemeProvider>
    );
  }

  // MOBILE: unchanged — capped phoneFrame with sticky search and bottom nav.
  return (
    <HomeScreenThemeProvider value={homeTheme}>
      <View style={styles.viewport}>
        <View
          onLayout={homeV2WidgetOn ? handleHomeV2FrameLayout : undefined}
          style={[styles.phoneFrame, { maxWidth: homeLayout.contentMaxWidth }]}
        >
          <ScrollView
            alwaysBounceVertical
            onScroll={handleMobileScroll}
            scrollEventThrottle={bottomNavScrollProps.scrollEventThrottle}
            style={styles.mobileTabletPageScroll}
            contentContainerStyle={styles.mobileTabletPageScrollContent}
            ref={mobileScrollRef}
            refreshControl={homeRefreshControl}
            showsVerticalScrollIndicator={false}
          >
            <MobileTabletHomeHeader
              greetingName={mobileTabletGreetingName}
              homeLayout={homeLayout}
              isGoLinkCovered={mobileTabletGoLinkCovered}
              onGoLinkResultHref={handleGoLinkResultHref}
              onOpenGoLinkGuideline={() => setDesktopGoLinkGuidelineOpen(true)}
              onOpenSearchPopover={openMobileSearch}
            />
            <View
              style={[
                styles.stickySearch,
                styles.mobileTabletLegacySearchHidden,
                {
                  paddingHorizontal:
                    homeLayout.contentWidth === 768 ? homeLayout.contentHorizontalPadding : 16,
                  paddingTop: searchTopPadding,
                },
              ]}
            >
              <MotionPressable
                onPress={openMobileSearch}
                pressScale={motion.scale.subtlePress}
                style={styles.searchPill}
              >
                <SearchIcon color={colors.primaryDark} size={20} strokeWidth={homeIconStrokeWidth} />
                <TextInput
                  accessibilityLabel={tc("Search brands, stores, products, and cashback offers")}
                  nativeID="home-search-input-hidden"
                  onBlur={() => undefined}
                  onChangeText={setSearchQuery}
                  onFocus={openMobileSearch}
                  onPressIn={openMobileSearch}
                  placeholder={tc(webHomeSearchPlaceholder)}
                  placeholderTextColor={colors.placeholder}
                  style={[styles.searchInput, webSearchInputFocusReset]}
                  testID="home-search-input-hidden"
                  value={searchQuery}
                />
              </MotionPressable>
            </View>

            <View
              style={[
                styles.page,
                styles.mobileTabletContentScroll,
                styles.mobileTabletContentSheet,
                {
                  paddingBottom: homeLayout.pageBottomPadding,
                  paddingHorizontal: 24,
                  paddingTop: 24,
                },
                isDesignMixOn("homeSectionRhythm")
                  ? { gap: DESIGN_MIX_HOME_SECTION_GAP }
                  : null,
                homeGuide
                  ? // As drawn: the sheet rides 24 further up over the banner's foot.
                    { backgroundColor: g.page, borderTopLeftRadius: 24, borderTopRightRadius: 24, gap: 32, marginTop: -64, paddingHorizontal: 16, paddingTop: 32 }
                  : null,
              ]}
            >
              {(mixBannerCover || goLinkMode !== "hidden") ? (
                <MotionPressable
                  accessibilityLabel={tc(
                    mixBannerCover
                      ? mobileTabletGoLinkCovered ? "Show banner" : "Cover banner"
                      : mobileTabletGoLinkCovered ? "Show GoLink banner" : "Cover GoLink banner"
                  )}
                  accessibilityRole="button"
                  // Design guide: the drawn 32 circle still answers a 44 touch.
                  hitSlop={homeGuide ? 6 : undefined}
                  onPress={toggleMobileTabletGoLinkCovered}
                  pressScale={motion.scale.subtlePress}
                  style={[
                    styles.mobileTabletSheetToggleButton,
                    homeGuide
                      ? { backgroundColor: g.card, borderColor: g.line, borderRadius: 16, boxShadow: "none", height: 32, top: -16, width: 32 }
                      : null,
                  ]}
                  testID="mobile-tablet-golink-sheet-toggle"
                >
                  <Animated.View style={{ transform: [{ rotate: goLinkToggleChevronRotate }] }}>
                    {homeGuide ? (
                      <ChevronUpIcon color={g.ink2} size={16} strokeWidth={homeIconStrokeWidth} />
                    ) : (
                      <ChevronUpIcon color={colors.ink} size={18} strokeWidth={homeIconStrokeWidth} />
                    )}
                  </Animated.View>
                </MotionPressable>
              ) : null}
              {homeGuide ? <HomeGuideSheet brandCatalogData={brandCatalogResource.data} ref={topBrandsAnchorRef} /> : homeSections}
            </View>
          </ScrollView>
          {/* v2 pinned promos, above the dock: Back to top (centred), then the
              draggable widget on top (edge-snapped, so it never covers the
              centred pill). */}
          {homeV2FeedOn ? (
            <BackToTopPill
              bottomOffset={homeV2OverlayBottom}
              onScrollToTop={scrollHomeV2ToTop}
              testID="home-v2-back-to-top"
              visible={homeV2BackToTopVisible && !homeV2OverlaysHidden}
            />
          ) : null}
          {homeV2WidgetOn ? (
            <HomeV2FloatingWidget
              bounds={{
                bottom: homeV2OverlayBottom,
                height: homeV2FrameSize?.height ?? windowHeight,
                top: homeV2HeaderOffset + HOME_V2_WIDGET_TOP_GAP,
                width: homeV2FrameSize?.width ?? Math.min(width, homeLayout.contentMaxWidth),
              }}
              hidden={homeV2OverlaysHidden}
            />
          ) : null}

          {homeLayout.showBottomNav && !bottomNavHosted ? (
            <CustomerMobileBottomNav
              bottomInset={insets.bottom}
              onActiveTabPress={handleActiveTabPress}
            />
          ) : null}
          {/* The mobile header's GoLink banner shares the desktop handlers —
              the dialogs must be mounted in THIS branch too, or the (i) and
              link-submit taps set state that nothing renders. */}
          {desktopGoLinkGuidelineOpen ? (
            <GoLinkGuidelineDialog onClose={() => setDesktopGoLinkGuidelineOpen(false)} />
          ) : null}
          {desktopGoLinkResultHref ? (
            <GoLinkResultDialog
              href={desktopGoLinkResultHref}
              live={liveGoLink}
              match={goLinkMatch}
              onClose={() => setDesktopGoLinkResultHref("")}
              onShopNow={handleDesktopGoLinkShopNow}
              productPreview={goLinkProductPreview}
            />
          ) : null}
        </View>
        {/* #1390 — the mobile branch's copy of the consent wall. Outside the
            phoneFrame <View> so it covers the whole screen the way it does on
            Shop Detail, rather than being clipped to the capped frame. */}
        {consentWallOffer ? (
          <ShopRedirectOverlay
            brand={goLinkConsentWallBrand(consentWallOffer)}
            failed
            failureKind="consent"
            logoUri={resolvePublicOfferLogo(consentWallOffer)}
            onCancel={() => setConsentWallOffer(null)}
            onReviewTerms={reviewTermsForConsentWall}
          />
        ) : null}
        <AppOpenPopupModal />
        <CustomerCookieConsentBanner isDesktop={false} />
      </View>
    </HomeScreenThemeProvider>
  );
}

/*
 * v2 overlay geometry (plan 2026-09-27-v2-engagement, "Bottom-inset rule").
 * The v2 dock floats over the scene: 72dp cells (CustomerMobileBottomNav's
 * bottomNavBarItem: 12dp padding top and bottom, a 24dp icon, a 4dp gap and
 * an 18dp label line that grows with the text size), a hairline top border,
 * and the bottom safe-area inset under it.
 */
const HOME_V2_DOCK_CELL_MIN = 72;
const HOME_V2_DOCK_CELL_FIXED = 12 * 2 + 24 + 4;
const HOME_V2_DOCK_LABEL_LINE = 18;
function homeV2DockHeight(fontScale: number): number {
  const scale = Number.isFinite(fontScale) && fontScale > 1 ? fontScale : 1;
  const cell = Math.max(HOME_V2_DOCK_CELL_MIN, HOME_V2_DOCK_CELL_FIXED + HOME_V2_DOCK_LABEL_LINE * scale);
  return Math.ceil(cell + StyleSheet.hairlineWidth);
}
/** The pill and the widget sit this far above the dock. */
const HOME_V2_OVERLAY_GAP = 12;
/**
 * The widget's highest top edge, below the pinned header: 22dp, as the plan
 * specifies. The widget's × hit box reaches 22dp above the bubble, and the
 * header (drawn above the page) would otherwise take the taps meant for it.
 */
const HOME_V2_WIDGET_TOP_GAP = 22;
/**
 * The Top Brands cards the More feed must not repeat: v2's HOME_TOP_BRANDS_MAX
 * (HomeV2TopBrandsRail, a GoGoCash 2.0 shell section that the mix does not
 * carry), so the mix skips the same first six as v2 does.
 */
const HOME_TOP_BRANDS_MAX = 6;

/** The v2 service grid alone, for the legacy Home in the local design mix. */
function HomeServiceGridOnly() {
  const services = useCustomerServices();
  const { preference, ready } = useHomeServicePreference();
  if (!ready) return null;
  return (
    <HomeServiceLauncher
      entranceKey="home-mix:services"
      look={isDesignMixOn("homeIconsB") ? "bank" : "art"}
      soonBadge={false}
      services={applyDesignMixSoonTags(resolveHomeCustomerServices(services, preference))}
    />
  );
}

/*
 * The More feed plus the ids it must not repeat: the Promotions coupons and
 * the Top Brands cards already on screen above it (the same selection those
 * sections make). It reads their cached queries, so it adds no request: each
 * read is enabled only while its section is live above, and it mounts only
 * with the feed flag, so a flag-off Home runs none of this.
 */
function HomeV2MoreFeedSection({
  brandCatalogData,
  excludePromotions,
  excludeTopBrands,
  feedRef,
  railPosition,
}: {
  readonly brandCatalogData: unknown;
  readonly excludePromotions: boolean;
  readonly excludeTopBrands: boolean;
  readonly feedRef: RefObject<HomeMoreFeedHandle | null>;
  readonly railPosition: number;
}) {
  const region = useCatalogCountry();
  const now = useBangkokDayClock();
  const apiBaseUrl = useMemo(() => getMobileEnv().apiUrl, []);
  const coupons = useCustomerAccountResource<never[], unknown>({
    enabled: excludePromotions,
    fixtureData: [],
    resourceId: "publicCoupons",
  });
  const topBrands = useCustomerAccountResource<readonly TopBrandCard[], TopBrandsPayload>({
    enabled: excludeTopBrands,
    fixtureData: webTopBrandCards,
    resourceId: "topBrand",
  });
  const excludeIds = useMemo(() => {
    const ids: string[] = [];
    if (excludePromotions) {
      for (const coupon of selectHomePromotions(mapPublicShopCoupons(coupons.data), now)) {
        ids.push(coupon.id);
      }
    }
    if (excludeTopBrands) {
      const shown = resolveTopBrands(
        topBrands.source,
        topBrands.data,
        webTopBrandCards,
        brandCatalogData,
        region,
        apiBaseUrl,
        "mobile",
      )
        .filter((card) => resolveListRate(card.cashback) !== null)
        .slice(0, HOME_TOP_BRANDS_MAX);
      for (const card of shown) {
        if (card.id) ids.push(card.id);
      }
    }
    return ids;
  }, [
    apiBaseUrl,
    brandCatalogData,
    coupons.data,
    excludePromotions,
    excludeTopBrands,
    now,
    region,
    topBrands.data,
    topBrands.source,
  ]);
  return <HomeV2MoreFeed excludeIds={excludeIds} railPosition={railPosition} ref={feedRef} />;
}
