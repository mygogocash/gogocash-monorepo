import { Image as ExpoImage } from "expo-image";
import { Link, useRouter } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  BadgePercent as BadgePercentIcon,
  Banknote as BanknoteIcon,
  CheckCircle as CheckCircleIcon,
  Heart as HeartIcon,
  Info as InfoIcon,
  ShoppingBag as ShoppingBagIcon,
  Share2 as ShareIcon,
  Trophy as TrophyIcon,
} from "@mobile/theme/icons";
import { Text } from "@mobile/theme/AppText";
import {
  AppState,
  Image,
  Platform,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { RefreshControl } from "@mobile/components/RefreshControl";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useIntl } from "react-intl";

import sideWatchImage from "../../assets/home-side-watch.png";
import questBannerImage from "../../assets/quest-banner-en.png";
import { CategoryGlyph } from "@mobile/components/CategoryGlyph";
import { CustomerAccountResourceState } from "@mobile/account/CustomerAccountResourceState";
import { useFavoriteBrands } from "@mobile/account/FavoriteBrandsProvider";
import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import {
  getFixtureShopDirectoryResults,
  resolveCategoryIconKeys,
  resolveLiveDirectoryStores,
} from "@mobile/account/directoryCatalogResource";
import {
  mapExploreShopsToDirectoryStores,
  type ExploreShopsPayload,
} from "@mobile/account/exploreShopsResource";
import {
  mapExploreDealsToDirectoryStores,
  type ExploreDealsPayload,
} from "@mobile/account/exploreDealsResource";
import type { BrandDirectoryStore } from "@mobile/screens/discovery/discoveryTypes";
import type { OfferListResponse } from "@mobile/api/catalogTypes";
import {
  resolveShopTerms,
  type CategoryPolicyPayload,
  type ShopTermsViewModel,
} from "@mobile/account/policyResource";
import {
  activateManualTrackingLink,
  affiliateMintSource,
  mintFallbackFingerprint,
  mintUserTrackingLink,
  registerXtraClick,
  shouldReportMintFallbackException,
  type MintFallbackDetail,
  type MintFallbackReason,
} from "@mobile/api/affiliateDeeplink";
import {
  FROZEN_SHOP_COPY,
  FROZEN_SHOP_HOME_HREF,
  frozenTrackingShouldReturnHome,
  inactiveShopShouldReturnHome,
  merchantHttpStatus,
} from "@mobile/features/frozenShopUx";
import {
  canResumeMintOnSession,
  decideShopNowPath,
} from "@mobile/features/firstShopPath";
import {
  decideMintRecovery,
  isAutoRetryableMintFailure,
} from "@mobile/features/mintRetry";
import { mapPublicShopCoupons } from "@mobile/api/shopCouponMapper";
import { useProgrammeShopLinks } from "@mobile/api/programmeShopLinks";
import type { ProgrammeShopLink } from "@mobile/api/programmeShopLinksModel";
import type { ShopCoupon } from "@mobile/api/shopCouponTypes";
import { listedRateOutcome } from "@mobile/api/compareRank";
import {
  mapMerchantOfferToShopDetail,
  UNNAMED_SHOP_NAME,
  type ShopCompetitorRateLabel,
} from "@mobile/api/merchantMapper";
import { formatPercentValue } from "@mobile/api/offerCashbackFormat";
import { formatUpsizeEndDate } from "@mobile/api/upsizeEndDate";
import { resolveListRate } from "@mobile/components/v2/shops/shopListV2Model";
import { CompareShopSection } from "@mobile/screens/compare/CompareShopSection";
import { CompareVsCard } from "@mobile/screens/compare/CompareVsCard";
import { compareCopy } from "@mobile/screens/compareCopy";
import { getMobileEnv } from "@mobile/config/env";
import {
  isCompareEnabled,
  isInvolveXtraShopsEnabled,
  isWebMcpEnabled,
} from "@mobile/config/featureFlags";
import { useMarketCompareEnabled } from "@mobile/navigation/appChrome";
import { DESIGN_MIX_LEGACY_DOCK_HEIGHT, isDesignMixOn } from "@mobile/design/designMix";
import { ShopDetailV2Body } from "@mobile/screens/v2/shop/ShopDetailV2Body";
import { ShopDetailV2Skeleton } from "@mobile/screens/v2/shop/ShopDetailV2Skeleton";
import { ShopV2CashbackTips } from "@mobile/screens/v2/shop/ShopV2CashbackTips";
import { ShopV2QuestCard } from "@mobile/screens/v2/shop/ShopV2QuestCard";
import { ShopV2ReferralCard } from "@mobile/screens/v2/shop/ShopV2ReferralCard";
import { ShopV2RelatedBrands } from "@mobile/screens/v2/shop/ShopV2RelatedBrands";
import { ActivateConfirmSheet } from "@mobile/webmcp/ActivateConfirmSheet";
import { getWebMcpSession, useWebMcpSnapshot } from "@mobile/webmcp/session";
import type {
  CashbackActivationLastStage,
  MintRetryStage,
} from "@gogocash/analytics-schema";
import {
  trackAffiliateLinkFailed,
  trackAffiliateLinkOpened,
  trackCashbackActivationAbandoned,
  trackCashbackActivationStarted,
  trackMintRetryAttempted,
  trackMintRetryFailed,
  trackMintRetrySucceeded,
  type CashbackActivationDetailArgs,
} from "@mobile/analytics/events";
import { captureHandledException } from "@mobile/observability/client";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { getSharedSessionStore } from "@mobile/auth/sharedSessionStore";
import {
  mobileSessionMatchesIdentity,
  resolveMobileSessionIdentity,
  type MobileSessionIdentity,
} from "@mobile/auth/session";
import { isMerchantOfferResponse } from "@mobile/api/merchantTypes";
import { referralCashBonusPercent, useReferralProgramme } from "@mobile/api/referralProgramme";
import {
  buildReferralCardCopy,
  type ReferralCardCopy,
} from "@mobile/api/referralBonusCopy";
import { buildLoginRedirectWithCallback } from "@mobile/auth/routeGuard";
import {
  clearPendingShopNowIntent,
  consumePendingShopNowIntentDetails,
  peekPendingShopNowIntent,
  setPendingShopNowIntent,
} from "@mobile/auth/shopNowIntent";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { BrandCard } from "@mobile/components/BrandCard";
import { CustomerDesktopFooter } from "@mobile/components/CustomerDesktopFooter";
import { CustomerDesktopFooterSlot } from "@mobile/components/CustomerDesktopFooterSlot";
import { CustomerMobileBottomNav } from "@mobile/components/CustomerMobileBottomNav";
import { DualPaneLayout } from "@mobile/components/layout/DualPaneLayout";
import { ShopDualPaneList } from "@mobile/components/layout/ShopDualPaneList";
import { bottomNavScrollProps } from "@mobile/components/bottomNavScrollCollapse";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { usePullToRefresh } from "@mobile/hooks/usePullToRefresh";
import { useWindowLayout } from "@mobile/hooks/useWindowLayout";
import { ShopCashbackTipsPanel } from "@mobile/components/shop/ShopCashbackTipsPanel";
import { ShopCouponDeals } from "@mobile/components/shop/ShopCouponDeals";
import {
  ShopRedirectOverlay,
  type PendingRedirectTimeout,
} from "@mobile/components/ShopRedirectOverlay";
import {
  isRetryableMintFailureKind,
  mintFailureKind,
  type MintFailureKind,
} from "@mobile/features/mintFailureKind";
import { requestLegalAcceptancePrompt } from "@mobile/legal/legalAcceptanceRecheck";
import { Skeleton, SkeletonText } from "@mobile/components/Skeleton";
import { useToast } from "@mobile/hooks/useToast";
import { useCopy } from "@mobile/i18n/useCopy";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { openTrackedDestination } from "@mobile/lib/openTrackedDestination";
import {
  getDesktopShellOffset,
  getResponsiveHomeLayoutMetrics,
  mobileShellLayout,
  webShopDetailGroceryGalaxy,
  getScaledCompactBrandCardMetrics,
} from "@mobile/design/webDesignParity";
import { useCatalogCountry } from "@mobile/i18n/useCatalogCountry";
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, shadows, spacing, typography } from "@mobile/theme/tokens";
import { sectionHeaderStyle } from "@mobile/theme/sectionHeader";
import type { ShopDetail } from "@mobile/screens/customerShopDetail/shopDetailModel";
import { translateTrackingDetail } from "@mobile/screens/customerShopDetail/ShopTrackingPeriod";
import { useShopShare } from "@mobile/screens/customerShopDetail/useShopShare";
import { ShopLinksSection } from "@mobile/screens/customerShopDetail/ShopLinksSection";
import { BrandGuideBody } from "@mobile/screens/guide/brand/BrandGuide";
import { brandGuideSampleCoupons } from "@mobile/screens/guide/brand/brandGuideModel";

const shopBannerAssets = {
  "home-side-watch": sideWatchImage,
} as const;

const questBannerAssets = {
  "quest-banner-en": questBannerImage,
} as const;

type TrackingStep = ShopDetail["trackingPeriod"][number];

function shopActivationDetail(
  shop: Pick<ShopDetail, "brand">,
  liveXtra: boolean,
  xtraShopId?: number,
): CashbackActivationDetailArgs {
  return {
    brandName: shop.brand,
    inventoryKind: liveXtra ? "xtra_shop" : "offer",
    ...(liveXtra && xtraShopId != null ? { shopId: xtraShopId } : {}),
  };
}

/** Route identity for cancelling a web click-out that outlives its shop screen. */
function currentClickoutRoute(): string | null {
  if (Platform.OS !== "web") return null;
  if (typeof window === "undefined" || !window.location) return null;
  return `${window.location.pathname}${window.location.search}`;
}

/**
 * #5242 review N1: a stall timer is set for 12 s after the web navigation. One
 * that runs later than this was frozen with a hidden or suspended tab, so it
 * never retries.
 */
const STALL_RETRY_LATE_AFTER_MS = 20_000;

export function CustomerShopDetailScreen({
  shopId,
  isXtra = false,
  xtraShopId,
}: {
  shopId?: string;
  /** #711 — Involve Xtra shop: "Shop Now" calls registerXtraClick with the
   * xtraShopId; the API loads the shop's pre-minted link and adds the member
   * tag (#3130), so no per-user mint and the generate cap stays untouched. */
  isXtra?: boolean;
  /** Exact Involve row, distinct from the parent Offer id in `shopId`. */
  xtraShopId?: number;
}) {
  // #1874 leftover — Explore is dark when the flag is off. The route already
  // drops `?xtra=1`; Shop Now must not keep registering if a caller still
  // passes `isXtra`.
  const liveXtra = isXtra && isInvolveXtraShopsEnabled();
  const styles = useThemedStyles(createShopDetailScreenStyles);
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { isAuthed, ready: authReady } = useAuthGuardSession();
  const { width } = useWindowDimensions();
  const windowLayout = useWindowLayout();
  const tc = useCopy();
  const toast = useToast();
  const homeLayout = getResponsiveHomeLayoutMetrics(width);
  const desktopFooterHorizontalOffset = getDesktopShellOffset(width);
  const isDesktop = width >= mobileShellLayout.desktopBreakpoint;
  // Owner, 2026-09-05: a tablet gets the desktop hero card, not the phone one.
  // Only the card moves down to the tablet breakpoint; the page layout below
  // still switches at desktop.
  const wideSummaryCard = width >= mobileShellLayout.tabletBreakpoint;
  // canDualPane retained for foldable contract; shop dual-pane disabled for now to prevent mock "All Shops" directory bug.
  const embeddedInDualPane = false && windowLayout.canDualPane;
  const showBottomNav = !isDesktop && !embeddedInDualPane;
  // Local design mix: the new shop page on the old base. Presentation only, in
  // its own files under screens/v2/shop; everything it calls back into stays in
  // this controller. Desktop is always legacy.
  const showShopBodyV2 =
    isDesignMixOn("shopPage") && !isDesktop && !embeddedInDualPane;
  const fixtureShop = webShopDetailGroceryGalaxy;
  const [redirecting, setRedirecting] = useState(false);
  const [redirectFailed, setRedirectFailed] = useState(false);
  // #1251: whether the LAST mint failure is worth retrying. Kept separate from
  // `redirectFailed` because the wall is shown for every failure, but only a
  // transient one may advertise recovery.
  const [failureKind, setFailureKind] = useState<MintFailureKind | null>(null);
  const [retryExhausted, setRetryExhausted] = useState(false);
  const [pendingEpoch, setPendingEpoch] = useState(0);
  // Shop Now could not open the shop: one failure haptic each time the
  // fail-closed wall appears (mint refused, open refused, or the account
  // changed mid-redirect). Try again clears it, so a second failure buzzes again.
  useEffect(() => {
    if (redirectFailed) playHaptic("saveFailed");
  }, [redirectFailed]);
  // The exact click-out to re-run on "Try again". Each begin* path stores its
  // own re-invocation here so a retry reproduces that path (shop mint / coupon
  // / manual / Xtra) rather than collapsing them into one generic remint.
  const retryRedirectRef = useRef<(() => void) | null>(null);
  const merchantResource = useCustomerAccountResource({
    fixtureData: fixtureShop,
    merchantId: shopId ?? fixtureShop.id,
    resourceId: "merchant",
  });
  // Live merchant identity (name/category/cashback) overlays the fixture's
  // static product copy; fixtures mode rejects the guard and stays unchanged.
  const liveOffer = isMerchantOfferResponse(merchantResource.data)
    ? merchantResource.data
    : null;
  // #2840 — a backend answer that is not an offer doc shows the empty state;
  // it must never fall through to the demo shop ("Grocery Galaxy", 26.5%).
  const liveOfferMissing =
    merchantResource.source === "backend" &&
    merchantResource.status === "ready" &&
    liveOffer === null;
  const merchantReady =
    merchantResource.status === "ready" && !liveOfferMissing;
  const shop: ShopDetail = liveOffer
    ? mapMerchantOfferToShopDetail(liveOffer, fixtureShop, {
        unnamedShopName: tc(UNNAMED_SHOP_NAME),
      })
    : fixtureShop;
  useEffect(() => {
    if (
      Platform.OS !== "web" ||
      typeof document === "undefined" ||
      !merchantReady
    ) {
      return;
    }

    const previousTitle = document.title;
    // #3129 — the hero's rule: the member rate, or no figure.
    const headlineRate = resolveListRate(shop.cashback);
    document.title = headlineRate
      ? `${shop.brand} — Cashback up to ${headlineRate}`
      : `${shop.brand} — Earn cashback`;

    return () => {
      document.title = previousTitle;
    };
  }, [merchantReady, shop.brand, shop.cashback]);
  // Dynamic "Share & earn {n}%" copy, from the same offer read the referral
  // screen uses (the rate the payout engine runs on), and only while the admin
  // bonus switch is on (#3101). Off, unknown or still loading, the card is not
  // drawn: it has no other promise to make, and the fixture's figure must never
  // stand in for the live one.
  const referralBonusPercent = referralCashBonusPercent(useReferralProgramme());
  const referralCopy =
    referralBonusPercent === null
      ? null
      : buildReferralCardCopy(referralBonusPercent, shop.referral);
  const policyResource = useCustomerAccountResource<
    CategoryPolicyPayload | null,
    CategoryPolicyPayload
  >({
    enabled:
      Boolean(shop.policyCategoryId) &&
      merchantResource.source === "backend" &&
      liveOffer !== null,
    fixtureData: null,
    merchantId: shop.policyCategoryId ?? "policy-unset",
    resourceId: "policyCategory",
  });
  const couponResource = useCustomerAccountResource<never[], unknown>({
    enabled: merchantReady && merchantResource.source === "backend",
    fixtureData: [],
    merchantId: shop.id,
    resourceId: "merchantCoupons",
  });
  // Pull to refresh: the shop and its coupons read again, the spinner up until both are in.
  const shopPull = usePullToRefresh(() => Promise.all([merchantResource.retry(), couponResource.retry()]));
  const { colors: themeColors } = useTheme();
  const coupons = mapPublicShopCoupons(couponResource.data);
  // #2835 (D15): the programme's shops inside Shopee or Lazada, read only for
  // a live partner programme (not a manual offer, not an Xtra shop page). The
  // server lists none while SHOP_LINKS_MEMBER_ENABLED is off, and the page is
  // then exactly as before.
  const shopLinks = useProgrammeShopLinks({
    enabled:
      merchantReady &&
      merchantResource.source === "backend" &&
      shop.source !== "manual" &&
      !liveXtra,
    merchantId: shop.merchantId,
    offerId: shop.offerId,
    source: affiliateMintSource(shop.source),
  });
  const shopTerms = resolveShopTerms({
    customTerms: shop.customTerms,
    fallback: shop.terms,
    noteToUser: shop.noteToUser,
    policyPayload: policyResource.data,
    source: merchantResource.source,
  });

  // Share the shop: its own page with the member's invite code (see useShopShare).
  const shopShare = useShopShare(shop);
  const handleShareReferral = shopShare.onShare;

  // Mint the per-user tracked link while the redirect overlay plays:
  // the raw tracking_link carries no aff_sub, so conversions through it cannot
  // credit the buyer. Mint failures stay on GoGoCash (Stay / retry / Review
  // Terms). Shop Now never opens an unattributed merchant URL.
  const session = useMobileSessionSnapshot();
  const webmcp = useWebMcpSnapshot();
  const snapshotIdentity = resolveMobileSessionIdentity(session);
  const hasSessionIdentity = Boolean(snapshotIdentity);
  const screenOwnerRef = useRef(snapshotIdentity);
  if (!screenOwnerRef.current && snapshotIdentity) {
    screenOwnerRef.current = snapshotIdentity;
  }
  type ClickoutAttempt = {
    identity: MobileSessionIdentity;
    route: string | null;
    /**
     * Set when the member closes this attempt on purpose: Stay on GoGoCash,
     * Go back, or Review Terms. A mint that settles after that changes
     * nothing: no overlay, no retry, no navigation, no login detour.
     */
    dismissed: boolean;
    /**
     * This attempt's own mint failure. Kept on the attempt, not on the
     * screen, so a late fallback from an earlier attempt never steers the
     * attempt on screen now.
     */
    failure: { reason: MintFallbackReason; status?: number } | null;
  };
  const clickoutAttemptRef = useRef<ClickoutAttempt | null>(null);
  const mintedLinkRef = useRef<Promise<string | null> | null>(null);
  const clickoutInFlightRef = useRef(false);
  // Guards a double-open when the awaited mint and an explicit fallback race.
  // Reset at the start of every redirect.
  const redirectOpenedRef = useRef(false);
  // Activation funnel timing for D9 affiliate click-out telemetry.
  const activationStartedAtRef = useRef<number | null>(null);
  const autoRetriesUsedRef = useRef(0);
  const retryTerminalRef = useRef<"none" | "succeeded" | "failed">("none");
  const retryExhaustedRef = useRef(false);
  const exhaustedLastStageRef = useRef<CashbackActivationLastStage>("mint_failed");
  const lastRetryStageRef = useRef<MintRetryStage>("affiliate_link_failed");
  const lastRetryReasonRef = useRef("unknown");
  const pendingEpochRef = useRef(0);
  // #5242 review N1 (web): when this attempt's navigation was issued, and
  // whether the page was hidden after it, which means the browser handed the
  // link to the merchant's app and kept this page.
  const navigationIssuedAtRef = useRef<number | null>(null);
  const navigationLeftRef = useRef(false);
  type LoginResume =
    | { kind: "shop" }
    | { kind: "coupon"; couponId: string }
    | { kind: "shop_link" };
  const loginResumeRef = useRef<LoginResume>({ kind: "shop" });

  const isStaleClickout = (attempt: ClickoutAttempt) =>
    clickoutAttemptRef.current !== attempt ||
    currentClickoutRoute() !== attempt.route;

  const abandonStaleClickout = () => {
    setRedirecting(false);
    setRedirectFailed(false);
    setFailureKind(null);
    redirectOpenedRef.current = false;
    clickoutInFlightRef.current = false;
    if (activationStartedAtRef.current !== null) {
      trackCashbackActivationAbandoned(null, {
        brandId: shop.id,
        lastStage: "redirect_left_screen",
        elapsedMs: Date.now() - activationStartedAtRef.current,
      });
    }
  };

  // Navigate to one already-resolved, already-minted destination exactly once.
  // Reached only with a non-null mint receipt (`openMerchantUrl` below), so the
  // fail-closed invariant holds by construction: no navigation primitive is
  // invoked anywhere else, and nothing is pre-opened that a mint failure would
  // have to clean up.
  const openDestination = async (
    destination: string | null,
    attempt: ClickoutAttempt,
  ) => {
    if (redirectOpenedRef.current) return;
    if (!destination) return;
    // #5242: a link minted after the member closed this attempt never opens.
    if (attempt.dismissed) return;
    if (isStaleClickout(attempt)) {
      abandonStaleClickout();
      return;
    }
    const requestIdentity = attempt.identity;
    const sessionStore = await getSharedSessionStore();
    if (
      !sessionStore ||
      !mobileSessionMatchesIdentity(
        await sessionStore.getSession(),
        requestIdentity,
      )
    ) {
      setRedirectFailed(true);
      setFailureKind("unrecoverable");
      clickoutInFlightRef.current = false;
      trackAffiliateLinkFailed(null, {
        brandId: shop.id,
        brandName: shop.brand,
        failureStage: "open",
        failureReason: "session_identity_changed",
      });
      const identityFingerprint =
        "affiliate_open_failed:session_identity_changed";
      captureHandledException(new Error(identityFingerprint), {
        offerId: shop.offerId,
        merchantId: shop.merchantId,
        $exception_fingerprint: identityFingerprint,
      });
      return;
    }
    if (attempt.dismissed) return;
    if (isStaleClickout(attempt)) {
      abandonStaleClickout();
      return;
    }
    redirectOpenedRef.current = true;
    setRedirectFailed(false);
    const timeToOpenMs =
      activationStartedAtRef.current == null
        ? undefined
        : Date.now() - activationStartedAtRef.current;
    // The ONLY navigation primitive on this path. It never calls window.open:
    // WebKit revoked transient activation across the awaited mint above, so a
    // popup here is blocked ~100% of the time on iOS Safari — and window.open
    // reports that by returning null rather than throwing, which is why the old
    // `catch` was structurally unreachable and a blocked member was recorded as
    // a successful click-out (#1405). See lib/openTrackedDestination.ts.
    const outcome = await openTrackedDestination(destination);
    if (outcome.ok) {
      // #1405 — on web the navigation replaces THIS document, so the overlay
      // stays mounted through it ("Moving to {brand} . . ."): tearing it down
      // here would flash the shop page for the whole merchant TTFB. Native
      // hands off to another app and the member returns to this screen, so it
      // still hides. Either way the hide moved BEHIND the navigation, so an
      // open failure now renders the wall instead of an event into a dismissed
      // overlay.
      if (Platform.OS !== "web") {
        setRedirecting(false);
      } else {
        // #5242: the stall timer counts from this navigation, not from the tap.
        // A mint that took 11 s must not make a page that only just started
        // loading the merchant look stalled one second later.
        navigationIssuedAtRef.current = Date.now();
        navigationLeftRef.current = false;
        restartStallTimer();
      }
      trackAffiliateLinkOpened(null, {
        brandId: shop.id,
        openMethod: outcome.method,
        timeToOpenMs,
        ...shopActivationDetail(shop, liveXtra, xtraShopId),
      });
      if (
        autoRetriesUsedRef.current > 0 &&
        retryTerminalRef.current === "none"
      ) {
        retryTerminalRef.current = "succeeded";
        trackMintRetrySucceeded(null, {
          stage: lastRetryStageRef.current,
          reason: lastRetryReasonRef.current,
        });
      }
      clickoutInFlightRef.current = false;
      return;
    }
    // Genuinely reachable now, on both platforms: a native openURL rejection or
    // a web location.assign throw. Show the same fail-closed wall a mint
    // failure shows and HOLD the single-flight guard: `retryFailedRedirect` is
    // the sole releaser, exactly as on the mint-failure path.
    redirectOpenedRef.current = false;
    trackAffiliateLinkFailed(null, {
      brandId: shop.id,
      brandName: shop.brand,
      failureStage: "open",
      failureReason: outcome.reason,
    });
    // An open-stage failure on a money path must reach error tracking, not only
    // the funnel — same precedent as reportMintFallback below.
    const openFingerprint = `affiliate_open_failed:${outcome.reason}`;
    captureHandledException(
      new Error(openFingerprint, { cause: outcome.cause }),
      {
        offerId: shop.offerId,
        merchantId: shop.merchantId,
        $exception_fingerprint: openFingerprint,
      },
    );
    // #5242: an open failure is never retried without a tap. A blocked
    // navigation (a sandboxed frame, no window, an unusable URL) fails the
    // same way again, and every retry mints again. Try again stays on the wall.
    const recovery = applyMintRecovery({
      stage: "affiliate_link_failed",
      reason: outcome.reason,
      retryable: false,
    });
    if (recovery !== "show") return;
    setRedirectFailed(true);
    setFailureKind("transient");
  };

  // Redirect the moment the mint resolves. A failed/slow mint holds the overlay
  // in its disclosed fail-closed state; it never opens the raw link by default.
  const openMerchantUrl = async (attempt: ClickoutAttempt) => {
    const minted = await (mintedLinkRef.current ?? Promise.resolve(null));
    if (minted) {
      getWebMcpSession().markMinted(shop.id);
      await openDestination(minted, attempt);
      return;
    }
    // #5242: the member closed this attempt while its mint was running (Stay on
    // GoGoCash). A failure that arrives now must not re-open the overlay,
    // retry, or send them to /login, and must not file a second funnel row:
    // the attempt was filed when it was closed.
    if (attempt.dismissed) return;
    if (isStaleClickout(attempt)) {
      abandonStaleClickout();
      return;
    }
    const failure = attempt.failure;
    // A null mint that named no reason stays on the unrecoverable wall.
    // Auto-retry only runs for a classified, retryable failure.
    if (!failure) {
      if (!redirectOpenedRef.current) setRedirectFailed(true);
      return;
    }
    const reason = failure.reason;
    const needsLogin = reason === "missing_auth" || reason === "unauthorized";
    const recovery = applyMintRecovery({
      stage: needsLogin ? "login_required" : "affiliate_link_failed",
      reason,
      // #5242: only a transient failure retries without a tap. A provider
      // failure keeps the manual Try again (see isAutoRetryableMintFailure).
      retryable: needsLogin
        ? false
        : isAutoRetryableMintFailure(reason, failure.status),
    });
    if (recovery !== "show") return;
    if (!redirectOpenedRef.current) {
      setRedirectFailed(true);
    }
  };

  // #5242: one reporter per attempt. The failure is recorded on that attempt, so
  // a late fallback from an attempt the member already closed cannot relabel
  // the wall of the attempt on screen now.
  const mintFallbackReporter = (attempt: ClickoutAttempt) => (
    reason: MintFallbackReason,
    detail?: MintFallbackDetail,
  ) => {
    attempt.failure = {
      reason,
      ...(typeof detail?.status === "number" ? { status: detail.status } : {}),
    };
    if (!attempt.dismissed) {
      setFailureKind(mintFailureKind(reason, detail?.status));
    }
    if (frozenTrackingShouldReturnHome(reason, detail?.status)) {
      toast.show(tc(FROZEN_SHOP_COPY));
      router.replace(FROZEN_SHOP_HOME_HREF as never);
    }
    trackAffiliateLinkFailed(null, {
      brandId: shop.id,
      brandName: shop.brand,
      failureStage: "mint",
      failureReason: reason,
    });
    // Restore the error-tracking signal removed in 3707904 for provider/server
    // faults. Fail-closed click-out still always emits affiliate_link_failed.
    // Member/device outcomes (offline, timeout, Terms, unsigned-in, our own
    // rate limit) stay off Error Tracking — they have no stack to fix.
    // shouldReportMintFallbackException owns that split (unit-tested).
    if (!shouldReportMintFallbackException(reason, detail)) {
      return;
    }
    const fingerprint = mintFallbackFingerprint(reason, detail);
    captureHandledException(new Error(fingerprint), {
      offerId: shop.offerId,
      merchantId: shop.merchantId,
      $exception_fingerprint: fingerprint,
      ...(typeof detail?.status === "number" ? { status: detail.status } : {}),
      ...(detail?.code ? { code: detail.code } : {}),
      // Which RateLimitGuard bucket rejected + its retry window (#1243). Carried
      // as context, not folded into the fingerprint: it decides the fix per
      // occurrence (per-member cap vs shared-budget defect) without fragmenting
      // the `:self` issue into a bucket per label.
      ...(detail?.bucket ? { rate_limit_bucket: detail.bucket } : {}),
      ...(typeof detail?.retryAfterSeconds === "number"
        ? { retry_after_seconds: detail.retryAfterSeconds }
        : {}),
    });
  };

  const beginShopNowRedirect = () => {
    if (clickoutInFlightRef.current) return;
    const requestIdentity = screenOwnerRef.current;
    if (
      !requestIdentity ||
      !mobileSessionMatchesIdentity(session, requestIdentity)
    ) {
      return;
    }
    const attempt: ClickoutAttempt = {
      identity: requestIdentity,
      route: currentClickoutRoute(),
      dismissed: false,
      failure: null,
    };
    const reportMintFallback = mintFallbackReporter(attempt);
    clickoutAttemptRef.current = attempt;
    clickoutInFlightRef.current = true;
    redirectOpenedRef.current = false;
    setRedirectFailed(false);
    setFailureKind(null);
    setRetryExhausted(false);
    retryExhaustedRef.current = false;
    loginResumeRef.current = { kind: "shop" };
    retryRedirectRef.current = beginShopNowRedirect;
    // Manual catalogue identity is authoritative over the route's query marker:
    // `?xtra=1` is client-controlled and must never route a synthetic manual id
    // into Xtra registration.
    if (shop.source === "manual") {
      // Admin-curated offers already contain a publisher tracking link. Their
      // catalogue ids are synthetic, so sending them to Involve's mint API
      // returns 422. The dedicated endpoint decorates the stored link and
      // persists a per-click attribution receipt without a paid provider call.
      mintedLinkRef.current = activateManualTrackingLink({
        apiUrl: getMobileEnv().apiUrl,
        offerId: shop.offerId,
        onFallback: reportMintFallback,
        requestIdentity,
      });
      setRedirecting(true);
      void openMerchantUrl(attempt);
      return;
    }
    // #711 REQ-ATTR-1/2 — an Involve Xtra shop reuses its pre-minted shop link
    // with a per-user `aff_sub` appended. No create-affiliate mint, so the Involve
    // 1,000-unique/30-day /deeplink/generate cap is never touched. #3130 — the API
    // loads that link from the Xtra row itself, so this keys on the row identity;
    // without one it falls through to the mint path.
    if (liveXtra && xtraShopId) {
      // Xtra reuses a pre-minted URL, so this local receipt is the only durable
      // proof tying a later conversion to this member. The API returns the
      // tracked URL decorated from the same authenticated owner as the receipt.
      // #1390 — this branch used to pass no `onFallback` and report a flat
      // `network_error` for every failure. That classes `transient`, so an Xtra
      // member behind a 428 Terms gate was told "Trying again usually works"
      // above a button that re-fired the same refusal forever, while the
      // consent wall sat unreachable behind `failureKind === "consent"`.
      let xtraFallbackReported = false;
      mintedLinkRef.current = registerXtraClick({
        apiUrl: getMobileEnv().apiUrl,
        offerId: shop.offerId,
        onFallback: (reason, detail) => {
          xtraFallbackReported = true;
          reportMintFallback(reason, detail);
        },
        requestIdentity,
        xtraShopId,
      }).then((attributed) => {
        if (!attributed) {
          trackAffiliateLinkFailed(null, {
            brandId: shop.id,
            brandName: shop.brand,
            failureStage: "register",
            failureReason: "xtra_click_registration_failed",
          });
          // Kept as the floor for the returns that name no cause — a missing
          // offer/shop id, or a deeplink that failed URL validation. Guarded
          // because `reportMintFallback` sets the failure kind and the last
          // writer wins: firing it unconditionally would relabel the consent
          // gate `onFallback` just classified back to a retryable transient.
          if (!xtraFallbackReported) reportMintFallback("network_error");
          return null;
        }
        return attributed;
      });
      setRedirecting(true);
      void openMerchantUrl(attempt);
      return;
    }
    mintedLinkRef.current = mintUserTrackingLink({
      apiUrl: getMobileEnv().apiUrl,
      deeplink: "",
      merchantId: shop.merchantId,
      offerId: shop.offerId,
      onFallback: reportMintFallback,
      requestIdentity,
      source: affiliateMintSource(shop.source),
    });
    setRedirecting(true);
    void openMerchantUrl(attempt);
  };

  const beginCouponRedirect = (coupon: ShopCoupon) => {
    if (!coupon.linkAvailable) return;
    if (clickoutInFlightRef.current) return;
    const requestIdentity = screenOwnerRef.current;
    if (
      !requestIdentity ||
      !mobileSessionMatchesIdentity(session, requestIdentity)
    ) {
      return;
    }
    const attempt: ClickoutAttempt = {
      identity: requestIdentity,
      route: currentClickoutRoute(),
      dismissed: false,
      failure: null,
    };
    const reportMintFallback = mintFallbackReporter(attempt);
    clickoutAttemptRef.current = attempt;
    clickoutInFlightRef.current = true;
    redirectOpenedRef.current = false;
    setRedirectFailed(false);
    setFailureKind(null);
    setRetryExhausted(false);
    retryExhaustedRef.current = false;
    loginResumeRef.current = { kind: "coupon", couponId: coupon.id };
    // Capture THIS coupon so a retry re-runs the coupon click-out.
    retryRedirectRef.current = () => beginCouponRedirect(coupon);
    mintedLinkRef.current = mintUserTrackingLink({
      apiUrl: getMobileEnv().apiUrl,
      // #3130 — a no-code coupon's only destination was the offer's own partner
      // link, which the public read no longer sends. Always a general mint.
      deeplink: "",
      merchantId: shop.merchantId,
      offerId: shop.offerId,
      onFallback: reportMintFallback,
      requestIdentity,
      source: affiliateMintSource(shop.source),
    });
    setRedirecting(true);
    void openMerchantUrl(attempt);
  };

  // #2835 (D15): one shop inside Shopee or Lazada. The same click-out as Shop
  // Now (overlay, fail-closed wall, Try again), but the member mint opens that
  // shop's own page, so the partner can count the order as same-shop.
  const beginShopLinkRedirect = (shopLink: ProgrammeShopLink) => {
    if (clickoutInFlightRef.current) return;
    const requestIdentity = screenOwnerRef.current;
    if (
      !requestIdentity ||
      !mobileSessionMatchesIdentity(session, requestIdentity)
    ) {
      return;
    }
    const attempt: ClickoutAttempt = {
      identity: requestIdentity,
      route: currentClickoutRoute(),
      dismissed: false,
      failure: null,
    };
    const reportMintFallback = mintFallbackReporter(attempt);
    clickoutAttemptRef.current = attempt;
    clickoutInFlightRef.current = true;
    redirectOpenedRef.current = false;
    setRedirectFailed(false);
    setFailureKind(null);
    setRetryExhausted(false);
    retryExhaustedRef.current = false;
    loginResumeRef.current = { kind: "shop_link" };
    // Capture THIS shop so a retry re-opens the same shop page, never the home page.
    retryRedirectRef.current = () => beginShopLinkRedirect(shopLink);
    mintedLinkRef.current = mintUserTrackingLink({
      apiUrl: getMobileEnv().apiUrl,
      deeplink: shopLink.shopUrl,
      merchantId: shop.merchantId,
      offerId: shop.offerId,
      onFallback: reportMintFallback,
      requestIdentity,
      source: affiliateMintSource(shop.source),
    });
    setRedirecting(true);
    void openMerchantUrl(attempt);
  };

  const resetAutoRetryBudget = () => {
    autoRetriesUsedRef.current = 0;
    retryTerminalRef.current = "none";
  };

  const clearRetryWall = () => {
    setRetryExhausted(false);
    retryExhaustedRef.current = false;
  };

  // Restarts the overlay's 12 s stall timer: `pendingEpoch` is in its deps.
  const restartStallTimer = () => {
    pendingEpochRef.current += 1;
    setPendingEpoch(pendingEpochRef.current);
  };

  const routeLoginThenMint = (resume: LoginResume) => {
    const decision = decideMintRecovery({
      stage: "login_required",
      retriesUsed: 0,
      isGuest: true,
      retryable: false,
    });
    if (decision !== "login_then_mint") return;

    trackCashbackActivationAbandoned(null, {
      brandId: shop.id,
      lastStage: "login_required",
      elapsedMs:
        activationStartedAtRef.current == null
          ? undefined
          : Date.now() - activationStartedAtRef.current,
    });

    if (resume.kind === "coupon") {
      setPendingShopNowIntent(shop.id, { couponId: resume.couponId });
    } else if (resume.kind === "shop_link") {
      // No resume of this shop page after sign-in. Drop any older Shop Now
      // intent so login never opens the offer home in its place.
      clearPendingShopNowIntent();
    } else {
      setPendingShopNowIntent(shop.id);
    }

    const callback =
      resume.kind === "shop" && liveXtra && xtraShopId
        ? `/shop/${shop.id}?xtra=1&xtraShopId=${encodeURIComponent(String(xtraShopId))}`
        : `/shop/${shop.id}`;

    setRedirecting(false);
    setRedirectFailed(false);
    setFailureKind(null);
    clearRetryWall();
    clickoutInFlightRef.current = false;
    redirectOpenedRef.current = false;
    router.push(buildLoginRedirectWithCallback(callback) as never);
  };

  const replayClickout = () => {
    const retry = retryRedirectRef.current;
    if (!retry) return;
    setRedirectFailed(false);
    setFailureKind(null);
    clearRetryWall();
    clickoutInFlightRef.current = false;
    retry();
  };

  const noteRetryFailed = (stage: MintRetryStage, reason: string) => {
    if (autoRetriesUsedRef.current < 1) return;
    if (retryTerminalRef.current === "failed") return;
    retryTerminalRef.current = "failed";
    trackMintRetryFailed(null, { stage, reason });
    retryExhaustedRef.current = true;
    setRetryExhausted(true);
    exhaustedLastStageRef.current =
      stage === "redirect_stalled" ? "redirect_stalled" : "mint_failed";
  };

  const startAutoRetry = (stage: MintRetryStage, reason: string) => {
    autoRetriesUsedRef.current += 1;
    retryTerminalRef.current = "none";
    lastRetryStageRef.current = stage;
    lastRetryReasonRef.current = reason;
    restartStallTimer();
    trackMintRetryAttempted(null, { stage, reason });
    replayClickout();
  };

  const applyMintRecovery = (input: {
    stage: "affiliate_link_failed" | "redirect_stalled" | "login_required";
    reason: string;
    retryable: boolean;
  }): "retrying" | "routed" | "show" => {
    const decision = decideMintRecovery({
      stage: input.stage,
      retriesUsed: autoRetriesUsedRef.current,
      isGuest: !isAuthed,
      retryable: input.retryable,
    });
    const retryStage: MintRetryStage =
      input.stage === "redirect_stalled"
        ? "redirect_stalled"
        : "affiliate_link_failed";
    if (decision === "login_then_mint") {
      // #5242: an automatic retry that ends in the login detour still gets its
      // terminal event, or the funnel holds a retry that neither succeeded
      // nor failed.
      if (
        autoRetriesUsedRef.current > 0 &&
        retryTerminalRef.current === "none"
      ) {
        retryTerminalRef.current = "failed";
        trackMintRetryFailed(null, { stage: retryStage, reason: input.reason });
      }
      routeLoginThenMint(loginResumeRef.current);
      return "routed";
    }
    if (decision === "auto_retry") {
      startAutoRetry(retryStage, input.reason);
      return "retrying";
    }
    noteRetryFailed(retryStage, input.reason);
    return "show";
  };

  /**
   * The overlay's 12 s timer fired. Since #5242 the timer restarts at every
   * web navigation, so once a link opened this runs 12 s after
   * `location.assign`, never 12 s after the tap.
   *
   * Only one state is a stall worth one more mint: a navigation was issued for
   * the attempt on screen, nothing is still in flight, and the page is still
   * here and visible. Every other state shows "Stay on GoGoCash", exactly as
   * before the automatic retry existed: a mint still running, a native open
   * still in flight, an attempt that is gone or whose route changed, or a
   * hidden page.
   */
  const handlePendingTimeout = (): PendingRedirectTimeout => {
    const attempt = clickoutAttemptRef.current;
    const navigationIssued =
      redirectOpenedRef.current && !clickoutInFlightRef.current;
    const pageHidden =
      typeof document !== "undefined" && document.visibilityState === "hidden";
    // A timer that runs far later than it was set for was frozen with its tab,
    // so the member may have been at the merchant all along (#5242 review N1).
    const firedLate =
      navigationIssuedAtRef.current !== null &&
      Date.now() - navigationIssuedAtRef.current > STALL_RETRY_LATE_AFTER_MS;
    if (
      !navigationIssued ||
      !attempt ||
      isStaleClickout(attempt) ||
      pageHidden ||
      navigationLeftRef.current ||
      firedLate
    ) {
      return "show_escape";
    }
    const recovery = applyMintRecovery({
      stage: "redirect_stalled",
      reason: "redirect_timeout",
      retryable: true,
    });
    if (recovery === "retrying" || recovery === "routed") {
      return "retrying";
    }
    setFailureKind("transient");
    setRedirectFailed(true);
    return "show_continue";
  };

  const handleShopNow = () => {
    if (clickoutInFlightRef.current) {
      return;
    }

    const shopNowPath = decideShopNowPath({
      authReady,
      isAuthed,
      hasSessionIdentity,
    });
    if (shopNowPath === "wait") {
      return;
    }

    activationStartedAtRef.current = Date.now();
    trackCashbackActivationStarted(null, {
      brandId: shop.id,
      offerId: shop.offerId,
      cashbackRate: shop.cashback,
      source: liveXtra
        ? "shop_detail_xtra"
        : getWebMcpSession().isConfirmed(shop.id)
          ? "shop_detail_webmcp"
          : "shop_detail",
      ...shopActivationDetail(shop, liveXtra, xtraShopId),
    });

    switch (shopNowPath) {
      case "login_then_mint":
        routeLoginThenMint({ kind: "shop" });
        return;
      case "mint_on_session":
        resetAutoRetryBudget();
        beginShopNowRedirect();
        return;
      default: {
        const _exhaustive: never = shopNowPath;
        return _exhaustive;
      }
    }
  };

  const handleShopNowRef = useRef(handleShopNow);
  handleShopNowRef.current = handleShopNow;

  // WebMCP open_tracked_checkout re-runs Shop Now for THIS shop, so the opener
  // is registered under this shop's id and the session refuses it for any other
  // confirmed shop. Keyed on shop.id: the screen starts on the fixture shop and
  // swaps to the live one. The release removes only this screen's opener.
  useEffect(
    () =>
      getWebMcpSession().setCheckoutOpener(shop.id, () => {
        clickoutInFlightRef.current = false;
        handleShopNowRef.current();
      }),
    [shop.id],
  );

  const confirmWebMcpActivate = () => {
    getWebMcpSession().confirmActivate(shop.id);
    handleShopNow();
  };

  const webmcpSheet =
    isWebMcpEnabled() && webmcp.pendingConfirm?.shopId === shop.id ? (
      <ActivateConfirmSheet
        brand={shop.brand}
        cashback={shop.cashback}
        maxCap={shop.maxCap}
        maxCapCurrency={shop.maxCapCurrency}
        onCancel={() => getWebMcpSession().cancelStage()}
        onConfirm={confirmWebMcpActivate}
      />
    ) : null;

  const handleUseCoupon = (coupon: ShopCoupon) => {
    if (!coupon.linkAvailable) return;
    if (clickoutInFlightRef.current) return;

    const shopNowPath = decideShopNowPath({
      authReady,
      isAuthed,
      hasSessionIdentity,
    });
    if (shopNowPath === "wait") {
      return;
    }

    activationStartedAtRef.current = Date.now();
    trackCashbackActivationStarted(null, {
      brandId: shop.id,
      offerId: shop.offerId,
      cashbackRate: shop.cashback,
      source: "coupon",
      ...shopActivationDetail(shop, liveXtra, xtraShopId),
    });

    switch (shopNowPath) {
      case "login_then_mint":
        routeLoginThenMint({ kind: "coupon", couponId: coupon.id });
        return;
      case "mint_on_session":
        resetAutoRetryBudget();
        beginCouponRedirect(coupon);
        return;
      default: {
        const _exhaustive: never = shopNowPath;
        return _exhaustive;
      }
    }
  };

  const handleOpenShopLink = (shopLink: ProgrammeShopLink) => {
    if (clickoutInFlightRef.current) return;

    const shopNowPath = decideShopNowPath({
      authReady,
      isAuthed,
      hasSessionIdentity,
    });
    if (shopNowPath === "wait") {
      return;
    }

    activationStartedAtRef.current = Date.now();
    trackCashbackActivationStarted(null, {
      brandId: shop.id,
      offerId: shop.offerId,
      cashbackRate: shop.cashback,
      source: "shop_detail_shop_link",
      ...shopActivationDetail(shop, liveXtra, xtraShopId),
      destinationKind: "shop",
      destinationUrl: shopLink.shopUrl,
      shopName: shopLink.shopName,
    });

    switch (shopNowPath) {
      case "login_then_mint":
        // No resume of this shop page after sign-in: the member taps it again.
        // routeLoginThenMint clears any older Shop Now intent for shop_link.
        routeLoginThenMint({ kind: "shop_link" });
        return;
      case "mint_on_session":
        resetAutoRetryBudget();
        beginShopLinkRedirect(shopLink);
        return;
      default: {
        const _exhaustive: never = shopNowPath;
        return _exhaustive;
      }
    }
  };

  /**
   * Re-run the exact click-out that just failed (#1251).
   *
   * `clickoutInFlightRef` is still true here — the failure branch of
   * `openMerchantUrl` deliberately leaves it set so nothing else can start a
   * competing click-out while the wall is up. Releasing it is therefore part of
   * retrying, not a separate cleanup: without this the begin* guard would
   * swallow the retry silently and the button would look broken.
   */
  const retryFailedRedirect = () => {
    resetAutoRetryBudget();
    replayClickout();
  };

  /**
   * Close the mint wall and file why this activation attempt ended.
   *
   * `lastStage` is the ONLY thing that distinguishes the two ways out of the
   * wall, and #1398 turns on being able to count them apart: the whole point of
   * the consent remedy is that the ~18 blocked click-outs convert instead of
   * being abandoned, and a shared `mint_failed` makes the member who took the
   * remedy and the member who gave up the same row in the funnel. Same event
   * (this attempt really is over either way — the member must re-tap Shop Now
   * after accepting), distinguishing property.
   */
  const finishFailedRedirect = (lastStage: CashbackActivationLastStage) => {
    // #5242: the member chose to leave this attempt. Its mint may still be
    // running, and nothing it returns may re-open the overlay, retry or
    // navigate (openMerchantUrl and openDestination return early).
    if (clickoutAttemptRef.current) {
      clickoutAttemptRef.current.dismissed = true;
    }
    setRedirecting(false);
    setRedirectFailed(false);
    setFailureKind(null);
    clearRetryWall();
    clickoutInFlightRef.current = false;
    if (activationStartedAtRef.current !== null) {
      trackCashbackActivationAbandoned(null, {
        brandId: shop.id,
        lastStage,
        elapsedMs: Date.now() - activationStartedAtRef.current,
      });
    }
  };

  const cancelFailedRedirect = () =>
    finishFailedRedirect(
      retryExhaustedRef.current
        ? exhaustedLastStageRef.current
        : "mint_failed",
    );
  const stopWaitingForRedirect = () => finishFailedRedirect("redirect_stalled");

  /**
   * #1398 — the member tapped "Review Terms now" on a 428 consent wall.
   *
   * Asks the gate to present FIRST and only tears the wall down once at least
   * one gate has taken the request. The old order — teardown, then a
   * fire-and-forget broadcast — could not tell the difference between "the
   * Terms are on their way" and "nothing is listening", and unconditionally
   * removed the only thing on screen explaining the block. A member whose gate
   * was unmounted tapped a remedy and watched the screen go back to normal with
   * no notice, no wall, and no toast: the exact dead end this PR removes,
   * rebuilt one layer down. When the channel reports zero reach the wall stays
   * up, so the cause is still on screen, and the toast says why the remedy did
   * not open.
   *
   * Ordering within this handler is safe: both calls land in the same React
   * batch, so the teardown is still committed before the gate's notice paints —
   * which it has to be, because the overlay is zIndex 100 against the notice
   * layer's 80 and on react-native-web nothing between them opens a stacking
   * context. The teardown also releases `clickoutInFlightRef`, without which
   * the post-acceptance Shop Now re-tap is swallowed by the in-flight guard in
   * `beginShopNowRedirect`.
   *
   * The gate owns the other half of the promise: a request it accepts but
   * cannot present (status refetch failed) surfaces its own notice rather than
   * resolving to silence.
   */
  const reviewTermsForFailedRedirect = () => {
    if (requestLegalAcceptancePrompt() === 0) {
      toast.show(
        tc(
          "We could not open the Terms right now. Please try again in a moment.",
        ),
      );
      return;
    }
    finishFailedRedirect("mint_failed_terms_review");
  };

  /**
   * bfcache safety net for the web same-tab click-out (#1405).
   *
   * The overlay now stays mounted THROUGH the navigation, so an iOS Safari
   * Back that restores this document from the back/forward cache restores it
   * with `redirecting === true` and `redirectOpenedRef.current === true` — a
   * permanently stuck "Moving to {brand} . . ." that swallows every later tap
   * (`openDestination` returns immediately on the double-open guard, and
   * `clickoutInFlightRef` is still held on the failure paths).
   *
   * A non-bfcache back navigation remounts the component with initial state and
   * needs nothing; only the persisted restore does.
   *
   * Deliberately resets the same fields as `finishFailedRedirect` without
   * calling it: a bfcache restore is not an abandonment. Firing
   * `cashback_activation_abandoned` here would file a funnel row for a member
   * who already left for the merchant and came back, and #1398 turned on being
   * able to read `lastStage` honestly.
   */
  useEffect(() => {
    if (Platform.OS !== "web") return;
    if (typeof window === "undefined" || !window.addEventListener) return;
    const handlePageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      setRedirecting(false);
      setRedirectFailed(false);
      setFailureKind(null);
      redirectOpenedRef.current = false;
      clickoutInFlightRef.current = false;
    };
    window.addEventListener("pageshow", handlePageShow);
    return () => window.removeEventListener("pageshow", handlePageShow);
  }, []);

  /**
   * #5242 review N1: on web a browser can hand the merchant link to the
   * merchant's app and keep this page. A hide after the navigation means the
   * member left for the merchant: that attempt never takes the stall retry,
   * and when the page shows again the overlay closes quietly, as the native
   * AppState handler below does.
   */
  useEffect(() => {
    if (Platform.OS !== "web") return;
    if (typeof document === "undefined" || !document.addEventListener) return;
    const handleVisibility = () => {
      if (document.visibilityState === "hidden") {
        if (redirectOpenedRef.current) navigationLeftRef.current = true;
        return;
      }
      if (!navigationLeftRef.current) return;
      navigationLeftRef.current = false;
      setRedirecting(false);
      setRedirectFailed(false);
      setFailureKind(null);
      redirectOpenedRef.current = false;
      clickoutInFlightRef.current = false;
    };
    document.addEventListener("visibilitychange", handleVisibility);
    return () =>
      document.removeEventListener("visibilitychange", handleVisibility);
  }, []);

  useEffect(() => {
    if (Platform.OS === "web") return;
    const subscription = AppState.addEventListener("change", (next) => {
      if (next !== "active" || !redirectOpenedRef.current) return;
      setRedirecting(false);
      setRedirectFailed(false);
      setFailureKind(null);
      redirectOpenedRef.current = false;
      clickoutInFlightRef.current = false;
    });
    return () => subscription.remove();
  }, []);

  useEffect(
    () => () => {
      clickoutAttemptRef.current = null;
    },
    [],
  );

  useEffect(() => {
    if (
      !canResumeMintOnSession({
        authReady,
        isAuthed,
        hasSessionIdentity,
        merchantReady,
      })
    ) {
      return;
    }

    const pending = peekPendingShopNowIntent(shop.id);
    if (!pending) return;
    if (
      pending.couponId &&
      (couponResource.status !== "ready" || couponResource.source !== "backend")
    ) {
      return;
    }

    const intent = consumePendingShopNowIntentDetails(shop.id);
    if (!intent) return;
    resetAutoRetryBudget();
    if (intent.couponId) {
      const coupon = coupons.find(
        (candidate) =>
          candidate.id === intent.couponId &&
          candidate.codeEnabled === false &&
          candidate.linkAvailable,
      );
      if (coupon) beginCouponRedirect(coupon);
      return;
    }
    beginShopNowRedirect();
  }, [
    authReady,
    couponResource.source,
    couponResource.status,
    hasSessionIdentity,
    isAuthed,
    merchantReady,
    shop.id,
  ]);

  useEffect(() => {
    if (
      !inactiveShopShouldReturnHome({
        merchantStatus: merchantResource.status,
        merchantHttpStatus: merchantHttpStatus(merchantResource.error),
      })
    ) {
      return;
    }
    toast.show(tc(FROZEN_SHOP_COPY));
    router.replace(FROZEN_SHOP_HOME_HREF as never);
  }, [merchantResource.error, merchantResource.status, router, tc, toast]);

  // GoGoCompare placement. Both gates must hold; then the LISTED-rate outcome
  // decides which comparison card renders above Cashback Tracking Period:
  // CompareVsCard when we match or beat Shopback (plus a "Best rate now" tag on the rail),
  // or a quiet table (CompareShopSection) when Shopback lists more or our headline is unreadable.
  const compareLive = useMarketCompareEnabled();
  const compareVisible = isCompareEnabled() && compareLive;
  const shopbackLabel = shop.competitorRateLabels?.find(
    (row) => row.platform === "shopback",
  );
  const shopbackView: ShopbackRateView | null = shopbackLabel
    ? {
        rate:
          formatPercentValue(shopbackLabel.net_rate_percent) ??
          `${shopbackLabel.net_rate_percent}%`,
        asOf: shopbackLabel.as_of,
        caveat: shopbackLabel.caveat,
      }
    : null;
  const compareOutcome = listedRateOutcome({
    cashback: shop.cashback,
    shopback: shopbackLabel ?? null,
  });
  const compareDemoted =
    compareOutcome === "lose" || compareOutcome === "unknown";

  if (!merchantReady) {
    return (
      <CustomerAccountResourceState
        emptyBody={tc(
          "This merchant does not have active cashback details yet.",
        )}
        emptyTitle={tc("No merchant details yet")}
        loadingSkeleton={
          showShopBodyV2 ? <ShopDetailV2Skeleton /> : <ShopDetailSkeleton />
        }
        resource={
          liveOfferMissing
            ? { ...merchantResource, status: "empty" }
            : merchantResource
        }
        resourceLabel="merchant details"
      />
    );
  }

  const shopPageContent = (
    <>
      <ShopHero
        isDesktop={isDesktop}
        onShopNow={handleShopNow}
        shop={shop}
        wideSummaryCard={wideSummaryCard}
      />
      <View
        style={[styles.detailGrid, isDesktop ? styles.detailGridDesktop : null]}
      >
        <View
          style={[
            styles.leftColumn,
            isDesktop ? styles.leftColumnDesktop : null,
          ]}
        >
          <ShopCashbackRail
            bestRate={compareVisible && compareOutcome === "win"}
            shop={shop}
          />
          {compareVisible && !compareDemoted && shopbackView ? (
            <CompareVsCard
              beatsShopback={compareOutcome === "win"}
              gogoCashRate={shop.cashback}
              shopback={shopbackView}
            />
          ) : null}
          {compareVisible && compareDemoted && shopbackView ? (
            <CompareShopSection
              gogoCashRate={shop.cashback}
              shopback={shopbackView}
            />
          ) : null}
          <ShopTrackingPeriod shop={shop} />
          {referralCopy ? (
            <ShopReferralCard
              onShare={handleShareReferral}
              referralCopy={referralCopy}
            />
          ) : null}
          {isDesktop ? <ShopTermsPanel terms={shopTerms} /> : null}
        </View>
        <View
          style={[
            styles.rightColumn,
            isDesktop ? styles.rightColumnDesktop : null,
          ]}
        >
          <ShopQuestBanner shop={shop} />
          <ShopCouponDeals
            brandId={shop.id}
            brandName={shop.brand}
            coupons={coupons}
            emptySubtitle={shop.deals.emptySubtitle}
            emptyTitle={shop.deals.emptyTitle}
            onRetry={couponResource.retry}
            onUseCoupon={handleUseCoupon}
            status={couponResource.status}
            title={shop.deals.title}
          />
          <ShopLinksSection
            brand={shop.brand}
            onOpenShop={handleOpenShopLink}
            shops={shopLinks}
          />
          <ShopCashbackTipsPanel shop={shop} />
        </View>
      </View>
      {!isDesktop ? <ShopTermsPanel terms={shopTerms} /> : null}
      <ShopExploreRelated
        excludeShopId={shop.id}
        isPlatform={shop.isPlatform === true}
        platformOfferId={shop.id}
      />
    </>
  );

  const refreshControl = (
    <RefreshControl
      onRefresh={shopPull.onRefresh}
      // The page runs under the status bar on a phone: the spinner sits below it.
      progressViewOffset={insets.top}
      refreshing={shopPull.refreshing}
      // Kept over the page while it holds open, as on the account shell.
      style={{ zIndex: 1 }}
      tintColor={themeColors.primaryDark}
      title={tc("Loading…")}
    />
  );

  const desktopDetailBody = (
    <View style={styles.desktopShellFrame}>
      <ScrollView
        contentContainerStyle={[
          styles.pageDesktopFullBleed,
          {
            paddingTop: spacing.lg,
          },
        ]}
        refreshControl={refreshControl}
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
          {shopPageContent}
        </View>
        {embeddedInDualPane ? null : (
          <View
            style={[
              styles.desktopFooterCap,
              styles.desktopFooter,
              { maxWidth: homeLayout.contentMaxWidth },
            ]}
          >
            <CustomerDesktopFooter
              horizontalPadding={desktopFooterHorizontalOffset}
              viewportWidth={width}
            />
          </View>
        )}
      </ScrollView>
    </View>
  );

  const phoneDetailBody = (
    <View
      style={[
        styles.phoneFrame,
        embeddedInDualPane ? styles.phoneFrameDualPane : null,
        { maxWidth: homeLayout.contentMaxWidth },
      ]}
    >
      <ScrollView
        {...bottomNavScrollProps}
        contentContainerStyle={[
          styles.page,
          {
            paddingBottom: showBottomNav
              ? mobileShellLayout.bottomNavClearance + 24
              : mobileShellLayout.desktopBottomClearance,
            paddingHorizontal: homeLayout.contentHorizontalPadding,
            paddingTop: Math.max(spacing.md, insets.top + spacing.md),
          },
        ]}
        refreshControl={refreshControl}
        showsVerticalScrollIndicator={false}
      >
        {shopPageContent}
        {embeddedInDualPane ? null : (
          <CustomerDesktopFooterSlot
            horizontalPadding={homeLayout.contentHorizontalPadding}
            style={styles.desktopFooter}
          />
        )}
      </ScrollView>
      {showBottomNav ? (
        <CustomerMobileBottomNav
          activeRouteId={undefined}
          bottomInset={insets.bottom}
        />
      ) : null}
    </View>
  );

  // The v2 body reuses this screen's handlers and state as-is: Shop Now is
  // handleShopNow (the sticky bar is the page's only Shop Now), coupons go
  // through handleUseCoupon, and the redirect overlay below stays the wall.
  const v2PhoneDetailBody = showShopBodyV2 ? (
    <ShopDetailV2Body
      authReady={authReady}
      isXtra={liveXtra}
      bestRate={compareVisible && compareOutcome === "win"}
      compareSlot={
        compareVisible && shopbackView ? (
          compareDemoted ? (
            <CompareShopSection
              gogoCashRate={shop.cashback}
              shopback={shopbackView}
            />
          ) : (
            <CompareVsCard
              beatsShopback={compareOutcome === "win"}
              gogoCashRate={shop.cashback}
              shopback={shopbackView}
            />
          )
        ) : null
      }
      couponStatus={couponResource.status}
      coupons={coupons}
      dock={
        showBottomNav ? (
          <CustomerMobileBottomNav
            activeRouteId={undefined}
            bottomInset={insets.bottom}
          />
        ) : null
      }
      dockBarHeight={DESIGN_MIX_LEGACY_DOCK_HEIGHT}
      insets={insets}
      isAuthed={isAuthed}
      onRetryCoupons={couponResource.retry}
      onShopNow={handleShopNow}
      onUseCoupon={handleUseCoupon}
      questSlot={
        <ShopV2QuestCard
          banner={shop.questBanner}
          source={questBannerAssets[shop.questBanner.imageAsset]}
        />
      }
      redirecting={redirecting}
      referralSlot={
        referralCopy && referralBonusPercent !== null ? (
          <ShopV2ReferralCard
            bonusPercent={referralBonusPercent}
            onShare={handleShareReferral}
            referralCopy={referralCopy}
          />
        ) : null
      }
      refreshControl={refreshControl}
      relatedSlot={
        <ShopExploreRelated
          excludeShopId={shop.id}
          isPlatform={shop.isPlatform === true}
          platformOfferId={shop.id}
          variant="v2"
        />
      }
      shop={shop}
      terms={shopTerms}
      tipsSlot={<ShopV2CashbackTips shop={shop} />}
    />
  ) : null;

  // Design guide (owner approved, 2026-10-08): on a phone the brand page is the
  // drawn one. Same Shop Now, coupons, share and redirect wall as every body.
  const brandGuideBody =
    isDesignMixOn("guideBrand") && !isDesktop && !embeddedInDualPane ? (
      <BrandGuideBody
        bottomInset={insets.bottom}
        // As drawn: the brand's own square art fills the 361 square; a banner only stands in without one.
        cover={
          shop.logoUri
            ? { uri: shop.logoUri }
            : shop.bannerUri
              ? { uri: shop.bannerUri }
              : shop.bannerAsset
                ? shopBannerAssets[shop.bannerAsset]
                : null
        }
        // The preview build shows the drawing's two coupons only when the shop has none.
        coupons={
          coupons.length === 0 && getMobileEnv().accountDataSource === "fixtures"
            ? brandGuideSampleCoupons(new Date())
            : coupons
        }
        dock={
          showBottomNav ? (
            <CustomerMobileBottomNav
              activeRouteId={undefined}
              bottomInset={insets.bottom}
            />
          ) : null
        }
        isAuthed={authReady && isAuthed}
        onShare={handleShareReferral}
        onShopNow={handleShopNow}
        onUseCoupon={handleUseCoupon}
        refreshControl={refreshControl}
        shop={shop}
        shopLinksSlot={
          <ShopLinksSection
            brand={shop.brand}
            onOpenShop={handleOpenShopLink}
            shops={shopLinks}
          />
        }
        topInset={insets.top}
      />
    ) : null;

  const detailBody = isDesktop
    ? desktopDetailBody
    : (brandGuideBody ?? v2PhoneDetailBody ?? phoneDetailBody);

  const redirectOverlay = redirecting ? (
    <ShopRedirectOverlay
      failureKind={failureKind ?? "unrecoverable"}
      brand={shop.brand}
      failed={redirectFailed}
      logoUri={shop.logoUri}
      onCancel={cancelFailedRedirect}
      onCancelPending={stopWaitingForRedirect}
      onPendingTimeout={handlePendingTimeout}
      onRetry={
        isRetryableMintFailureKind(failureKind)
          ? retryFailedRedirect
          : undefined
      }
      onReviewTerms={reviewTermsForFailedRedirect}
      pendingEpoch={pendingEpoch}
      retryExhausted={retryExhausted}
    />
  ) : null;

  if (embeddedInDualPane) {
    return (
      <View style={styles.viewport}>
        <DualPaneLayout
          collapseToStack={false}
          detail={detailBody}
          hasDetail
          hingeBounds={windowLayout.hingeBounds}
          isSeparating={windowLayout.isSeparating}
          list={<ShopDualPaneList selectedShopId={shopId} />}
        />
        {redirectOverlay}
        {webmcpSheet}
        {shopShare.sheet}
      </View>
    );
  }

  return (
    <View style={styles.viewport}>
      {detailBody}
      {redirectOverlay}
      {webmcpSheet}
      {shopShare.sheet}
    </View>
  );
}

type ShopbackRateView = {
  rate: string;
  asOf: string;
  caveat: ShopCompetitorRateLabel["caveat"];
};

function ShopHero({
  isDesktop,
  onShopNow,
  shop,
  wideSummaryCard,
}: {
  isDesktop: boolean;
  onShopNow: () => void;
  shop: ShopDetail;
  /** Tablet and up: the card takes its desktop sizing. */
  wideSummaryCard: boolean;
}) {
  const styles = useThemedStyles(createShopDetailScreenStyles);
  const [bannerFailed, setBannerFailed] = useState(false);
  useEffect(() => {
    setBannerFailed(false);
  }, [shop.bannerUri]);
  const showBannerPhoto = Boolean(shop.bannerUri) && !bannerFailed;
  // #2840 — a live shop with no (or a broken) cover keeps the neutral grey
  // frame; the demo cover art belongs to the design-parity fixture only.
  const fixtureBanner = shop.bannerAsset
    ? shopBannerAssets[shop.bannerAsset]
    : undefined;

  return (
    <View style={[styles.heroWrap, isDesktop ? null : styles.heroWrapMobile]}>
      <View style={styles.heroBanner}>
        {showBannerPhoto && shop.bannerUri ? (
          <ExpoImage
            accessibilityLabel={`${shop.brand} promotion banner`}
            cachePolicy="memory-disk"
            contentFit="cover"
            onError={() => setBannerFailed(true)}
            recyclingKey={shop.bannerUri}
            source={{ uri: shop.bannerUri }}
            style={styles.heroImage}
          />
        ) : fixtureBanner ? (
          <Image
            accessibilityLabel={`${shop.brand} promotion banner`}
            alt={`${shop.brand} promotion banner`}
            resizeMode="cover"
            source={fixtureBanner}
            style={styles.heroImage}
          />
        ) : (
          <View
            importantForAccessibility="no-hide-descendants"
            style={styles.heroImage}
            testID="shop-detail-hero-placeholder"
          />
        )}
        {/* #1090 — no floating back control on the cover. The reference design has
            no back affordance on this screen at all: web has browser back, native
            has the OS gesture plus the bottom nav. This reverses the 2026-07-13
            call that put a circle button over the cover art, on founder review of
            the reference. */}
      </View>
      <ShopHeroSummaryCard
        onShopNow={onShopNow}
        shop={shop}
        wideSummaryCard={wideSummaryCard}
      />
    </View>
  );
}

function ShopHeroSummaryCard({
  onShopNow,
  shop,
  wideSummaryCard,
}: {
  onShopNow: () => void;
  shop: ShopDetail;
  /** Tablet and up: desktop sizing for the card, its name and its button. */
  wideSummaryCard: boolean;
}) {
  const styles = useThemedStyles(createShopDetailScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const { isAuthed, ready: authReady } = useAuthGuardSession();
  const { isFavorite, toggleFavorite } = useFavoriteBrands();
  const favorited = isFavorite(shop.id);
  // #432 — Favorite is unavailable when logged out (hide, don't tease login).
  const showFavorite = authReady && isAuthed;
  const handleToggleFavorite = () => {
    if (!showFavorite) {
      return;
    }
    // A heart flipped is a value changed (the heart updates at once).
    playHaptic("toggle");
    toggleFavorite(shop.id, { sourceSection: "shop_detail" });
  };
  // #427 — banner already represents the brand on this page; do not show the
  // 1:1 logo chip before the name (cards still use the square logo).
  const brandIdentity = (
    <View
      style={[
        styles.summaryTitleWrap,
        wideSummaryCard ? styles.summaryTitleWrapDesktop : null,
      ]}
    >
      <Text
        numberOfLines={wideSummaryCard ? 1 : 2}
        style={[
          styles.summaryTitle,
          wideSummaryCard ? null : styles.summaryTitleMobile,
        ]}
        testID="shop-detail-brand-name"
      >
        {shop.brand}
      </Text>
    </View>
  );
  const favoriteButton = (
    <MotionPressable
      accessibilityLabel={
        favorited
          ? `Remove from saved brands: ${shop.brand}`
          : `Save brand: ${shop.brand}`
      }
      accessibilityRole="button"
      accessibilityState={{ selected: favorited }}
      onPress={handleToggleFavorite}
      pressScale={0.96}
      style={StyleSheet.flatten([
        styles.favoriteButton,
        wideSummaryCard ? null : styles.favoriteButtonCompact,
      ])}
    >
      <HeartIcon
        color={favorited ? colors.primary : colors.primaryDark}
        fill={favorited ? colors.primary : undefined}
        size={20}
        strokeWidth={favorited ? 0 : 2}
      />
    </MotionPressable>
  );
  const shopNowButton = (
    <MotionPressable
      accessibilityLabel={`Shop now at ${shop.brand}`}
      accessibilityRole="button"
      onPress={() => {
        playHaptic("primaryPress");
        onShopNow();
      }}
      pressScale={0.98}
      style={StyleSheet.flatten([
        styles.shopNowButton,
        wideSummaryCard
          ? styles.shopNowButtonDesktop
          : styles.shopNowButtonCompact,
      ])}
    >
      <Text
        style={[
          styles.shopNowText,
          wideSummaryCard ? null : styles.shopNowTextCompact,
        ]}
      >
        {tc(shop.shopNowLabel)}
      </Text>
    </MotionPressable>
  );

  // Mobile is ONE row — logo → name (flex) → heart → Shop Now. The previous
  // stacked layout (identity row above a right-aligned actions row) left a
  // dead zone bottom-left for short brand names (design feedback 2026-07-10).
  return (
    <View
      style={[
        styles.summaryCard,
        wideSummaryCard ? styles.summaryCardDesktop : styles.summaryCardMobile,
      ]}
    >
      {wideSummaryCard ? (
        <>
          {brandIdentity}
          {showFavorite ? favoriteButton : null}
          {shopNowButton}
        </>
      ) : (
        <View style={styles.summaryMobileRow}>
          {brandIdentity}
          {showFavorite ? favoriteButton : null}
          {shopNowButton}
        </View>
      )}
    </View>
  );
}

// #564 — the product-type cashback list collapses to the first 5 rows with a
// "View more" toggle so a long platform-brand list does not dominate the rail.
// Brands with <=5 rates show every row and no control.
const PRODUCT_RATE_COLLAPSED_LIMIT = 5;

function ShopCashbackRail({
  bestRate,
  shop,
}: {
  /** Our listed ceiling matches or beats Shopback's saved rate. */
  bestRate: boolean;
  shop: ShopDetail;
}) {
  const styles = useThemedStyles(createShopDetailScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const { locale } = useIntl();
  // Owner, 2026-09-05: the category chip wears the icon admin set for that
  // category, exactly like the directory and category screens do.
  const categoryIconResource = useCustomerAccountResource({
    fixtureData: undefined,
    resourceId: "categoryList",
  });
  const categoryIconKeys = resolveCategoryIconKeys(
    categoryIconResource.source,
    categoryIconResource.data,
  );
  const [showAllRates, setShowAllRates] = useState(false);
  const productRates = shop.productRates;
  // Upsize highlight (owner, 2026-09-04): the upsized lines head the SAME rate
  // list and never collapse; only the normal lines below them do.
  const upsizeRates = shop.upsizeRates ?? [];
  // The chip shows even on an "All product types" brand: the per-type list stays
  // suppressed there, but the promo the admin configured must still be visible.
  const showUpsize = upsizeRates.length > 0;
  const upsizeEndsOn = showUpsize
    ? formatUpsizeEndDate(shop.upsizeEndsOn, locale)
    : null;
  const canCollapseRates = productRates.length > PRODUCT_RATE_COLLAPSED_LIMIT;
  const visibleRates =
    canCollapseRates && !showAllRates
      ? productRates.slice(0, PRODUCT_RATE_COLLAPSED_LIMIT)
      : productRates;
  const hiddenRateCount = productRates.length - PRODUCT_RATE_COLLAPSED_LIMIT;
  // #3129 — no % row (a rate-less or fixed-amount-only offer) maps to a
  // "0%"–"0%" summary: draw no summary line then, as the v2 rates card does.
  const showRateSummary = resolveListRate(shop.rateSummary.upTo) !== null;
  // #3129 — no member rate, no figure: "Earn cashback" alone, as the GoGoLink
  // result says it (founder decision, 2026-10-21). Never "—", "0%" or the
  // partner's rate.
  const headlineRate = resolveListRate(shop.cashback);
  // #955 — labeled Max cap from live offer; fixture prose only when no structured cap.
  const maxCapRow =
    shop.maxCap != null ? (
      <Text style={styles.maxCapText} testID="shop-detail-max-cap">
        {tc("Max cap")} {shop.maxCap} {shop.maxCapCurrency ?? "THB"}
      </Text>
    ) : null;
  // The claim and the window ride one chip, in the shape of the Extra Cashback
  // tag a few rows above, so nothing new has to be learned to read it.
  const upsizeTag = showUpsize ? (
    <View
      style={[styles.extraTag, styles.upsizeTag]}
      testID="shop-detail-upsize-tag"
    >
      <Text style={styles.fireIcon}>🔥</Text>
      <Text style={styles.tagText}>
        {tc("Upsized")}{" "}
        {upsizeEndsOn ? (
          <Text style={styles.tagStrong}>
            {tc("Now to {date}", { date: upsizeEndsOn })}
          </Text>
        ) : null}
      </Text>
    </View>
  ) : null;
  // A boosted line keeps the row it always had; only its rate changes, and the
  // rate it replaced stays beside it, struck through.
  const upsizeRows = upsizeRates.map((rate) => (
    <View key={`upsize-${rate.name}`} style={styles.productRateRow}>
      <Text style={[styles.productRateName, styles.productRateNameUp]}>
        {rate.name}
      </Text>
      <View style={styles.productRateValueGroup}>
        {rate.previousRate ? (
          <Text style={styles.productRateWas} testID="shop-detail-rate-was">
            {rate.previousRate}
          </Text>
        ) : null}
        <Text style={[styles.productRateValue, styles.productRateValueUp]}>
          {rate.rate}
        </Text>
      </View>
    </View>
  ));
  return (
    <View style={styles.cashbackRail}>
      <View style={styles.cashbackHeader}>
        {headlineRate ? (
          <>
            <Text style={styles.cashbackLabel}>{tc("Cashback up to")}</Text>
            <Text style={styles.cashbackValue}>{headlineRate}</Text>
          </>
        ) : (
          <Text style={styles.cashbackLabel}>{tc("Earn cashback")}</Text>
        )}
      </View>
      <View style={styles.tagRow} accessibilityLabel={tc("Offer highlights")}>
        <Link
          asChild
          href={`/category/${encodeURIComponent(shop.category)}` as never}
        >
          <MotionPressable pressScale={0.98} style={styles.categoryTag}>
            <CategoryGlyph
              category={shop.category}
              color={colors.ink}
              iconKey={categoryIconKeys[shop.category]}
              size={18}
            />
            <Text style={styles.tagText}>{shop.category}</Text>
          </MotionPressable>
        </Link>
        {bestRate ? (
          <View style={styles.extraTag} testID="shop-detail-best-rate-tag">
            <TrophyIcon
              color={colors.primaryDark}
              size={18}
              strokeWidth={typography.iconStrokeWidth}
            />
            <Text style={[styles.tagText, styles.tagStrong]}>
              {tc(compareCopy.bestRateNow)}
            </Text>
          </View>
        ) : null}
        {shop.isPlatform === true ? (
          <View style={styles.extraTag} testID="shop-detail-platform-brand-tag">
            <Text style={styles.tagText}>{tc("Platform brand")}</Text>
          </View>
        ) : null}
        {shop.isTopBrand === true ? (
          <View style={styles.extraTag} testID="shop-detail-top-brand-tag">
            <Text style={styles.tagText}>{tc("Top brand")}</Text>
          </View>
        ) : null}
        {shop.showExtraCashbackTag === true ? (
          <View style={styles.extraTag} testID="shop-detail-extra-cashback-tag">
            <Text style={styles.fireIcon}>🔥</Text>
            <Text style={styles.tagText}>
              {tc("Extra Cashback")}
              {/* #3129 — the hero's figure or none, never "—". */}
              {headlineRate ? (
                <>
                  {" "}
                  <Text style={styles.tagStrong}>{shop.extraCashback}</Text>
                </>
              ) : null}
            </Text>
          </View>
        ) : null}
        {typeof shop.expireInDays === "number" && shop.expireInDays > 0 ? (
          <View style={styles.extraTag} testID="shop-detail-expire-tag">
            <Text style={styles.fireIcon}>⏳</Text>
            <Text style={styles.tagText}>
              {tc("Expire in")}{" "}
              <Text style={styles.tagStrong}>{shop.expireInDays}</Text>{" "}
              {tc("days")}
            </Text>
          </View>
        ) : null}
      </View>
      <View style={styles.rateDetails}>
        <Text style={styles.disclaimer}>{tc(shop.disclaimer)}</Text>
        {shop.maxCap == null && shop.maxPerTransaction ? (
          <Text style={styles.disclaimer}>{tc(shop.maxPerTransaction)}</Text>
        ) : null}
        {shop.allProductTypes ? (
          <>
            {maxCapRow}
            {upsizeTag}
            {upsizeRows.length === 0 ? null : (
              <View
                style={styles.productRateList}
                testID="shop-detail-product-rate-list"
              >
                {upsizeRows}
              </View>
            )}
          </>
        ) : (
          <>
            {showRateSummary ? (
              <View style={styles.rateSummaryRow}>
                <Text style={styles.rateSummaryText}>
                  {tc("Cashback starting from")} {shop.rateSummary.from}
                </Text>
                <Text style={styles.rateSummaryText}>
                  {tc("up to")} {shop.rateSummary.upTo}
                </Text>
              </View>
            ) : null}
            {maxCapRow}
            {upsizeTag}
            {upsizeRows.length + visibleRates.length === 0 ? null : (
              <View
                style={styles.productRateList}
                testID="shop-detail-product-rate-list"
              >
                {upsizeRows}
                {visibleRates.map((rate) => (
                  <View key={rate.name} style={styles.productRateRow}>
                    <Text style={styles.productRateName}>{rate.name}</Text>
                    <Text style={styles.productRateValue}>{rate.rate}</Text>
                  </View>
                ))}
                {canCollapseRates ? (
                  <MotionPressable
                    accessibilityRole="button"
                    onPress={() => setShowAllRates((prev) => !prev)}
                    pressScale={0.98}
                    style={styles.productRateToggle}
                    testID="shop-detail-product-rate-toggle"
                  >
                    <Text style={styles.productRateToggleText}>
                      {showAllRates
                        ? tc("View less")
                        : `${tc("View more")} (${hiddenRateCount})`}
                    </Text>
                  </MotionPressable>
                ) : null}
              </View>
            )}
          </>
        )}
        <View style={styles.noteBox}>
          <Text style={styles.noteTitle}>{tc("NOTE")}</Text>
          <Text style={styles.noteBody}>{tc(shop.note)}</Text>
        </View>
      </View>
    </View>
  );
}

function ShopTrackingPeriod({ shop }: { shop: ShopDetail }) {
  const styles = useThemedStyles(createShopDetailScreenStyles);
  const tc = useCopy();
  return (
    <View style={styles.trackingSection}>
      <Text style={styles.sectionTitle}>{tc("Cashback Tracking Period")}</Text>
      <View style={styles.trackingRow}>
        {shop.trackingPeriod.map((step, index) => (
          <TrackingStepItem
            key={step.label}
            showConnector={index < shop.trackingPeriod.length - 1}
            step={step}
          />
        ))}
      </View>
    </View>
  );
}

function TrackingStepItem({
  showConnector,
  step,
}: {
  showConnector: boolean;
  step: TrackingStep;
}) {
  const styles = useThemedStyles(createShopDetailScreenStyles);
  const tc = useCopy();
  return (
    <View style={styles.trackingItemWrap}>
      <View style={styles.trackingItem}>
        <TrackingIcon name={step.icon} />
        <Text style={styles.trackingLabel}>{tc(step.label)}</Text>
        <Text style={styles.trackingDetail}>
          {translateTrackingDetail(step.detail, tc)}
        </Text>
        {/* Default subtitles ("from the following month" / "after validation")
            have catalog entries so tc() localizes them; admin-entered custom
            subtitles miss the catalog and render as-typed. */}
        {step.subtitle ? (
          <Text style={styles.trackingSubtitle}>{tc(step.subtitle)}</Text>
        ) : null}
      </View>
      {showConnector ? <View style={styles.trackingConnector} /> : null}
    </View>
  );
}

function TrackingIcon({ name }: { name: TrackingStep["icon"] }) {
  const { colors } = useTheme();
  const Icon =
    name === "shopping"
      ? ShoppingBagIcon
      : name === "check"
        ? CheckCircleIcon
        : BanknoteIcon;

  return (
    <Icon
      color={colors.muted}
      size={24}
      strokeWidth={typography.iconStrokeWidth}
    />
  );
}

function ShopReferralCard({
  onShare,
  referralCopy,
}: {
  onShare: () => void;
  referralCopy: ReferralCardCopy;
}) {
  const styles = useThemedStyles(createShopDetailScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  return (
    <View style={styles.referralCard}>
      <View style={styles.referralIcon}>
        <BadgePercentIcon
          color={colors.primaryDark}
          size={26}
          strokeWidth={2}
        />
      </View>
      <View style={styles.referralCopy}>
        <Text numberOfLines={2} style={styles.referralTitle}>
          {tc(referralCopy.title)}
        </Text>
        <Text numberOfLines={2} style={styles.referralSubtitle}>
          {tc(referralCopy.subtitle)}
        </Text>
        <Text style={styles.referralBody}>{tc(referralCopy.body)}</Text>
      </View>
      <MotionPressable
        accessibilityRole="button"
        hitSlop={{ bottom: 8, left: 8, right: 8, top: 8 }}
        onPress={onShare}
        pressScale={0.98}
        style={styles.shareButton}
      >
        <ShareIcon color={colors.onPrimary} size={16} strokeWidth={2} />
        <Text style={styles.shareButtonText}>
          {tc(referralCopy.actionLabel)}
        </Text>
      </MotionPressable>
    </View>
  );
}

function ShopQuestBanner({ shop }: { shop: ShopDetail }) {
  const styles = useThemedStyles(createShopDetailScreenStyles);
  const questBannerFrameStyle = StyleSheet.flatten([
    styles.questBannerFrame,
    {
      aspectRatio: shop.questBanner.imageWidth / shop.questBanner.imageHeight,
      borderRadius: shop.questBanner.radius,
    },
  ]);

  return (
    <Link asChild href={shop.questBanner.href as never}>
      <MotionPressable
        accessibilityLabel={shop.questBanner.accessibilityLabel}
        pressScale={0.99}
        style={questBannerFrameStyle}
      >
        <Image
          accessibilityLabel={shop.questBanner.accessibilityLabel}
          alt={shop.questBanner.accessibilityLabel}
          resizeMode="cover"
          source={questBannerAssets[shop.questBanner.imageAsset]}
          style={styles.questBannerImage}
        />
      </MotionPressable>
    </Link>
  );
}

function ShopTermsPanel({ terms }: { terms: ShopTermsViewModel }) {
  const styles = useThemedStyles(createShopDetailScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  return (
    <View style={styles.termsPanel} testID="shop-detail-terms-panel">
      <View style={styles.termsHeader}>
        <Text style={styles.termsEmoji}>{terms.eyebrow}</Text>
        <View style={styles.termsTitleWrap}>
          <Text style={styles.sectionTitle}>{tc(terms.title)}</Text>
          <Text style={styles.termsSubtitle}>{tc(terms.subtitle)}</Text>
        </View>
        <InfoIcon
          color={colors.muted}
          size={20}
          strokeWidth={typography.iconStrokeWidth}
        />
      </View>
      <Text style={styles.termsSectionTitle}>{tc(terms.exclusionsTitle)}</Text>
      {terms.body ? (
        <Text style={styles.termsFreeformBody} testID="shop-detail-terms-body">
          {terms.body}
        </Text>
      ) : (
        <View style={styles.termsList}>
          {terms.bullets.map((bullet) => (
            <View key={bullet} style={styles.termBulletRow}>
              {/* #426 — muted legal markers, not tip-style green dots */}
              <Text style={styles.termBulletDot}>•</Text>
              <Text style={styles.termBulletText}>{bullet}</Text>
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

// Rail cards are the fixed-size compact BrandCard (144pt — the same card the
// home carousels scroll), so the related rail inherits tile retry + corners.
const FIXED_RELATED_CARD_WIDTH = 144;
const relatedCardMetrics = getScaledCompactBrandCardMetrics(
  FIXED_RELATED_CARD_WIDTH,
);

// #503 — the brand-detail suggestion rail differs by brand type: a single brand
// suggests similar brands ("Explore more brands"); a platform/marketplace brand
// (Shopee/Lazada/TikTok Shop) suggests its own shops ("Explore more Shops").
function ShopExploreRelated({
  excludeShopId,
  isPlatform,
  platformOfferId,
  variant = "legacy",
}: {
  excludeShopId: string;
  isPlatform: boolean;
  platformOfferId: string;
  /** "v2" hands the same rows to the v2 kit renderer; the feeds stay here. */
  variant?: "legacy" | "v2";
}) {
  const styles = useThemedStyles(createShopDetailScreenStyles);
  const tc = useCopy();
  const region = useCatalogCountry();
  const { isAuthed, ready: authReady } = useAuthGuardSession();
  const showFavoriteHeart = authReady && isAuthed;
  const session = useMobileSessionSnapshot();
  // #711 REQ-ATTR-2 — orphan Xtra shops in this rail exit with per-user aff_sub.
  const sessionUserId =
    typeof session?._id === "string" ? session._id : undefined;
  const catalogResource = useCustomerAccountResource<
    OfferListResponse,
    OfferListResponse
  >({
    fixtureData: { data: [], limit: 80, page: 1, total: 0, totalPages: 0 },
    resourceId: "brandCatalog",
  });
  // Only fetched for platform brands (enabled gate); a single brand never hits
  // /explore/shops?platformOfferId. On an empty/error feed this yields [].
  const platformShopsResource = useCustomerAccountResource<
    ExploreShopsPayload,
    ExploreShopsPayload
  >({
    enabled: isPlatform,
    fixtureData: { data: [] },
    merchantId: platformOfferId,
    resourceId: "brandPlatformShops",
  });
  // #503 — the platform's own voucher deals ("Explore more Deals"). Same enabled
  // gate as the shops rail; single brands never hit /explore/deals?platformOfferId.
  const platformDealsResource = useCustomerAccountResource<
    ExploreDealsPayload,
    ExploreDealsPayload
  >({
    enabled: isPlatform,
    fixtureData: { data: [] },
    merchantId: platformOfferId,
    resourceId: "brandPlatformDeals",
  });

  const relatedBrands = useMemo(() => {
    const stores =
      catalogResource.source === "backend"
        ? resolveLiveDirectoryStores(
            catalogResource.source,
            catalogResource.data,
            [],
            region,
          )
        : getFixtureShopDirectoryResults({ regionCode: region });

    return stores.filter((store) => store.id !== excludeShopId).slice(0, 6);
  }, [catalogResource.data, catalogResource.source, excludeShopId, region]);

  const platformShops = useMemo(() => {
    if (!isPlatform) return [] as BrandDirectoryStore[];
    return mapExploreShopsToDirectoryStores(
      platformShopsResource.source === "backend"
        ? platformShopsResource.data
        : null,
      sessionUserId,
    )
      .filter((store) => store.id !== excludeShopId)
      .slice(0, 6);
  }, [
    isPlatform,
    platformShopsResource.data,
    platformShopsResource.source,
    excludeShopId,
    sessionUserId,
  ]);

  const platformDeals = useMemo(() => {
    if (!isPlatform) return [] as BrandDirectoryStore[];
    return mapExploreDealsToDirectoryStores(
      platformDealsResource.source === "backend"
        ? platformDealsResource.data
        : null,
    ).slice(0, 6);
  }, [isPlatform, platformDealsResource.data, platformDealsResource.source]);

  if (variant === "v2") {
    return (
      <ShopV2RelatedBrands
        isPlatform={isPlatform}
        platformDeals={platformDeals}
        platformShops={platformShops}
        relatedBrands={relatedBrands}
      />
    );
  }

  const renderRail = (
    title: string,
    stores: BrandDirectoryStore[],
    useStoreHref: boolean,
    cashbackCaption?: string,
  ) => {
    if (stores.length === 0) return null;
    return (
      <View style={styles.relatedSection}>
        <Text style={styles.sectionTitle}>{title}</Text>
        <ScrollView
          contentContainerStyle={styles.relatedRow}
          horizontal
          showsHorizontalScrollIndicator={false}
        >
          {stores.map((store) => (
            <BrandCard
              brand={store.brand}
              brandDetailSourceSection="explore"
              cardHeight={relatedCardMetrics.cardHeight}
              cardWidth={FIXED_RELATED_CARD_WIDTH}
              cashback={store.cashback}
              cashbackCaption={cashbackCaption}
              href={useStoreHref ? store.href : `/shop/${store.id}`}
              id={store.id}
              key={store.id}
              logoUri={store.logoUri}
              showFavoriteHeart={showFavoriteHeart}
              size="S"
              tint={store.tint}
            />
          ))}
        </ScrollView>
      </View>
    );
  };

  if (isPlatform) {
    return (
      <>
        {renderRail(tc("Explore more Shops"), platformShops, true)}
        {renderRail(tc("Explore more Deals"), platformDeals, true, "Voucher")}
      </>
    );
  }
  return renderRail(tc("Explore more brands"), relatedBrands, false);
}

// Content-shaped loading placeholder handed to the shared resource-state guard's opt-in
// loadingSkeleton prop, so the merchant page's loading state shows a skeleton (hero banner +
// summary card + a couple of detail blocks) instead of the generic spinner. Primitives
// (Skeleton/SkeletonText) already hide themselves from screen readers and skip the pulse
// loop under reduced motion (Wave A).
function ShopDetailSkeleton() {
  const styles = useThemedStyles(createShopDetailScreenStyles);
  return (
    <View style={styles.skeletonWrap} testID="shop-detail-skeleton">
      <Skeleton height={200} radius={radii.lg} width="100%" />
      <Skeleton
        height={68}
        radius={radii.lg}
        style={styles.skeletonSummary}
        width="90%"
      />
      <SkeletonText lines={3} style={styles.skeletonBlock} />
      <SkeletonText lines={4} style={styles.skeletonBlock} />
    </View>
  );
}

export function createShopDetailScreenStyles(colors: ThemeColors) {
  return StyleSheet.create({
    viewport: {
      alignItems: "center",
      backgroundColor: colors.background,
      flex: 1,
    },
    skeletonWrap: {
      gap: spacing.md,
      padding: spacing.lg,
      width: "100%",
    },
    skeletonSummary: {
      alignSelf: "center",
      marginTop: -28,
    },
    skeletonBlock: {
      marginTop: spacing.md,
    },
    frame: {
      backgroundColor: colors.background,
      flex: 1,
      position: "relative",
      width: "100%",
    },
    phoneFrame: {
      backgroundColor: colors.background,
      flex: 1,
      position: "relative",
      width: "100%",
    },
    phoneFrameDualPane: {
      maxWidth: "100%",
    },
    desktopShellFrame: {
      backgroundColor: colors.background,
      flex: 1,
      position: "relative",
      width: "100%",
    },
    desktopContentCap: {
      alignSelf: "center",
      // Shared desktop page rhythm: clear the sticky header, separate sections.
      gap: mobileShellLayout.desktopPageSectionGap,
      paddingTop: mobileShellLayout.desktopPageTopGap,
      width: "100%",
    },
    desktopFooterCap: {
      alignSelf: "center",
      width: "100%",
    },
    pageDesktopFullBleed: {
      paddingHorizontal: 0,
    },
    page: {
      gap: 32,
    },
    desktopFooter: {
      marginTop: 64,
    },
    heroWrap: {
      alignItems: "center",
      paddingBottom: 32,
    },
    // Owner, 2026-09-04: mobile closes the gap under the hero.
    heroWrapMobile: {
      paddingBottom: 0,
    },
    heroBanner: {
      // Follows the 1200x410 banner design ratio at every width — deliberately
      // no minimum-height override: one used to square the frame on phones,
      // making contentFit="cover" crop same-ratio banner art (2400x820 uploads)
      // hard on both sides. Pinned by shop-hero-banner-parity.test.ts.
      aspectRatio: 1200 / 410,
      backgroundColor: "#D9D9D9",
      // #1332 held this at 8 to match the card below. Owner, 2026-09-04, looking
      // at the live page: the cover rounds at 20 and the card at 12, no longer
      // matching. A literal because 20 is not on the frozen radii scale.
      borderRadius: 20,
      overflow: "hidden",
      position: "relative",
      width: "100%",
    },
    heroImage: {
      height: "100%",
      width: "100%",
    },
    summaryCard: {
      alignItems: "stretch",
      backgroundColor: colors.card,
      // Owner, 2026-09-04: a full pill at both sizes. Pinned by
      // shop-hero-banner-parity.test.ts.
      borderRadius: radii.chip,
      boxShadow: "0 4px 20px rgba(0,0,0,0.12)",
      flexDirection: "column",
      gap: 12,
      // #1090 — straddle the banner's bottom edge by a CONSTANT share of the
      // banner height, not a constant pixel count. heroBanner is aspectRatio
      // 1200/410 with no fixed height, so a flat `-39` was 9.5% of the art on
      // desktop but 33% on a 375px phone, where it covered the brand logo.
      // Percentage margins resolve against the parent's WIDTH (CSS and Yoga
      // alike) and heroWrap's width equals the banner's, so -3.25% of width is
      // 9.51% of banner height everywhere: 0.0951 / (1200 / 410) = 0.0325.
      // Desktop is unchanged (1200 x 0.0325 = 39px). Pinned by
      // shop-hero-banner-parity.test.ts.
      marginTop: "-3.25%",
      paddingHorizontal: 18,
      paddingVertical: 12,
      width: "90%",
      zIndex: 2,
    },
    // Owner, 2026-09-04: mobile insides only — 20 on the left, 8 everywhere else.
    summaryCardMobile: {
      // 10px further over the banner than the shared -3.25%, kept as a share of
      // the width so it does not become a fixed pull on a narrow phone.
      marginTop: "-6.16%",
      paddingBottom: 8,
      paddingLeft: 20,
      paddingRight: 8,
      paddingTop: 8,
    },
    summaryCardDesktop: {
      alignItems: "center",
      alignSelf: "center",
      flexDirection: "row",
      gap: 10,
      maxWidth: 720,
      // Owner, 2026-09-04: mobile fits its content; desktop keeps the 68pt card.
      minHeight: 68,
      // Owner, 2026-09-04: 22 on the left, 18 everywhere else.
      paddingBottom: 18,
      paddingLeft: 22,
      paddingRight: 18,
      paddingTop: 18,
      width: "100%",
    },
    summaryTitleWrap: {
      flex: 1,
      justifyContent: "center",
      minWidth: 0,
    },
    summaryTitleWrapDesktop: {
      minHeight: 48,
    },
    summaryTitleMobile: {
      fontSize: 20,
      lineHeight: 22,
      width: "100%",
    },
    summaryMobileRow: {
      alignItems: "center",
      flexDirection: "row",
      gap: 10,
      width: "100%",
    },
    // Mobile row is tight (295px inner at 400px viewport): slim the heart and
    // Shop Now so the flexed brand-name column keeps ~80px and short names
    // stay on one line instead of breaking mid-word.
    favoriteButtonCompact: {
      height: 44,
      width: 44,
    },
    // Owner, 2026-09-04: mobile only — same insides as the category tag, and no
    // fixed height, so the padding sets the height. Deliberately under the 44pt
    // tap floor; raised with them and they chose the tighter button.
    shopNowButtonCompact: {
      minWidth: 0,
      paddingHorizontal: 14,
      paddingVertical: 8,
    },
    // Owner, 2026-09-04: desktop size. Mobile overrides it below at 18.
    summaryTitle: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 28,
      fontWeight: "600",
      lineHeight: 34,
    },
    // #1090 — the reference stages a bare heart on the card, no chip behind it.
    // The 48pt box stays (touch target); only the fill and border go.
    favoriteButton: {
      alignItems: "center",
      backgroundColor: "transparent",
      borderRadius: radii.chip,
      flexShrink: 0,
      height: 48,
      justifyContent: "center",
      width: 48,
    },
    shopNowButton: {
      alignItems: "center",
      backgroundColor: pickThemed(colors, colors.ink, colors.primary),
      borderRadius: radii.chip,
      flexShrink: 0,
      justifyContent: "center",
      minWidth: 126,
      paddingHorizontal: 18,
    },
    // Desktop keeps its fixed height; mobile lets the padding set it.
    shopNowButtonDesktop: {
      height: 48,
    },
    shopNowText: {
      color: colors.white,
      fontFamily: typography.family,
      fontSize: 20,
      fontWeight: "600",
    },
    // Owner, 2026-09-04: mobile only. Desktop is theirs to do later.
    shopNowTextCompact: {
      fontSize: 15,
    },
    detailGrid: {
      gap: 32,
      width: "100%",
    },
    detailGridDesktop: {
      flexDirection: "row",
      gap: 80,
    },
    leftColumn: {
      gap: 40,
      minWidth: 0,
    },
    leftColumnDesktop: {
      flexBasis: 400,
      flexGrow: 0,
      flexShrink: 0,
    },
    rightColumn: {
      gap: 56,
      minWidth: 0,
    },
    rightColumnDesktop: {
      flexBasis: 0,
      flexGrow: 1,
      flexShrink: 1,
    },
    cashbackRail: {
      gap: 24,
    },
    cashbackHeader: {
      alignItems: "baseline",
      flexDirection: "row",
      flexWrap: "wrap",
      gap: 16,
      justifyContent: "space-between",
      width: "100%",
    },
    cashbackLabel: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 22,
      fontWeight: typography.bodyWeight,
      lineHeight: 24,
    },
    cashbackValue: {
      color: colors.primary,
      flexShrink: 0,
      fontFamily: typography.family,
      fontSize: 40,
      fontWeight: "600",
      lineHeight: 42,
    },
    tagRow: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: 10,
    },
    // Owner, 2026-09-04: the category chip is deliberately shorter than the
    // 44pt tap floor. Raised with them, and they chose the tighter box.
    categoryTag: {
      alignItems: "center",
      backgroundColor: colors.background,
      borderColor: colors.border,
      borderRadius: radii.chip,
      borderWidth: 1,
      boxShadow: "0 1px 3px rgba(0,0,0,0.05)",
      flexDirection: "row",
      gap: 8,
      paddingHorizontal: 14,
      paddingVertical: 6,
    },
    extraTag: {
      alignItems: "center",
      backgroundColor: pickThemed(colors, "#F7FDFB", colors.card),
      borderColor: pickThemed(colors, "#C8EBE0", colors.border),
      borderRadius: radii.chip,
      borderWidth: 1,
      flexDirection: "row",
      gap: 8,
      minHeight: 40,
      paddingHorizontal: 14,
      paddingVertical: 8,
    },
    fireIcon: {
      fontSize: 17,
      lineHeight: 18,
    },
    tagText: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "500",
      lineHeight: 18,
    },
    tagStrong: {
      color: colors.primaryDark,
      fontWeight: "600",
    },
    rateDetails: {
      borderTopColor: colors.border,
      borderTopWidth: 1,
      gap: 12,
      paddingTop: 14,
    },
    disclaimer: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: typography.bodyWeight,
      lineHeight: 24,
    },
    rateSummaryRow: {
      alignItems: "baseline",
      flexDirection: "row",
      gap: 16,
      justifyContent: "space-between",
    },
    // Quiet secondary info — bright 16px ink competed with the mint hero rate
    // above and out-shouted the surrounding disclaimers (design feedback
    // 2026-07-10).
    rateSummaryText: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: typography.bodyWeight,
      lineHeight: 20,
    },
    // #955 — recognizable Max cap fact (stronger than disclaimer prose).
    maxCapText: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "600",
      lineHeight: 20,
    },
    productRateList: {
      borderTopColor: colors.border,
      borderTopWidth: 1,
    },
    productRateRow: {
      alignItems: "center",
      borderBottomColor: colors.border,
      borderBottomWidth: 1,
      flexDirection: "row",
      gap: 12,
      justifyContent: "space-between",
      paddingVertical: 11,
    },
    productRateName: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: typography.bodyWeight,
    },
    productRateValue: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 17,
      fontWeight: "600",
    },
    productRateToggle: {
      alignItems: "center",
      paddingVertical: 12,
    },
    productRateToggleText: {
      color: colors.primaryDark,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "600",
    },
    // The chip sits in a column, not the tag row, so it has to stop itself from
    // stretching the full width the way the other tags never have to.
    upsizeTag: {
      alignSelf: "flex-start",
    },
    // Upsize highlight (owner pick, 2026-09-04, "A's rows, C's tag"). A boosted
    // line keeps the row geometry every other line has; only its name darkens,
    // its rate turns green, and the rate it replaced sits beside it struck out.
    productRateNameUp: {
      color: colors.ink,
    },
    productRateValueGroup: {
      alignItems: "baseline",
      columnGap: 6,
      flexDirection: "row",
    },
    productRateValueUp: {
      color: colors.primaryDark,
      fontVariant: ["tabular-nums"],
      fontWeight: "700",
    },
    productRateWas: {
      color: colors.muted,
      fontSize: 13,
      fontVariant: ["tabular-nums"],
      fontWeight: typography.bodyWeight,
      opacity: 0.75,
      textDecorationLine: "line-through",
    },
    noteBox: {
      backgroundColor: pickThemed(colors, "#F7FDFB", colors.card),
      borderColor: pickThemed(colors, "#C8EBE0", colors.border),
      borderRadius: 12,
      borderWidth: 1,
      paddingHorizontal: 12,
      paddingVertical: 12,
    },
    noteTitle: {
      color: colors.primaryDark,
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: "600",
      letterSpacing: 0.4,
      lineHeight: 16,
      marginBottom: 6,
    },
    noteBody: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: typography.bodyWeight,
      lineHeight: 22,
    },
    trackingSection: {
      gap: 24,
    },
    sectionTitle: sectionHeaderStyle(colors),
    trackingRow: {
      flexDirection: "row",
      justifyContent: "space-between",
    },
    trackingItemWrap: {
      // flex-start, not center: centring made the connector's position depend on the
      // TALLEST step in the row, so a short step's connector was placed by its neighbour.
      alignItems: "flex-start",
      flex: 1,
      flexDirection: "row",
    },
    trackingItem: {
      alignItems: "center",
      flex: 1,
      gap: 6,
    },
    trackingConnector: {
      borderBottomColor: colors.border,
      borderBottomWidth: 1,
      flex: 0.35,
      // Half the 24px TrackingIcon, measured from the top of the step — so the line meets
      // the icon centre regardless of how tall the label/detail/subtitle stack below it
      // grows. The previous -34 was tuned against one snapshot and drifted with content.
      marginTop: 12,
    },
    trackingLabel: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: "500",
      lineHeight: 15,
      textAlign: "center",
    },
    trackingDetail: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: typography.bodyWeight,
      lineHeight: 15,
      textAlign: "center",
    },
    trackingSubtitle: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: typography.bodyWeight,
      lineHeight: 13,
      textAlign: "center",
    },
    referralCard: {
      backgroundColor: colors.card,
      borderColor: pickThemed(colors, "#C8EBE0", colors.border),
      borderRadius: 20,
      borderWidth: 1,
      gap: 14,
      padding: 18,
      boxShadow: shadows.cardCss,
    },
    referralIcon: {
      alignItems: "center",
      backgroundColor: colors.primarySoft,
      borderRadius: radii.md,
      height: 52,
      justifyContent: "center",
      width: 52,
    },
    referralCopy: {
      gap: 6,
    },
    referralTitle: {
      color: colors.primaryDark,
      fontFamily: typography.family,
      fontSize: 22,
      fontWeight: "700",
    },
    referralSubtitle: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 17,
      fontWeight: "600",
      lineHeight: 20,
    },
    referralBody: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: typography.bodyWeight,
      lineHeight: 22,
    },
    shareButton: {
      alignItems: "center",
      alignSelf: "flex-start",
      backgroundColor: colors.primary,
      borderRadius: radii.chip,
      flexDirection: "row",
      gap: 8,
      minHeight: 38,
      paddingHorizontal: 18,
    },
    shareButtonText: {
      color: colors.onPrimary,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "700",
    },
    questBannerFrame: {
      overflow: "hidden",
      width: "100%",
    },
    questBannerImage: {
      height: "100%",
      width: "100%",
    },
    termsPanel: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: 20,
      borderWidth: 1,
      gap: 16,
      padding: 18,
    },
    termsHeader: {
      alignItems: "center",
      flexDirection: "row",
      gap: 12,
    },
    termsEmoji: {
      fontSize: 28,
      lineHeight: 28,
    },
    termsTitleWrap: {
      flex: 1,
      gap: 2,
    },
    termsSubtitle: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: typography.bodyWeight,
    },
    termsSectionTitle: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 17,
      fontWeight: "600",
    },
    termsList: {
      gap: 10,
    },
    termBulletRow: {
      alignItems: "flex-start",
      flexDirection: "row",
      gap: 8,
    },
    termBulletDot: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 17,
      lineHeight: 22,
    },
    termBulletText: {
      color: colors.muted,
      flex: 1,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: typography.bodyWeight,
      lineHeight: 22,
    },
    // #466 — preserve admin newlines in freeform custom T&Cs (esp. web).
    termsFreeformBody: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: typography.bodyWeight,
      lineHeight: 22,
      ...(Platform.OS === "web"
        ? ({ whiteSpace: "pre-wrap" } as object)
        : null),
    },
    relatedSection: {
      gap: 18,
    },
    relatedRow: {
      gap: 12,
      paddingRight: spacing.md,
    },
  });
}
