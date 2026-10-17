import { useRouter } from "expo-router";
import { useRef, useState, type ReactElement, type ReactNode } from "react";
import {
  StyleSheet,
  View,
  type LayoutChangeEvent,
  type RefreshControlProps,
  type ScrollView,
} from "react-native";
import Animated, { useAnimatedScrollHandler, useSharedValue } from "react-native-reanimated";

import type { CustomerAccountResourceStatus } from "@mobile/account/customerAccountResource";
import type { ShopTermsViewModel } from "@mobile/account/policyResource";
import type { ShopCoupon } from "@mobile/api/shopCouponTypes";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Surfaces } from "@mobile/theme/v2Tokens";

import { ShopV2ActivationBar } from "./ShopV2ActivationBar";
import { ShopV2CollapsingHeader } from "./ShopV2CollapsingHeader";
import { ShopV2CouponList } from "./ShopV2CouponList";
import { ShopV2CouponsSummaryCard } from "./ShopV2CouponsSummaryCard";
import { ShopV2Hero } from "./ShopV2Hero";
import { ShopV2HowItWorks } from "./ShopV2HowItWorks";
import { ShopV2IdentityCard } from "./ShopV2IdentityCard";
import { ShopV2RatesCard } from "./ShopV2RatesCard";
import { ShopV2TermsCard } from "./ShopV2TermsCard";
import {
  SHOP_V2_ACTIVATION_BAR_ESTIMATE,
  SHOP_V2_CARD_OVERLAP,
  SHOP_V2_CONTENT_MAX_WIDTH,
  SHOP_V2_DOCK_BAR_HEIGHT,
  SHOP_V2_HEADER_BAR,
  SHOP_V2_HERO_BODY,
  isShopV2LogoShapedBanner,
  resolveShopV2CouponSummary,
  resolveShopV2HeaderThresholds,
  resolveShopV2HeroMode,
  type ShopDetailV2Shop,
} from "./shopDetailV2Model";

export type ShopDetailV2BodyProps = {
  readonly shop: ShopDetailV2Shop;
  readonly terms: ShopTermsViewModel;
  readonly coupons: readonly ShopCoupon[];
  readonly couponStatus: CustomerAccountResourceStatus;
  readonly onRetryCoupons: () => void;
  /**
   * The controller's handleBack: the header's back button (owner 2026-10-03).
   * Design mix: the legacy controller stages no back control (#1090), so without
   * one the body goes back itself, by the same rule (previous page, else Home).
   */
  readonly onBack?: () => void;
  /** The controller's handleShopNow — the only Shop Now on the page calls it. */
  readonly onShopNow: () => void;
  /** The controller's handleUseCoupon (login-then-mint / coupon mint unchanged). */
  readonly onUseCoupon: (coupon: ShopCoupon) => void;
  readonly authReady: boolean;
  readonly isAuthed: boolean;
  /** The controller's redirect state (mint in flight / wall up). Read-only here. */
  readonly redirecting: boolean;
  /** GoGoCompare outcome is a win — drives the "Best rate now" chip. */
  readonly bestRate: boolean;
  /** Involve Xtra shop (the controller's liveXtra) — shows the Xtra chip. Read-only here. */
  readonly isXtra?: boolean;
  readonly insets: { readonly top: number; readonly bottom: number };
  readonly refreshControl: ReactElement<RefreshControlProps>;
  /** Existing components rendered by the controller, reused unchanged. */
  readonly compareSlot: ReactNode;
  readonly tipsSlot: ReactNode;
  readonly referralSlot: ReactNode;
  readonly questSlot: ReactNode;
  readonly relatedSlot: ReactNode;
  /** The dock this screen renders (#1090 keeps it); null when not shown. */
  readonly dock: ReactNode;
  /** Height the dock takes above the safe area; the legacy floating nav is taller (design mix). */
  readonly dockBarHeight?: number;
};

/*
 * v2 (Gojek-pattern) phone/tablet body for /shop/[id]. Presentation only:
 * CustomerShopDetailScreen stays the controller for data, mint, Xtra, intent,
 * the redirect overlay and analytics, and hands this body the values and
 * handlers it already had. Legacy phone and desktop never mount it.
 *
 * Order: hero → identity sheet (stat strip: rate, cap, windows) → coupons
 * summary (only for real, loaded coupons) → how it works → rates → compare →
 * terms (before coupons: a coupon's Use is also a handoff) → Design D coupons
 * → tips → referral → quest → related. The floating Shop Now pill sits above
 * the dock; the compact title bar floats over the hero.
 */
export function ShopDetailV2Body({
  authReady,
  bestRate,
  compareSlot,
  couponStatus,
  coupons,
  dock,
  dockBarHeight = SHOP_V2_DOCK_BAR_HEIGHT,
  insets,
  isAuthed,
  isXtra = false,
  onBack,
  onRetryCoupons,
  onShopNow,
  onUseCoupon,
  questSlot,
  redirecting,
  referralSlot,
  refreshControl,
  relatedSlot,
  shop,
  terms,
  tipsSlot,
}: ShopDetailV2BodyProps) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const router = useRouter();
  const handleBack =
    onBack ?? (() => (router.canGoBack() ? router.back() : router.replace("/")));
  const reducedMotion = useReducedMotion();
  const scrollRef = useRef<ScrollView>(null);
  const scrollY = useSharedValue(0);
  const onScroll = useAnimatedScrollHandler({
    onScroll: (event) => {
      scrollY.value = event.contentOffset.y;
    },
  });
  // Both verdicts are keyed by the banner URI they were made for, so a new
  // banner starts clean without a reset effect (an effect would also run
  // after a child's first onLoad/onError and wipe that verdict).
  const [failedBannerUri, setFailedBannerUri] = useState<string | null>(null);
  // A loaded "banner" that is really a square logo (the mapper's logo_circle
  // fallback) drops the hero to the band + logo tile instead of a cropped logo.
  const [logoShapedBannerUri, setLogoShapedBannerUri] = useState<string | null>(null);
  const bannerFailed = shop.bannerUri != null && failedBannerUri === shop.bannerUri;
  const bannerLogoShaped = shop.bannerUri != null && logoShapedBannerUri === shop.bannerUri;
  const [barHeight, setBarHeight] = useState(SHOP_V2_ACTIVATION_BAR_ESTIMATE);
  const sectionsY = useRef(0);
  const termsY = useRef<number | null>(null);
  const couponsY = useRef<number | null>(null);
  const couponSummary = resolveShopV2CouponSummary(coupons, couponStatus);

  const heroMode = resolveShopV2HeroMode(shop.bannerUri, bannerFailed, bannerLogoShaped);
  const heroHeight = insets.top + SHOP_V2_HERO_BODY;
  const headerHeight = insets.top + SHOP_V2_HEADER_BAR;
  const dockVisible = dock != null;
  const dockHeight = dockVisible ? dockBarHeight + insets.bottom : 0;
  // The pill floats 16 above the dock, or 16 above the safe area without one.
  const barBottomPadding = dockVisible ? 16 : insets.bottom + 16;
  const thresholds = resolveShopV2HeaderThresholds({
    heroHeight,
    barHeight: headerHeight,
  });

  // Scroll in place to a section measured inside the sections column.
  const scrollToSection = (sectionY: number | null) => {
    if (sectionY == null) return;
    scrollRef.current?.scrollTo({
      animated: !reducedMotion,
      y: Math.max(0, sectionsY.current + sectionY - headerHeight - 8),
    });
  };
  // The rates card's amber exclusions row scrolls to the terms card in place.
  const scrollToTerms = () => scrollToSection(termsY.current);
  // The coupons summary card scrolls to the Design D coupon list the same way.
  const scrollToCoupons = () => scrollToSection(couponsY.current);

  return (
    <View style={[styles.frame, { backgroundColor: surfaces.page }]} testID="shop-detail-v2">
      <Animated.ScrollView
        contentContainerStyle={{ paddingBottom: dockHeight + barHeight + 24 }}
        onScroll={onScroll}
        ref={scrollRef}
        refreshControl={refreshControl}
        scrollEventThrottle={16}
        showsVerticalScrollIndicator={false}
      >
        <ShopV2Hero
          bannerUri={shop.bannerUri}
          brand={shop.brand}
          height={heroHeight}
          logoText={shop.logoText}
          logoUri={shop.logoUri}
          mode={heroMode}
          onBannerError={() => setFailedBannerUri(shop.bannerUri ?? null)}
          onBannerLoad={(width, height) => {
            if (isShopV2LogoShapedBanner(width, height)) {
              setLogoShapedBannerUri(shop.bannerUri ?? null);
            }
          }}
          reducedMotion={reducedMotion}
          scrollY={scrollY}
          topInset={insets.top}
        />
        <View style={styles.sheetWrap}>
          <ShopV2IdentityCard
            bestRate={bestRate}
            isXtra={isXtra}
            shop={shop}
          />
        </View>
        <View
          onLayout={(event: LayoutChangeEvent) => {
            sectionsY.current = event.nativeEvent.layout.y;
          }}
          style={[styles.column, styles.sections]}
        >
          {couponSummary ? (
            <ShopV2CouponsSummaryCard onPress={scrollToCoupons} summary={couponSummary} />
          ) : null}
          {/* Owner, 2026-09-29: rates first, then how tracking works. */}
          <ShopV2RatesCard onCheckExclusions={scrollToTerms} shop={shop} />
          <ShopV2HowItWorks steps={shop.trackingPeriod} />
          {compareSlot}
          <ShopV2TermsCard
            note={shop.note}
            onLayout={(event: LayoutChangeEvent) => {
              termsY.current = event.nativeEvent.layout.y;
            }}
            terms={terms}
          />
          {/* v2 voucher tickets keep Design D's information order (legacy still renders Design D). */}
          <View
            onLayout={(event: LayoutChangeEvent) => {
              couponsY.current = event.nativeEvent.layout.y;
            }}
            testID="shop-detail-v2-coupons"
          >
            <ShopV2CouponList
              brandId={shop.id}
              brandName={shop.brand}
              coupons={coupons}
              emptySubtitle={shop.deals.emptySubtitle}
              emptyTitle={shop.deals.emptyTitle}
              onRetry={onRetryCoupons}
              onUseCoupon={onUseCoupon}
              status={couponStatus}
              title={shop.deals.title}
            />
          </View>
          {tipsSlot}
          {referralSlot}
          {questSlot}
          {relatedSlot}
        </View>
      </Animated.ScrollView>
      <ShopV2CollapsingHeader
        brand={shop.brand}
        logoText={shop.logoText}
        logoUri={shop.logoUri}
        onBack={handleBack}
        reducedMotion={reducedMotion}
        scrollY={scrollY}
        shopId={shop.id}
        showFavorite={authReady && isAuthed}
        thresholds={thresholds}
        topInset={insets.top}
      />
      <ShopV2ActivationBar
        authReady={authReady}
        bottomOffset={dockHeight}
        bottomPadding={barBottomPadding}
        onLayout={(event: LayoutChangeEvent) => {
          const next = Math.round(event.nativeEvent.layout.height);
          if (next > 0) setBarHeight((current) => (current === next ? current : next));
        }}
        onShopNow={onShopNow}
        redirecting={redirecting}
        shop={shop}
      />
      {dock}
    </View>
  );
}

const styles = StyleSheet.create({
  frame: {
    flex: 1,
    position: "relative",
    width: "100%",
  },
  column: {
    width: "100%",
    maxWidth: SHOP_V2_CONTENT_MAX_WIDTH,
    alignSelf: "center",
    paddingHorizontal: 16,
  },
  // Full-bleed sheet on phones (its own 16 gutters inside), capped with the
  // column on tablet.
  sheetWrap: {
    width: "100%",
    maxWidth: SHOP_V2_CONTENT_MAX_WIDTH,
    alignSelf: "center",
    marginTop: -SHOP_V2_CARD_OVERLAP,
  },
  sections: {
    gap: 24,
    paddingTop: 16,
  },
});
