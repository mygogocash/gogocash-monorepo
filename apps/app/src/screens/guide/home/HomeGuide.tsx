import { useRouter } from "expo-router";
import { forwardRef, useMemo, useState } from "react";
import { Image, Pressable, ScrollView, View, useWindowDimensions } from "react-native";

import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import { useFavoriteBrands } from "@mobile/account/FavoriteBrandsProvider";
import type { TopBrandCard } from "@mobile/account/topBrandResource";
import { mapPublicShopCoupons } from "@mobile/api/shopCouponMapper";
import type { ShopCoupon } from "@mobile/api/shopCouponTypes";
import { getMobileEnv } from "@mobile/config/env";
import { applyDesignMixSoonTags } from "@mobile/design/designMix";
import { GuideSection } from "@mobile/design/guide/GuideControls";
import { GuideCouponCard } from "@mobile/design/guide/GuideCouponCard";
import { GuideSheet } from "@mobile/design/guide/GuideSheet";
import { GuideHeart, useGuideTopBrands } from "@mobile/design/guide/GuideShops";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE, GUIDE_ROUND } from "@mobile/design/guide/guideTokens";
import { useCopy } from "@mobile/i18n/useCopy";
import { resolveHomeCustomerServices } from "@mobile/navigation/customerServiceRegistry";
import { useHomeServicePreference } from "@mobile/navigation/homeServicePreference";
import { useCustomerServices } from "@mobile/navigation/useCustomerServices";
import { HomeV2DailyRewardsCard } from "@mobile/screens/home/HomeV2DailyRewardsCard";
import { selectHomePromotions } from "@mobile/screens/home/HomeV2PromotionsGrid";
import { useServiceNavigation } from "@mobile/screens/home/HomeServiceLauncher";
import { ADD_FAVORITE_HREF, HOME_FAVORITE_SHOPS_MAX, resolveFavoriteShopChips } from "@mobile/screens/home/homeFavoriteShopsModel";
import { useBangkokDayClock } from "@mobile/screens/v2/deals/useBangkokDayClock";
import {
  AirplaneTilt,
  BadgePercent,
  CircleUserRound,
  Gift,
  Heart,
  Link2,
  MapPin,
  Plus,
  SquaresFour,
  Storefront,
  Trophy,
  Wallet,
  type IconComponent,
} from "@mobile/theme/icons";

import { guideMoneyText, useGuideWalletMetrics } from "../guideWalletMetrics";
import { GuideFlashSaleBar } from "./GuideFlashSaleBar";
import { HOME_GUIDE_COUPON_TINTS, homeGuideSampleCoupons, homeGuideTopRates } from "./homeGuideModel";

const SERVICE_ICONS: Record<string, IconComponent> = {
  deals: BadgePercent,
  favorite: Heart,
  golink: Link2,
  gototrack: MapPin,
  more: SquaresFour,
  quest: Trophy,
  referral: CircleUserRound,
  shop: Storefront,
  travel: AirplaneTilt,
};
/**
 * The Shop tile and "Popular shops" show brands, so they open Explore Brands (owner,
 * 2026-10-11: brand > brand page). The live app's service registry keeps "/shops".
 */
const BRAND_PAGE_HREF = "/brand";
/** The faded icon on a "soon" tile. */
const SOON_ICON = "#A3ACA8";
/** Preview build only: the drawing's four favourites, taken from the real top shops. */
const SAMPLE_FAVORITES = ["Shopee", "Lotus's", "Klook Travel", "Trip.com"] as const;

/** 8 tiles, 4 a row: 52 Tint circles (Surface + faded when soon), 12 words, "สูงสุด x%" on Shop and Travel. */
function ServiceGrid({ rates }: { rates: { all: string | null; travel: string | null } }) {
  const tc = useCopy();
  const services = useCustomerServices();
  const { preference, ready } = useHomeServicePreference();
  const openService = useServiceNavigation();
  if (!ready) return null;
  const tiles = applyDesignMixSoonTags(resolveHomeCustomerServices(services, preference));
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", paddingTop: 8, rowGap: 16 }} testID="guide-home-services">
      {tiles.map((service) => {
        const soon = service.state === "comingSoon";
        const Icon = SERVICE_ICONS[service.id] ?? SquaresFour;
        // The favourites tile is named as the page it opens, รายการโปรด (owner, 2026-10-11).
        const label = tc(service.id === "favorite" ? "My favorites" : service.label);
        const rate = service.id === "shop" ? rates.all : service.id === "travel" ? rates.travel : null;
        return (
          <Pressable
            accessibilityLabel={soon ? `${label}, ${tc("Coming soon")}` : label}
            accessibilityRole="button"
            accessibilityState={{ disabled: soon }}
            disabled={soon}
            key={service.id}
            onPress={() => openService(service.id === "shop" ? BRAND_PAGE_HREF : service.href)}
            style={{ alignItems: "center", gap: 8, width: "25%" }}
          >
            <View style={{ alignItems: "center", backgroundColor: soon ? GUIDE.surface : GUIDE.tint, borderRadius: GUIDE_ROUND, height: 52, justifyContent: "center", width: 52 }}>
              <Icon color={soon ? SOON_ICON : GUIDE.green} size={24} />
              {rate ? (
                <View style={{ alignItems: "center", left: -40, position: "absolute", right: -40, top: -8 }}>
                  <View style={{ backgroundColor: GUIDE.badge, borderRadius: GUIDE_ROUND, paddingHorizontal: 8 }}>
                    <GText bold color={GUIDE.white} numberOfLines={1} size={10}>
                      {tc("Up to {rate}", { rate })}
                    </GText>
                  </View>
                </View>
              ) : null}
            </View>
            <GText color={soon ? GUIDE.ink3 : GUIDE.ink} numberOfLines={1} size={12}>
              {label}
            </GText>
          </Pressable>
        );
      })}
    </View>
  );
}

/** 150 wide card: a quiet label, a bold value, a 32 Tint tile with the icon. */
function QuickCard({ icon: Icon, label, onPress, testID, value }: { icon: IconComponent; label: string; onPress: () => void; testID?: string; value: string }) {
  return (
    <Pressable
      accessibilityLabel={`${label} ${value}`}
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => ({
        alignItems: "center",
        backgroundColor: pressed ? GUIDE.surface : GUIDE.white,
        borderColor: GUIDE.line,
        borderRadius: 16,
        borderWidth: 1,
        flexDirection: "row",
        flexShrink: 0,
        gap: 8,
        justifyContent: "space-between",
        padding: 12,
        width: 150,
      })}
      testID={testID}
    >
      <View style={{ flexShrink: 1, minWidth: 0 }}>
        <GText color={GUIDE.ink2} numberOfLines={1} size={12}>
          {label}
        </GText>
        <GText bold numberOfLines={1} size={14}>
          {value}
        </GText>
      </View>
      <View style={{ alignItems: "center", backgroundColor: GUIDE.tint, borderRadius: 12, flexShrink: 0, height: 32, justifyContent: "center", width: 32 }}>
        <Icon color={GUIDE.green} size={20} />
      </View>
    </Pressable>
  );
}

function QuickCards({ onCheckIn }: { onCheckIn: () => void }) {
  const tc = useCopy();
  const router = useRouter();
  const metrics = useGuideWalletMetrics();
  const withdrawable = metrics?.find((metric) => metric.metricId === "gogocashWithdrawable");
  return (
    <ScrollView contentContainerStyle={{ gap: 12, paddingRight: 16 }} horizontal showsHorizontalScrollIndicator={false} style={{ marginRight: -16 }}>
      <QuickCard
        icon={Wallet}
        label={tc("Withdrawable")}
        onPress={() => router.push("/wallet")}
        testID="guide-home-withdrawable"
        value={withdrawable ? `${withdrawable.amount} ${withdrawable.currency}` : guideMoneyText(undefined)}
      />
      <QuickCard icon={Gift} label={tc("Check in today")} onPress={onCheckIn} value={tc("Get points")} />
      <QuickCard icon={CircleUserRound} label={tc("Invite friends")} onPress={() => router.push("/referral")} value={tc("Get a bonus")} />
    </ScrollView>
  );
}

/** "ร้านโปรดของฉัน": four 56 logo circles and a dashed add button. */
function FavoriteShops({ topBrands }: { topBrands: readonly TopBrandCard[] }) {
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
    : saved.slice(0, HOME_FAVORITE_SHOPS_MAX);
  const full = chips.length >= HOME_FAVORITE_SHOPS_MAX;
  return (
    <GuideSection action={{ label: tc("See all"), onPress: () => router.push("/favorite") }} title={tc("My favorite shops")}>
      <View style={{ flexDirection: "row", gap: full ? 0 : 10, justifyContent: full ? "space-between" : "flex-start" }}>
        {chips.map((chip) => (
          <Pressable accessibilityLabel={chip.name} accessibilityRole="link" key={chip.id} onPress={() => router.push(chip.href as never)} style={{ alignItems: "center", gap: 8, width: 64 }}>
            <Image accessibilityIgnoresInvertColors source={{ uri: chip.logoUri }} style={{ backgroundColor: GUIDE.surface, borderRadius: GUIDE_ROUND, height: 56, width: 56 }} />
            <GText numberOfLines={1} size={12}>
              {chip.name}
            </GText>
          </Pressable>
        ))}
        <Pressable accessibilityLabel={tc("Add")} accessibilityRole="button" onPress={() => router.push(ADD_FAVORITE_HREF as never)} style={{ alignItems: "center", gap: 8, width: 64 }}>
          <View
            style={{ alignItems: "center", borderColor: GUIDE.lineStrong, borderRadius: GUIDE_ROUND, borderStyle: "dashed", borderWidth: 1, height: 56, justifyContent: "center", width: 56 }}
          >
            <Plus color={GUIDE.ink3} size={20} />
          </View>
          <GText color={GUIDE.ink3} size={12}>
            {tc("Add")}
          </GText>
        </Pressable>
      </View>
    </GuideSection>
  );
}

/** "ดีลและคูปอง": coupons from every shop (the drawing's four in the preview build). */
function Deals({ topBrands }: { topBrands: readonly TopBrandCard[] }) {
  const tc = useCopy();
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
      <ScrollView contentContainerStyle={{ gap: 12, paddingRight: 16 }} horizontal showsHorizontalScrollIndicator={false} style={{ marginRight: -16 }}>
        {coupons.map((coupon, index) => (
          <GuideCouponCard
            coupon={coupon}
            key={coupon.id}
            logo={logoFor(coupon)}
            onPress={() => router.push((coupon.brandId ? `/shop/${coupon.brandId}` : "/coupons") as never)}
            tint={HOME_GUIDE_COUPON_TINTS[index % HOME_GUIDE_COUPON_TINTS.length]}
          />
        ))}
      </ScrollView>
    </GuideSection>
  );
}

/** "ร้านยอดนิยม": two across, square logo with the heart, name, then "เงินคืนสูงสุด" in Ink 3 and the rate in 20 Bold. */
const TopShops = forwardRef<View, { brands: readonly TopBrandCard[] }>(function TopShops({ brands }, ref) {
  const tc = useCopy();
  const router = useRouter();
  const { width } = useWindowDimensions();
  const side = Math.floor((width - 32 - 12) / 2);
  if (brands.length === 0) return null;
  return (
    <View collapsable={false} ref={ref}>
      <GuideSection action={{ label: tc("See all"), onPress: () => router.push(BRAND_PAGE_HREF) }} title={tc("Popular shops")}>
        <View style={{ columnGap: 12, flexDirection: "row", flexWrap: "wrap", rowGap: 20 }}>
          {brands.map((brand) => (
            <Pressable accessibilityLabel={brand.brand} accessibilityRole="link" key={brand.id ?? brand.brand} onPress={() => router.push((brand.href ?? "/shops") as never)} style={{ width: side }}>
              <View>
                <Image accessibilityIgnoresInvertColors source={{ uri: brand.logoUri }} style={{ backgroundColor: GUIDE.surface, borderRadius: 16, height: side, width: side }} />
                <GuideHeart brand={brand} />
              </View>
              <GText bold numberOfLines={1} size={14} style={{ marginTop: 8 }}>
                {brand.brand}
              </GText>
              <View style={{ alignItems: "baseline", flexDirection: "row", justifyContent: "space-between" }}>
                <GText color={GUIDE.ink3} size={12}>
                  {tc("Cashback up to")}
                </GText>
                <GText bold color={GUIDE.greenText} size={20}>
                  {brand.cashback}
                </GText>
              </View>
            </Pressable>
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
  const topBrands = useGuideTopBrands(40);
  return (
    <>
      <ServiceGrid rates={homeGuideTopRates(brandCatalogData, topBrands.map((brand) => brand.cashback))} />
      <QuickCards onCheckIn={() => setCheckInOpen(true)} />
      <GuideFlashSaleBar />
      <FavoriteShops topBrands={topBrands} />
      <Deals topBrands={topBrands} />
      <TopShops brands={topBrands.slice(0, 4)} ref={topShopsRef} />
      <GuideSheet onClose={() => setCheckInOpen(false)} title={tc("Check in today")} visible={checkInOpen}>
        <HomeV2DailyRewardsCard />
      </GuideSheet>
    </>
  );
});
