import { useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  AppState,
  Platform,
  RefreshControl,
  ScrollView,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { CustomerAccountResourceState } from "@mobile/account/CustomerAccountResourceState";
import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import {
  resolveShopTerms,
  type CategoryPolicyPayload,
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
import { mapPublicShopCoupons } from "@mobile/api/shopCouponMapper";
import type { ShopCoupon } from "@mobile/api/shopCouponTypes";
import { listedRateOutcome } from "@mobile/api/compareRank";
import {
  mapMerchantOfferToShopDetail,
  UNNAMED_SHOP_NAME,
  type ShopCompetitorRateLabel,
} from "@mobile/api/merchantMapper";
import { formatPercentValue } from "@mobile/api/offerCashbackFormat";
import { CompareShopSection } from "@mobile/screens/compare/CompareShopSection";
import { CompareVsCard } from "@mobile/screens/compare/CompareVsCard";
import { getMobileEnv } from "@mobile/config/env";
import {
  isCompareEnabled,
  isInvolveXtraShopsEnabled,
  isWebMcpEnabled,
} from "@mobile/config/featureFlags";
import { useMarketCompareEnabled } from "@mobile/navigation/appChrome";
import { useCustomerShellVariant } from "@mobile/navigation/CustomerShellProvider";
import { DESIGN_MIX_LEGACY_DOCK_HEIGHT, isDesignMixOn } from "@mobile/design/designMix";
import { ShopDetailV2Body } from "@mobile/screens/v2/shop/ShopDetailV2Body";
import { ShopDetailV2Skeleton } from "@mobile/screens/v2/shop/ShopDetailV2Skeleton";
import { ShopV2CashbackTips } from "@mobile/screens/v2/shop/ShopV2CashbackTips";
import { ShopV2QuestCard } from "@mobile/screens/v2/shop/ShopV2QuestCard";
import { ShopV2ReferralCard } from "@mobile/screens/v2/shop/ShopV2ReferralCard";
import { ActivateConfirmSheet } from "@mobile/webmcp/ActivateConfirmSheet";
import { getWebMcpSession, useWebMcpSnapshot } from "@mobile/webmcp/session";
import type { CashbackActivationLastStage } from "@gogocash/analytics-schema";
import {
  trackAffiliateLinkFailed,
  trackAffiliateLinkOpened,
  trackCashbackActivationAbandoned,
  trackCashbackActivationStarted,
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
import { useReferralBonusPercent } from "@mobile/api/referralBonus";
import { buildReferralCardCopy } from "@mobile/api/referralBonusCopy";
import { buildLoginRedirectWithCallback } from "@mobile/auth/routeGuard";
import {
  consumePendingShopNowIntentDetails,
  peekPendingShopNowIntent,
  setPendingShopNowIntent,
} from "@mobile/auth/shopNowIntent";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { CustomerDesktopFooter } from "@mobile/components/CustomerDesktopFooter";
import { CustomerDesktopFooterSlot } from "@mobile/components/CustomerDesktopFooterSlot";
import { CustomerMobileBottomNav } from "@mobile/components/CustomerMobileBottomNav";
import { DualPaneLayout } from "@mobile/components/layout/DualPaneLayout";
import { ShopDualPaneList } from "@mobile/components/layout/ShopDualPaneList";
import { bottomNavScrollProps } from "@mobile/components/bottomNavScrollCollapse";
import { useWindowLayout } from "@mobile/hooks/useWindowLayout";
import { ShopCashbackTipsPanel } from "@mobile/components/shop/ShopCashbackTipsPanel";
import { ShopCouponDeals } from "@mobile/components/shop/ShopCouponDeals";
import { ShopRedirectOverlay } from "@mobile/components/ShopRedirectOverlay";
import {
  isRetryableMintFailureKind,
  mintFailureKind,
  type MintFailureKind,
} from "@mobile/features/mintFailureKind";
import { requestLegalAcceptancePrompt } from "@mobile/legal/legalAcceptanceRecheck";
import { useToast } from "@mobile/hooks/useToast";
import { useReferralInviteLink } from "@mobile/auth/useReferralInviteLink";
import { useLocale } from "@mobile/i18n/LocaleProvider";
import { toastErrorMessages } from "@mobile/i18n/toastMessages";
import { useCopy } from "@mobile/i18n/useCopy";
import { copyToClipboard } from "@mobile/lib/clipboard";
import { haptics } from "@mobile/lib/haptics";
import { openTrackedDestination } from "@mobile/lib/openTrackedDestination";
import {
  getDesktopShellOffset,
  getResponsiveHomeLayoutMetrics,
  mobileShellLayout,
  webShopDetailGroceryGalaxy,
} from "@mobile/design/webDesignParity";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { spacing } from "@mobile/theme/tokens";
import { ShopCashbackRail } from "@mobile/screens/customerShopDetail/ShopCashbackRail";
import { ShopDetailSkeleton } from "@mobile/screens/customerShopDetail/ShopDetailSkeleton";
import { ShopExploreRelated } from "@mobile/screens/customerShopDetail/ShopExploreRelated";
import { ShopHero } from "@mobile/screens/customerShopDetail/ShopHero";
import { ShopQuestBanner } from "@mobile/screens/customerShopDetail/ShopQuestBanner";
import { ShopReferralCard } from "@mobile/screens/customerShopDetail/ShopReferralCard";
import { ShopTermsPanel } from "@mobile/screens/customerShopDetail/ShopTermsPanel";
import { ShopTrackingPeriod } from "@mobile/screens/customerShopDetail/ShopTrackingPeriod";
import {
  questBannerAssets,
  shopBannerAssets,
  type ShopDetail,
} from "@mobile/screens/customerShopDetail/shopDetailModel";
import { BrandGuideBody } from "@mobile/screens/guide/brand/BrandGuide";
import { brandGuideSampleCoupons } from "@mobile/screens/guide/brand/brandGuideModel";
import { createShopDetailScreenStyles } from "@mobile/screens/customerShopDetail/shopDetailStyles";

// Re-exported so existing importers keep the screen's import path.
export { createShopDetailScreenStyles };

type ShopbackRateView = {
  rate: string;
  asOf: string;
  caveat: ShopCompetitorRateLabel["caveat"];
};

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
  // Owner, 2026-10-03 (supersedes #1090): the top-left back button returns to
  // the previous page, and to Home when there is no history (a deep link,
  // refresh or cold start), never a silent no-op.
  const handleBack = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace("/");
    }
  }, [router]);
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
  // v2 (Gojek-pattern) phone/tablet body — presentation only, in its own files
  // under screens/v2/shop. Everything it calls back into stays in this
  // controller. Desktop is always legacy (the hook resolves it at 1024).
  const shellVariant = useCustomerShellVariant();
  const showV2Body =
    shellVariant === "v2" && !isDesktop && !embeddedInDualPane;
  // Local design mix: the new shop page on the old base (dev builds only).
  const showShopBodyV2 =
    showV2Body || (isDesignMixOn("shopPage") && !isDesktop && !embeddedInDualPane);
  const fixtureShop = webShopDetailGroceryGalaxy;
  const [redirecting, setRedirecting] = useState(false);
  const [redirectFailed, setRedirectFailed] = useState(false);
  // #1251: whether the LAST mint failure is worth retrying. Kept separate from
  // `redirectFailed` because the wall is shown for every failure, but only a
  // transient one may advertise recovery.
  const [failureKind, setFailureKind] = useState<MintFailureKind | null>(null);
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
    document.title = `${shop.brand} — Cashback up to ${shop.cashback}`;

    return () => {
      document.title = previousTitle;
    };
  }, [merchantReady, shop.brand, shop.cashback]);
  // Dynamic "Share & earn {n}%" copy from the live FeeRate.referral_bonus_percent
  // (single source of truth). Falls back to the fixture copy until/if the public
  // read resolves, so the card never flashes a broken or 0% bonus.
  const referralBonusPercent = useReferralBonusPercent();
  const referralCopy = buildReferralCardCopy(
    referralBonusPercent,
    shop.referral,
  );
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
  const coupons = mapPublicShopCoupons(couponResource.data);
  // Category-policy terms carry per-locale translations; without the member's
  // locale they always resolved to English.
  const { locale } = useLocale();
  const shopTerms = resolveShopTerms({
    customTerms: shop.customTerms,
    fallback: shop.terms,
    locale,
    noteToUser: shop.noteToUser,
    policyPayload: policyResource.data,
    source: merchantResource.source,
  });

  // Copy the member's OWN invite link (the one attribution credits — same source
  // as /referral), then confirm with a transient toast + success haptic. This used
  // to toast "Copied" while copying nothing. Reuses the translated "Copied to
  // clipboard" string (walletTransactionsCopied -> Thai "คัดลอกแล้ว"); a failed
  // copy says so and never claims success. The handler itself sits below the
  // session snapshot, because a guest is sent to sign in instead.
  const inviteLink = useReferralInviteLink();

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
  // Share now. A guest has no invite link of their own, so they sign in and
  // come back to this shop — never a copied demo link or a false "Copied". A
  // member copies their own link; a link that is not ready yet reports the
  // copy failure instead of claiming success.
  const handleShareReferral = () => {
    if (authReady && !isAuthed) {
      const callback =
        liveXtra && xtraShopId
          ? `/shop/${shop.id}?xtra=1&xtraShopId=${encodeURIComponent(String(xtraShopId))}`
          : `/shop/${shop.id}`;
      router.push(buildLoginRedirectWithCallback(callback) as never);
      return;
    }
    if (!authReady || !hasSessionIdentity || !inviteLink.inviteUrl) {
      toast.show(tc(toastErrorMessages.copyFailed), { variant: "error" });
      return;
    }
    void copyToClipboard(inviteLink.inviteUrl).then((ok) => {
      if (!ok) {
        toast.show(tc(toastErrorMessages.copyFailed), { variant: "error" });
        return;
      }
      toast.show(tc("Copied to clipboard"));
      void haptics.success();
    });
  };
  type ClickoutAttempt = {
    identity: MobileSessionIdentity;
    route: string | null;
  };
  const clickoutAttemptRef = useRef<ClickoutAttempt | null>(null);
  const mintedLinkRef = useRef<Promise<string | null> | null>(null);
  const clickoutInFlightRef = useRef(false);
  // Guards a double-open when the awaited mint and an explicit fallback race.
  // Reset at the start of every redirect.
  const redirectOpenedRef = useRef(false);
  // Activation funnel timing for D9 affiliate click-out telemetry.
  const activationStartedAtRef = useRef<number | null>(null);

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
      }
      trackAffiliateLinkOpened(null, {
        brandId: shop.id,
        openMethod: outcome.method,
        timeToOpenMs,
        ...shopActivationDetail(shop, liveXtra, xtraShopId),
      });
      clickoutInFlightRef.current = false;
      return;
    }
    // Genuinely reachable now, on both platforms: a native openURL rejection or
    // a web location.assign throw. Show the same fail-closed wall a mint
    // failure shows and HOLD the single-flight guard — `retryFailedRedirect` is
    // the sole releaser, exactly as on the mint-failure path.
    setRedirectFailed(true);
    setFailureKind("transient");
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
    if (isStaleClickout(attempt)) {
      abandonStaleClickout();
      return;
    }
    if (!redirectOpenedRef.current) {
      setRedirectFailed(true);
    }
  };

  const reportMintFallback = (
    reason: MintFallbackReason,
    detail?: MintFallbackDetail,
  ) => {
    setFailureKind(mintFailureKind(reason, detail?.status));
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
    };
    clickoutAttemptRef.current = attempt;
    clickoutInFlightRef.current = true;
    redirectOpenedRef.current = false;
    setRedirectFailed(false);
    setFailureKind(null);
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
    };
    clickoutAttemptRef.current = attempt;
    clickoutInFlightRef.current = true;
    redirectOpenedRef.current = false;
    setRedirectFailed(false);
    setFailureKind(null);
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
      case "login_then_mint": {
        trackCashbackActivationAbandoned(null, {
          brandId: shop.id,
          lastStage: "login_required",
          elapsedMs:
            activationStartedAtRef.current == null
              ? undefined
              : Date.now() - activationStartedAtRef.current,
        });
        setPendingShopNowIntent(shop.id);
        // Preserve the Xtra marker so the post-login redirect still takes the
        // Xtra click path (API-tagged pre-minted link) rather than minting (#711).
        const callback =
          liveXtra && xtraShopId
            ? `/shop/${shop.id}?xtra=1&xtraShopId=${encodeURIComponent(String(xtraShopId))}`
            : `/shop/${shop.id}`;
        router.push(buildLoginRedirectWithCallback(callback) as never);
        return;
      }
      case "mint_on_session":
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

  useEffect(() => {
    getWebMcpSession().setCheckoutOpener(() => {
      clickoutInFlightRef.current = false;
      handleShopNowRef.current();
    });
    return () => {
      getWebMcpSession().setCheckoutOpener(null);
    };
  }, []);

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
      case "login_then_mint": {
        trackCashbackActivationAbandoned(null, {
          brandId: shop.id,
          lastStage: "login_required",
          elapsedMs:
            activationStartedAtRef.current == null
              ? undefined
              : Date.now() - activationStartedAtRef.current,
        });
        setPendingShopNowIntent(shop.id, { couponId: coupon.id });
        router.push(
          buildLoginRedirectWithCallback(`/shop/${shop.id}`) as never,
        );
        return;
      }
      case "mint_on_session":
        beginCouponRedirect(coupon);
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
    const retry = retryRedirectRef.current;
    if (!retry) return;
    setRedirectFailed(false);
    setFailureKind(null);
    clickoutInFlightRef.current = false;
    retry();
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
    setRedirecting(false);
    setRedirectFailed(false);
    setFailureKind(null);
    clickoutInFlightRef.current = false;
    if (activationStartedAtRef.current !== null) {
      trackCashbackActivationAbandoned(null, {
        brandId: shop.id,
        lastStage,
        elapsedMs: Date.now() - activationStartedAtRef.current,
      });
    }
  };

  const cancelFailedRedirect = () => finishFailedRedirect("mint_failed");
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
    if (intent.couponId) {
      const coupon = coupons.find(
        (candidate) =>
          candidate.id === intent.couponId &&
          candidate.codeEnabled === false &&
          candidate.linkAvailable,
      );
      if (coupon) {
        // The pre-login tap already emitted started/abandoned; the resumed
        // click-out restarts the timer for affiliate_link_opened.
        activationStartedAtRef.current = Date.now();
        beginCouponRedirect(coupon);
      }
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
        onBack={handleBack}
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
          <ShopReferralCard
            onShare={handleShareReferral}
            referralCopy={referralCopy}
          />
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

  const handleRefresh = () => {
    merchantResource.retry();
    couponResource.retry();
  };
  const refreshControl = (
    <RefreshControl
      onRefresh={handleRefresh}
      refreshing={false}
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
      onBack={handleBack}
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
      dockBarHeight={shellVariant === "v2" ? undefined : DESIGN_MIX_LEGACY_DOCK_HEIGHT}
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
        <ShopV2ReferralCard
          bonusPercent={referralBonusPercent}
          onShare={handleShareReferral}
          referralCopy={referralCopy}
        />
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
      onRetry={
        isRetryableMintFailureKind(failureKind)
          ? retryFailedRedirect
          : undefined
      }
      onReviewTerms={reviewTermsForFailedRedirect}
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
      </View>
    );
  }

  return (
    <View style={styles.viewport}>
      {detailBody}
      {redirectOverlay}
      {webmcpSheet}
    </View>
  );
}
