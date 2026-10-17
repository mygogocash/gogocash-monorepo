import { useRouter } from "expo-router";
import { useContext, useRef, useState, type ReactElement, type ReactNode } from "react";
import { Image, Pressable, ScrollView, View, useWindowDimensions, type ImageSourcePropType, type RefreshControlProps } from "react-native";

import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import { resolveCategoryIconKeys } from "@mobile/account/directoryCatalogResource";
import { useFavoriteBrands } from "@mobile/account/FavoriteBrandsProvider";
import type { ShopCoupon } from "@mobile/api/shopCouponTypes";
import { CategoryGlyph } from "@mobile/components/CategoryGlyph";
import { resolveListRate } from "@mobile/components/v2/shops/shopListV2Model";
import { GuideRoundButton, GuideSection } from "@mobile/design/guide/GuideControls";
import { GuideCouponCard } from "@mobile/design/guide/GuideCouponCard";
import { GuideGradientFill } from "@mobile/design/guide/GuideGradient";
import { GuideLogoRow, useGuideTopBrands } from "@mobile/design/guide/GuideShops";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE, GUIDE_ROUND, GUIDE_SHADOW, GUIDE_SHOP_BUTTON_STOPS } from "@mobile/design/guide/guideTokens";
import { useGuideFavoriteToggle } from "@mobile/design/guide/useGuideFavoriteToggle";
import { ToastContext } from "@mobile/hooks/useToast";
import { toastErrorMessages } from "@mobile/i18n/toastMessages";
import { useCopy } from "@mobile/i18n/useCopy";
import { copyToClipboard } from "@mobile/lib/clipboard";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { translateTrackingDetail } from "@mobile/screens/customerShopDetail/ShopTrackingPeriod";
import type { ShopDetail } from "@mobile/screens/customerShopDetail/shopDetailModel";
import { HOME_TOP_BRANDS_HREF } from "@mobile/screens/home/homeSectionFocus";
import { resolveShopV2CouponAction } from "@mobile/screens/v2/shop/shopV2CouponModel";
import { ChevronLeft, Clock3, Export, Heart, Percent, SealCheck, ShoppingBag, ShoppingCartSimple, Ticket, type IconComponent } from "@mobile/theme/icons";

import { BrandCashbackSheet } from "./BrandCashbackSheet";

// WalletGuide's GUIDE_NAV_CLEARANCE (the guide pages' room above the dock). The wallet
// guide is ported with its own piece, so the value is held here until it lands.
const GUIDE_NAV_CLEARANCE = 112;

const STEP_ICONS: Record<ShopDetail["trackingPeriod"][number]["icon"], IconComponent> = { bank: SealCheck, check: Clock3, shopping: ShoppingBag };

/** Back, share and save on Surface circles. */
function TopBar({ onShare, shop, showFavorite, topInset }: { onShare: () => void; shop: ShopDetail; showFavorite: boolean; topInset: number }) {
  const tc = useCopy();
  const router = useRouter();
  const { isFavorite } = useFavoriteBrands();
  const toggleFavorite = useGuideFavoriteToggle();
  const saved = isFavorite(shop.id);
  return (
    <View style={{ flexDirection: "row", justifyContent: "space-between", paddingBottom: 12, paddingHorizontal: 16, paddingTop: 8 + topInset }}>
      <GuideRoundButton accessibilityLabel={tc("Back")} icon={ChevronLeft} onPress={() => (router.canGoBack() ? router.back() : router.replace("/"))} />
      <View style={{ flexDirection: "row", gap: 8 }}>
        <GuideRoundButton accessibilityLabel={tc("Share")} icon={Export} onPress={onShare} />
        {showFavorite ? (
          <Pressable
            accessibilityLabel={saved ? tc("Remove from favorites") : tc("Add to favorites")}
            accessibilityRole="button"
            accessibilityState={{ selected: saved }}
            onPress={() => toggleFavorite(shop.id, "shop_detail")}
            style={({ pressed }) => ({ alignItems: "center", backgroundColor: pressed ? GUIDE.line : GUIDE.surface, borderRadius: GUIDE_ROUND, height: 44, justifyContent: "center", width: 44 })}
            testID="guide-brand-favorite"
          >
            {/* Saved = bright red, as on every brand card (owner, 2026-10-10). */}
            <Heart color={saved ? GUIDE.heart : GUIDE.green} size={20} weight={saved ? "fill" : "regular"} />
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

/** The 28 chips under the name: the top rate on Tint, the category on Surface. */
function Chip({ children, tone }: { children: ReactNode; tone: "rate" | "plain" }) {
  return (
    <View style={{ alignItems: "center", backgroundColor: tone === "rate" ? GUIDE.tint : GUIDE.surface, borderRadius: 8, flexDirection: "row", gap: 4, height: 28, paddingHorizontal: 12 }}>
      {children}
    </View>
  );
}

/** One of the three 64 tiles: cashback info, coupons (with a count), shop now. */
function Tile({ badge, icon: Icon, label, onPress, testID }: { badge?: number; icon: IconComponent; label: string; onPress: () => void; testID?: string }) {
  return (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => ({ alignItems: "center", backgroundColor: pressed ? GUIDE.line : GUIDE.surface, borderRadius: 16, flex: 1, gap: 4, height: 64, justifyContent: "center" })}
      testID={testID}
    >
      <Icon color={GUIDE.ink} size={24} />
      <GText size={14}>{label}</GText>
      {badge ? (
        <View
          style={{ alignItems: "center", backgroundColor: GUIDE.badge, borderRadius: GUIDE_ROUND, height: 18, justifyContent: "center", minWidth: 18, paddingHorizontal: 5, position: "absolute", right: 10, top: 6 }}
          testID={testID ? `${testID}-badge` : undefined}
        >
          <GText bold color={GUIDE.white} size={12}>
            {badge}
          </GText>
        </View>
      ) : null}
    </Pressable>
  );
}

function ShopNowTile({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [
        { alignItems: "center", borderRadius: 16, flex: 1, gap: 4, height: 64, justifyContent: "center", opacity: pressed ? 0.9 : 1, overflow: "hidden" },
        GUIDE_SHADOW.button,
      ]}
      testID="guide-brand-shop-now"
    >
      <GuideGradientFill stops={GUIDE_SHOP_BUTTON_STOPS} />
      {/* A View keeps the icon above the gradient (web paints positioned layers over plain ones). */}
      <View>
        <ShoppingCartSimple color={GUIDE.white} size={24} />
      </View>
      <GText bold color={GUIDE.white} size={14}>
        {label}
      </GText>
    </Pressable>
  );
}

/** Buy → track → confirm, 52 Tint circles in a white 4 ring on a dashed Line. */
function TrackingSteps({ steps }: { steps: ShopDetail["trackingPeriod"] }) {
  const tc = useCopy();
  return (
    <View style={{ flexDirection: "row" }}>
      <View style={{ borderColor: GUIDE.line, borderStyle: "dashed", borderTopWidth: 2, left: "17%", position: "absolute", right: "17%", top: 26 }} />
      {steps.map((step) => {
        const Icon = STEP_ICONS[step.icon];
        return (
          <View key={step.label} style={{ alignItems: "center", flex: 1 }}>
            <View
              style={{ alignItems: "center", backgroundColor: GUIDE.tint, borderColor: GUIDE.white, borderRadius: GUIDE_ROUND, borderWidth: 4, height: 52, justifyContent: "center", width: 52 }}
            >
              <Icon color={GUIDE.green} size={20} />
            </View>
            <GText bold size={14} style={{ marginTop: 4, textAlign: "center" }}>
              {tc(step.label)}
            </GText>
            <GText color={GUIDE.ink2} size={12} style={{ textAlign: "center" }}>
              {translateTrackingDetail(step.detail, tc)}
            </GText>
            {step.subtitle ? (
              <GText color={GUIDE.ink3} size={12} style={{ textAlign: "center" }}>
                {tc(step.subtitle)}
              </GText>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

/**
 * A drawn coupon card that does what the team's coupon ticket (ShopV2CouponTicket) does:
 * a visible code copies with the same toast and haptic, a link coupon goes to the screen's
 * hand-off, and a coupon that is neither is not a working button.
 */
function BrandCouponCard({ coupon, logo, onUseCoupon }: { coupon: ShopCoupon; logo: ImageSourcePropType | null; onUseCoupon: (coupon: ShopCoupon) => void }) {
  const tc = useCopy();
  // Read like useDailyCheckin does: the app always has a ToastProvider, a bare render may not.
  const toast = useContext(ToastContext);
  const action = resolveShopV2CouponAction(coupon);
  const code = action === "copy" ? coupon.code : null;
  const copyCode = (value: string) => {
    void copyToClipboard(value).then((ok) => {
      if (!ok) {
        toast?.show(tc(toastErrorMessages.copyFailed), { variant: "error" });
        return;
      }
      playHaptic("valueCopied");
      toast?.show(tc("Copied to clipboard"));
    });
  };
  const onPress = code ? () => copyCode(code) : action === "use" ? () => onUseCoupon(coupon) : undefined;
  return <GuideCouponCard coupon={coupon} logo={logo} onPress={onPress} />;
}

export type BrandGuideBodyProps = {
  readonly cover: ImageSourcePropType | null;
  readonly coupons: readonly ShopCoupon[];
  readonly dock: ReactNode;
  readonly isAuthed: boolean;
  readonly onShare: () => void;
  readonly onShopNow: () => void;
  readonly onUseCoupon: (coupon: ShopCoupon) => void;
  readonly refreshControl: ReactElement<RefreshControlProps>;
  readonly shop: ShopDetail;
  readonly topInset: number;
};

/** The brand page from the design guide (drawing "Brand"). The screen keeps the data, Shop Now, coupons and the redirect wall. */
export function BrandGuideBody({ cover, coupons, dock, isAuthed, onShare, onShopNow, onUseCoupon, refreshControl, shop, topInset }: BrandGuideBodyProps) {
  const tc = useCopy();
  const router = useRouter();
  const { width } = useWindowDimensions();
  const [ratesOpen, setRatesOpen] = useState(false);
  const scrollRef = useRef<ScrollView>(null);
  const sectionsY = useRef(0);
  const couponsY = useRef<number | null>(null);
  // The coupons tile scrolls to this brand's coupons; without any it opens the coupon list.
  const openCoupons = () =>
    couponsY.current == null ? router.push("/coupons") : scrollRef.current?.scrollTo({ animated: true, y: Math.max(0, sectionsY.current + couponsY.current - 16) });
  const categoryIcons = useCustomerAccountResource({ fixtureData: undefined, resourceId: "categoryList" });
  const iconKeys = resolveCategoryIconKeys(categoryIcons.source, categoryIcons.data);
  const topRate = resolveListRate(shop.cashback);
  const more = useGuideTopBrands(11).filter((brand) => brand.id !== shop.id && brand.brand !== shop.brand).slice(0, 10);
  const logo = shop.logoUri ? { uri: shop.logoUri } : null;
  const side = width - 32;
  return (
    <View style={{ backgroundColor: GUIDE.white, flex: 1, position: "relative", width: "100%" }} testID="guide-brand">
      <ScrollView contentContainerStyle={{ paddingBottom: GUIDE_NAV_CLEARANCE }} ref={scrollRef} refreshControl={refreshControl} showsVerticalScrollIndicator={false}>
        <TopBar onShare={onShare} shop={shop} showFavorite={isAuthed} topInset={topInset} />
        <View style={{ marginHorizontal: 16 }}>
          {cover ? (
            <Image accessibilityIgnoresInvertColors resizeMode="cover" source={cover} style={{ backgroundColor: GUIDE.surface, borderRadius: 20, height: side, width: side }} />
          ) : (
            <View style={{ backgroundColor: GUIDE.surface, borderRadius: 20, height: side, width: side }} />
          )}
        </View>
        <View style={{ gap: 8, paddingHorizontal: 16, paddingTop: 16 }}>
          <GText accessibilityRole="header" bold size={22} testID="guide-brand-name">
            {shop.brand}
          </GText>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {topRate ? (
              <Chip tone="rate">
                <GText bold color={GUIDE.green} size={14}>
                  {tc("Up to {rate} cashback", { rate: topRate })}
                </GText>
              </Chip>
            ) : null}
            <Pressable accessibilityRole="link" hitSlop={{ bottom: 8, top: 8 }} onPress={() => router.push(`/category/${encodeURIComponent(shop.category)}` as never)}>
              <Chip tone="plain">
                <CategoryGlyph category={shop.category} color={GUIDE.ink2} iconKey={iconKeys[shop.category]} size={16} />
                <GText color={GUIDE.ink2} numberOfLines={1} size={14}>
                  {shop.category}
                </GText>
              </Chip>
            </Pressable>
          </View>
        </View>
        <View style={{ flexDirection: "row", gap: 8, paddingHorizontal: 16, paddingTop: 16 }}>
          <Tile icon={Percent} label={tc("Cashback info")} onPress={() => setRatesOpen(true)} testID="guide-brand-rates" />
          <Tile badge={coupons.length} icon={Ticket} label={tc("Coupons")} onPress={openCoupons} testID="guide-brand-coupons" />
          <ShopNowTile label={tc("Shop now")} onPress={onShopNow} />
        </View>
        <View onLayout={(event) => (sectionsY.current = event.nativeEvent.layout.y)} style={{ gap: 32, paddingHorizontal: 16, paddingTop: 32 }}>
          {shop.trackingPeriod.length > 0 ? (
            <GuideSection title={tc("Cashback Tracking Period")}>
              <TrackingSteps steps={shop.trackingPeriod} />
            </GuideSection>
          ) : null}
          {coupons.length > 0 ? (
            <View onLayout={(event) => (couponsY.current = event.nativeEvent.layout.y)}>
            <GuideSection action={{ label: tc("See all"), onPress: () => router.push("/coupons") }} title={tc("{brand} coupons", { brand: shop.brand })}>
              <ScrollView contentContainerStyle={{ gap: 12, paddingRight: 16 }} horizontal showsHorizontalScrollIndicator={false} style={{ marginRight: -16 }}>
                {coupons.map((coupon) => (
                  <BrandCouponCard coupon={coupon} key={coupon.id} logo={logo} onUseCoupon={onUseCoupon} />
                ))}
              </ScrollView>
            </GuideSection>
            </View>
          ) : null}
          {more.length > 0 ? (
            <GuideSection action={{ label: tc("See all"), onPress: () => router.push(HOME_TOP_BRANDS_HREF as never) }} title={tc("Explore more brands")}>
              <GuideLogoRow brands={more} />
            </GuideSection>
          ) : null}
        </View>
      </ScrollView>
      {dock}
      <BrandCashbackSheet onClose={() => setRatesOpen(false)} shop={shop} visible={ratesOpen} />
    </View>
  );
}
