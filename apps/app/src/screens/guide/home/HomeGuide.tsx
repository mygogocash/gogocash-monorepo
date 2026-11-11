import { useRouter } from "expo-router";
import { forwardRef, useMemo, useState } from "react";
import { Image, View, useWindowDimensions } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { SideScrollRow } from "@mobile/components/SideScrollRow";
import { motion } from "@mobile/theme/motion";
import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import { useFavoriteBrands } from "@mobile/account/FavoriteBrandsProvider";
import type { TopBrandCard } from "@mobile/account/topBrandResource";
import { referralCashBonusPercent, useReferralProgramme } from "@mobile/api/referralProgramme";
import { mapPublicShopCoupons } from "@mobile/api/shopCouponMapper";
import type { ShopCoupon } from "@mobile/api/shopCouponTypes";
import { resolveListRate } from "@mobile/components/v2/shops/shopListV2Model";
import { getMobileEnv } from "@mobile/config/env";
import { isDailyCheckinEnabled } from "@mobile/config/featureFlags";
import { applyDesignMixSoonTags } from "@mobile/design/designMix";
import { GuideSection } from "@mobile/design/guide/GuideControls";
import { GuideCouponCard } from "@mobile/design/guide/GuideCouponCard";
import { GuideServiceTile, guideServiceHref, guideServiceRate, type GuideServiceRates } from "@mobile/design/guide/GuideServiceTile";
import { GuideSheet } from "@mobile/design/guide/GuideSheet";
import { GuideHeart, useGuideTopBrands } from "@mobile/design/guide/GuideShops";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE_ROUND } from "@mobile/design/guide/guideTokens";
import { HOW_IT_WORKS_COPY } from "@mobile/howItWorks/howItWorksModel";
import { useHowItWorksEntry } from "@mobile/howItWorks/useHowItWorksEntry";
import { useCopy } from "@mobile/i18n/useCopy";
import { resolveHomeCustomerServices } from "@mobile/navigation/customerServiceRegistry";
import { useHomeServicePreference } from "@mobile/navigation/homeServicePreference";
import { useCustomerServices } from "@mobile/navigation/useCustomerServices";
import { InviteePhonePrompt } from "@mobile/referral/InviteePhonePrompt";
import { HomeV2DailyRewardsCard } from "@mobile/screens/home/HomeV2DailyRewardsCard";
import { selectHomePromotions } from "@mobile/screens/home/HomeV2PromotionsGrid";
import { useServiceNavigation } from "@mobile/screens/home/HomeServiceLauncher";
import { ADD_FAVORITE_HREF, favoriteShopsOverflow, HOME_FAVORITE_SHOPS_FIT, resolveFavoriteShopChips } from "@mobile/screens/home/homeFavoriteShopsModel";
import { useBangkokDayClock } from "@mobile/screens/v2/deals/useBangkokDayClock";
import { ChevronRight, CircleUserRound, Gift, Info, Plus, Wallet, type IconComponent } from "@mobile/theme/icons";
import { useGuide, useGuideIsDark } from "@mobile/design/guide/useGuide";
import { AMOUNT_HIDDEN_COPY, maskAmountText, useAmountsHidden } from "@mobile/wallet/hideAmounts";

import { guideMoneyText, useGuideWalletMetrics } from "../guideWalletMetrics";
import { GuideFlashSaleBar } from "./GuideFlashSaleBar";
import { HOME_GUIDE_COUPON_TINTS, HOME_GUIDE_COUPON_TINTS_DARK, homeGuideSampleCoupons, homeGuideTopRates } from "./homeGuideModel";

/** "Popular brands" lists brands, so See all opens Explore Brands (owner, 2026-10-11), as the Shop tile. */
const BRAND_PAGE_HREF = "/brand";
/** Preview build only: the drawing's four favourites, taken from the real top shops. */
const SAMPLE_FAVORITES = ["Shopee", "Lotus's", "Klook Travel", "Trip.com"] as const;
/** 64 wide tiles 16 apart: the Profile row's 80 pitch, so on a 375 to 390 phone the fifth logo peeks past the edge. */
const FAVORITE_SCROLL_GAP = 16;

/** 8 tiles, 4 a row (GuideServiceTile): "สูงสุด x%" on Shop and Travel. */
function ServiceGrid({ rates }: { rates: GuideServiceRates }) {
  const tc = useCopy();
  const services = useCustomerServices();
  const { preference, ready } = useHomeServicePreference();
  const openService = useServiceNavigation();
  if (!ready) return null;
  const tiles = applyDesignMixSoonTags(resolveHomeCustomerServices(services, preference));
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", paddingTop: 8, rowGap: 16 }} testID="guide-home-services">
      {tiles.map((service) => (
        <GuideServiceTile
          key={service.id}
          // The favourites tile is named as the page it opens, รายการโปรด (owner, 2026-10-11).
          label={tc(service.id === "favorite" ? "My favorites" : service.label)}
          onPress={() => openService(guideServiceHref(service))}
          rate={guideServiceRate(service.id, rates)}
          service={service}
        />
      ))}
    </View>
  );
}

/** 150 wide card: a quiet label, a bold value, a 32 Tint tile with the icon. `spoken` replaces the value for screen readers. */
function QuickCard({
  icon: Icon,
  label,
  onPress,
  spoken,
  testID,
  value,
}: {
  icon: IconComponent;
  label: string;
  onPress: () => void;
  spoken?: string;
  testID?: string;
  value: string;
}) {
  const g = useGuide();
  return (
    <MotionPressable
      hoverLift={false}
      accessibilityLabel={`${label} ${spoken ?? value}`}
      accessibilityRole="button"
      onPress={onPress}
      pressedTint={g.surface}
      style={{
        alignItems: "center",
        backgroundColor: g.card,
        borderColor: g.line,
        borderRadius: 16,
        borderWidth: 1,
        flexDirection: "row",
        flexShrink: 0,
        gap: 8,
        justifyContent: "space-between",
        padding: 12,
        width: 150,
      }}
      testID={testID}
    >
      <View style={{ flexShrink: 1, minWidth: 0 }}>
        <GText color={g.ink2} numberOfLines={1} size={12}>
          {label}
        </GText>
        <GText bold numberOfLines={1} size={14}>
          {value}
        </GText>
      </View>
      <View style={{ alignItems: "center", backgroundColor: g.tint, borderRadius: 12, flexShrink: 0, height: 32, justifyContent: "center", width: 32 }}>
        <Icon color={g.green} size={20} />
      </View>
    </MotionPressable>
  );
}

/** `onCheckIn` null hides the check-in card: this build has no Daily Rewards (as today's Home). */
function QuickCards({ onCheckIn }: { onCheckIn: (() => void) | null }) {
  const tc = useCopy();
  const router = useRouter();
  const metrics = useGuideWalletMetrics();
  const withdrawable = metrics?.find((metric) => metric.metricId === "gogocashWithdrawable");
  const withdrawableText = withdrawable ? `${withdrawable.amount} ${withdrawable.currency}` : guideMoneyText(undefined);
  // The money card's eye (Wallet, Profile) hides this balance too: "***** THB", spoken as "Amount hidden".
  const withdrawableShown = useAmountsHidden() ? maskAmountText(withdrawableText) : withdrawableText;
  // #3101 — the invite card promises a bonus only while the admin switch is on.
  const bonus = referralCashBonusPercent(useReferralProgramme()) !== null;
  return (
    <SideScrollRow gap={12}>
      <QuickCard
        icon={Wallet}
        label={tc("Withdrawable")}
        onPress={() => router.push("/wallet")}
        spoken={withdrawableShown === withdrawableText ? undefined : tc(AMOUNT_HIDDEN_COPY)}
        testID="guide-home-withdrawable"
        value={withdrawableShown}
      />
      {onCheckIn ? <QuickCard icon={Gift} label={tc("Check in today")} onPress={onCheckIn} testID="guide-home-checkin" value={tc("Get points")} /> : null}
      <QuickCard icon={CircleUserRound} label={tc("Invite friends")} onPress={() => router.push("/referral")} value={bonus ? tc("Get a bonus") : tc("Share now")} />
    </SideScrollRow>
  );
}

/**
 * "สิ่งที่ควรรู้ก่อนช้อป" under the quick cards (owner pick A, 2026-11-04): members
 * said the rules felt hidden, so Home opens How GoGoCash works in one tap.
 * Shows only while `how-it-works-v1` is on.
 */
function HowItWorksStrip() {
  const g = useGuide();
  const tc = useCopy();
  const openHowItWorks = useHowItWorksEntry();
  if (!openHowItWorks) return null;
  return (
    <MotionPressable
      accessibilityRole="link"
      hoverLift={false}
      onPress={openHowItWorks}
      style={{ alignItems: "center", backgroundColor: g.tint, borderRadius: 12, flexDirection: "row", gap: 8, minHeight: 44, paddingHorizontal: 12, paddingVertical: 10 }}
      testID="guide-home-how-it-works"
    >
      <Info color={g.greenText} size={20} />
      <GText bold size={14} style={{ flex: 1 }}>
        {tc(HOW_IT_WORKS_COPY.homeStrip)}
      </GText>
      <ChevronRight color={g.greenText} size={16} />
    </MotionPressable>
  );
}

/**
 * "แบรนด์โปรดของฉัน": every saved brand as a 56 logo circle, then a dashed add button.
 * Four and Add fill the width as drawn; with more, the row swipes sideways
 * (founder report 2026-11-08: it showed four at most and could not swipe).
 */
function FavoriteShops({ topBrands }: { topBrands: readonly TopBrandCard[] }) {
  const g = useGuide();
  const tc = useCopy();
  const router = useRouter();
  const { favoriteBrands, favoriteIds } = useFavoriteBrands();
  const saved = resolveFavoriteShopChips(favoriteBrands, favoriteIds, topBrands);
  const sample = getMobileEnv().accountDataSource === "fixtures" && saved.length === 0;
  const chips = sample
    ? SAMPLE_FAVORITES.flatMap((name) => topBrands.filter((brand) => brand.brand === name)).map((brand) => ({
        href: brand.href ?? "/shops",
        id: brand.id ?? brand.brand,
        logoUri: brand.logoUri,
        name: brand.brand,
      }))
    : saved;
  const tiles = (
    <>
      {chips.map((chip) => (
        <MotionPressable hoverLift={false} accessibilityLabel={chip.name} accessibilityRole="link" key={chip.id} onPress={() => router.push(chip.href as never)} style={{ alignItems: "center", gap: 8, width: 64 }}>
          <Image accessibilityIgnoresInvertColors source={{ uri: chip.logoUri }} style={{ backgroundColor: g.surface, borderRadius: GUIDE_ROUND, height: 56, width: 56 }} />
          <GText numberOfLines={1} size={12}>
            {chip.name}
          </GText>
        </MotionPressable>
      ))}
      <MotionPressable hoverLift={false} accessibilityLabel={tc("Add")} accessibilityRole="button" onPress={() => router.push(ADD_FAVORITE_HREF as never)} style={{ alignItems: "center", gap: 8, width: 64 }}>
        <View
          style={{ alignItems: "center", borderColor: g.lineStrong, borderRadius: GUIDE_ROUND, borderStyle: "dashed", borderWidth: 1, height: 56, justifyContent: "center", width: 56 }}
        >
          <Plus color={g.ink3} size={20} />
        </View>
        <GText color={g.ink3} size={12}>
          {tc("Add")}
        </GText>
      </MotionPressable>
    </>
  );
  const full = chips.length === HOME_FAVORITE_SHOPS_FIT;
  return (
    <GuideSection action={{ label: tc("See all"), onPress: () => router.push("/favorite") }} title={tc("My favorite brands")}>
      {favoriteShopsOverflow(chips.length) ? (
        <SideScrollRow gap={FAVORITE_SCROLL_GAP} testID="guide-home-favorite-shops">
          {tiles}
        </SideScrollRow>
      ) : (
        <View style={{ flexDirection: "row", gap: full ? 0 : 10, justifyContent: full ? "space-between" : "flex-start" }} testID="guide-home-favorite-shops">
          {tiles}
        </View>
      )}
    </GuideSection>
  );
}

/** "ดีลและคูปอง": coupons from every shop (the drawing's four in the preview build). */
function Deals({ topBrands }: { topBrands: readonly TopBrandCard[] }) {
  const tc = useCopy();
  const tints = useGuideIsDark() ? HOME_GUIDE_COUPON_TINTS_DARK : HOME_GUIDE_COUPON_TINTS;
  const router = useRouter();
  const now = useBangkokDayClock();
  const resource = useCustomerAccountResource<never[], unknown>({ fixtureData: [], resourceId: "publicCoupons" });
  const live = useMemo(() => selectHomePromotions(mapPublicShopCoupons(resource.data), now), [now, resource.data]);
  const coupons: readonly ShopCoupon[] = live.length === 0 && getMobileEnv().accountDataSource === "fixtures" ? homeGuideSampleCoupons(new Date(now)) : live;
  if (coupons.length === 0) return null;
  const logoFor = (coupon: ShopCoupon) => {
    const uri = coupon.brandLogoUri ?? topBrands.find((brand) => brand.brand === coupon.brandName)?.logoUri;
    return uri ? { uri } : null;
  };
  return (
    <GuideSection action={{ label: tc("See all"), onPress: () => router.push("/coupons") }} title={tc("Deals and coupons")}>
      <SideScrollRow gap={12}>
        {coupons.map((coupon, index) => (
          <GuideCouponCard
            coupon={coupon}
            key={coupon.id}
            logo={logoFor(coupon)}
            onPress={() => router.push((coupon.brandId ? `/shop/${coupon.brandId}` : "/coupons") as never)}
            tint={tints[index % tints.length]}
          />
        ))}
      </SideScrollRow>
    </GuideSection>
  );
}

/**
 * "แบรนด์ยอดนิยม": two across, square logo with the heart, name, then "เงินคืนสูงสุด" in Ink 3 and the rate in 20 Bold.
 * Every brand on the admin-curated Top Brands list shows (at most 30, `MAX_TOP_BRANDS` in the API), not only
 * the first four (owner, 2026-10-22).
 */
const TopShops = forwardRef<View, { brands: readonly TopBrandCard[] }>(function TopShops({ brands }, ref) {
  const g = useGuide();
  const tc = useCopy();
  const router = useRouter();
  const { width } = useWindowDimensions();
  const side = Math.floor((width - 32 - 12) / 2);
  if (brands.length === 0) return null;
  return (
    <View collapsable={false} ref={ref}>
      <GuideSection action={{ label: tc("See all"), onPress: () => router.push(BRAND_PAGE_HREF) }} title={tc("Popular brands")}>
        <View style={{ columnGap: 12, flexDirection: "row", flexWrap: "wrap", rowGap: 20 }} testID="guide-home-popular-brands">
          {brands.map((brand) => (
            <MotionPressable hoverLift={false} pressScale={motion.scale.tilePress} accessibilityLabel={brand.brand} accessibilityRole="link" key={brand.id ?? brand.brand} onPress={() => router.push((brand.href ?? "/shops") as never)} style={{ width: side }}>
              <View>
                <Image accessibilityIgnoresInvertColors source={{ uri: brand.logoUri }} style={{ backgroundColor: g.surface, borderRadius: 16, height: side, width: side }} />
                <GuideHeart brand={brand} />
              </View>
              <GText bold numberOfLines={1} size={14} style={{ marginTop: 8 }}>
                {brand.brand}
              </GText>
              {/* #3129 — no member rate ('' from the API): "Earn cashback", no figure. */}
              {resolveListRate(brand.cashback) === null ? (
                <GText color={g.ink3} size={12}>
                  {tc("Earn cashback")}
                </GText>
              ) : (
                <View style={{ alignItems: "baseline", flexDirection: "row", justifyContent: "space-between" }}>
                  <GText color={g.ink3} size={12}>
                    {tc("Cashback up to")}
                  </GText>
                  <GText bold color={g.greenText} size={20}>
                    {brand.cashback}
                  </GText>
                </View>
              )}
            </MotionPressable>
          ))}
        </View>
      </GuideSection>
    </View>
  );
});

/** Home's white sheet from the design guide (drawing "Home"); the green top above it is kept as it is. */
export const HomeGuideSheet = forwardRef<View, { brandCatalogData: unknown }>(function HomeGuideSheet({ brandCatalogData }, topShopsRef) {
  const tc = useCopy();
  const [checkInOpen, setCheckInOpen] = useState(false);
  // The card and its sheet follow the Daily Rewards build flag, as today's Home does,
  // so the shortcut never opens an empty sheet (owner, 2026-10-18).
  const checkInBuilt = isDailyCheckinEnabled();
  const topBrands = useGuideTopBrands(40);
  return (
    <>
      <ServiceGrid rates={homeGuideTopRates(brandCatalogData, topBrands.map((brand) => brand.cashback))} />
      <QuickCards onCheckIn={checkInBuilt ? () => setCheckInOpen(true) : null} />
      <HowItWorksStrip />
      {/* #2586 D18: asks an invited friend to verify their phone; nothing for anyone else. */}
      <InviteePhonePrompt />
      <GuideFlashSaleBar />
      <FavoriteShops topBrands={topBrands} />
      <Deals topBrands={topBrands} />
      <TopShops brands={topBrands} ref={topShopsRef} />
      {checkInBuilt ? (
        <GuideSheet onClose={() => setCheckInOpen(false)} title={tc("Check in today")} visible={checkInOpen}>
          <HomeV2DailyRewardsCard embedded />
        </GuideSheet>
      ) : null}
    </>
  );
});
