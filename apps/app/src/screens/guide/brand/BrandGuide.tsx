import { useRouter } from "expo-router";
import { useContext, useRef, useState, type ReactElement, type ReactNode } from "react";
import { Image, ScrollView, View, useWindowDimensions, type ImageSourcePropType, type RefreshControlProps } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import { resolveCategoryIconKeys } from "@mobile/account/directoryCatalogResource";
import { useFavoriteBrands } from "@mobile/account/FavoriteBrandsProvider";
import type { ShopCoupon } from "@mobile/api/shopCouponTypes";
import { CategoryGlyph } from "@mobile/components/CategoryGlyph";
import { resolveListRate } from "@mobile/components/v2/shops/shopListV2Model";
import { GuideRoundButton, GuideSection, GuideTextLink } from "@mobile/design/guide/GuideControls";
import { GuideCouponCard } from "@mobile/design/guide/GuideCouponCard";
import { GuideGradientFill } from "@mobile/design/guide/GuideGradient";
import { GuideLogoRow, useGuideTopBrands } from "@mobile/design/guide/GuideShops";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE_ROUND, GUIDE_SHADOW, GUIDE_SHOP_BUTTON_STOPS } from "@mobile/design/guide/guideTokens";
import { getToastBottomClearance } from "@mobile/design/webDesignParity";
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
import { useGuide } from "@mobile/design/guide/useGuide";
import { goBackOr } from "@mobile/navigation/goBackOr";
import { HOW_IT_WORKS_COPY } from "@mobile/howItWorks/howItWorksModel";
import { useHowItWorksEntry } from "@mobile/howItWorks/useHowItWorksEntry";

import { BrandCashbackSheet } from "./BrandCashbackSheet";
import { BRAND_DECIDES_COPY, brandTrackingStepLabel } from "./brandGuideModel";
import { GUIDE_NAV_CLEARANCE } from "../wallet/WalletGuide";

const STEP_ICONS: Record<ShopDetail["trackingPeriod"][number]["icon"], IconComponent> = { bank: SealCheck, check: Clock3, shopping: ShoppingBag };

/** Back, share and save on Surface circles. */
function TopBar({ onShare, shop, showFavorite, topInset }: { onShare: () => void; shop: ShopDetail; showFavorite: boolean; topInset: number }) {
  const g = useGuide();
  const tc = useCopy();
  const router = useRouter();
  const { isFavorite } = useFavoriteBrands();
  const toggleFavorite = useGuideFavoriteToggle();
  const saved = isFavorite(shop.id);
  return (
    <View style={{ flexDirection: "row", justifyContent: "space-between", paddingBottom: 12, paddingHorizontal: 16, paddingTop: 8 + topInset }}>
      <GuideRoundButton accessibilityLabel={tc("Back")} icon={ChevronLeft} onPress={() => goBackOr(router, "/")} />
      <View style={{ flexDirection: "row", gap: 8 }}>
        <GuideRoundButton accessibilityLabel={tc("Share")} icon={Export} onPress={onShare} />
        {showFavorite ? (
          <MotionPressable
            hoverLift={false}
            accessibilityLabel={saved ? tc("Remove from favorites") : tc("Add to favorites")}
            accessibilityRole="button"
            accessibilityState={{ selected: saved }}
            onPress={() => toggleFavorite(shop.id, "shop_detail")}
            pressedTint={g.line}
            style={{ alignItems: "center", backgroundColor: g.surface, borderRadius: GUIDE_ROUND, height: 44, justifyContent: "center", width: 44 }}
            testID="guide-brand-favorite"
          >
            {/* Saved = bright red, as on every brand card (owner, 2026-10-10). */}
            <Heart color={saved ? g.heart : g.green} size={20} weight={saved ? "fill" : "regular"} />
          </MotionPressable>
        ) : null}
      </View>
    </View>
  );
}

/** The 28 chips under the name: the top rate on Tint, the category on Surface. */
function Chip({ children, tone }: { children: ReactNode; tone: "rate" | "plain" }) {
  const g = useGuide();
  return (
    <View style={{ alignItems: "center", backgroundColor: tone === "rate" ? g.tint : g.surface, borderRadius: 8, flexDirection: "row", gap: 4, height: 28, paddingHorizontal: 12 }}>
      {children}
    </View>
  );
}

/**
 * One of the two outline buttons under the name (option A, owner 2026-10-18):
 * the rates and terms sheet, and this brand's coupons. At least 48 high, a 20
 * green icon and the words, on two lines when a language needs them (Thai).
 */
function ActionButton({ icon: Icon, label, onPress, testID }: { icon: IconComponent; label: string; onPress: () => void; testID: string }) {
  const g = useGuide();
  return (
    <MotionPressable
      hoverLift={false}
      accessibilityLabel={label}
      accessibilityRole="button"
      onPress={onPress}
      pressedTint={g.surface}
      style={{
        alignItems: "center",
        backgroundColor: g.card,
        borderColor: g.line,
        borderRadius: 14,
        borderWidth: 1,
        flex: 1,
        flexDirection: "row",
        gap: 8,
        minHeight: 48,
        paddingHorizontal: 12,
        paddingVertical: 6,
      }}
      testID={testID}
    >
      <Icon color={g.green} size={20} />
      <GText numberOfLines={2} size={14} style={{ flex: 1 }}>
        {label}
      </GText>
    </MotionPressable>
  );
}

/** The sticky bar's height; the page leaves this much room above the nav for it. */
export const BRAND_SHOP_BAR_HEIGHT = 72;

/**
 * Option A (owner, 2026-10-18): Shop now never scrolls away. A card floats
 * above the tab bar with the top rate and when it starts, and the gradient
 * Shop now pill runs the page's own Shop Now.
 */
function ShopNowBar({ bottom, onShopNow, rate }: { bottom: number; onShopNow: () => void; rate: string | null }) {
  const g = useGuide();
  const tc = useCopy();
  return (
    <View
      style={[
        {
          alignItems: "center",
          backgroundColor: g.card,
          borderColor: g.line,
          borderRadius: 20,
          borderWidth: 1,
          bottom,
          flexDirection: "row",
          gap: 12,
          height: BRAND_SHOP_BAR_HEIGHT,
          left: 16,
          paddingLeft: 16,
          paddingRight: 12,
          position: "absolute",
          right: 16,
        },
        GUIDE_SHADOW.button,
      ]}
      testID="guide-brand-shop-bar"
    >
      <View style={{ flex: 1, gap: 2, minWidth: 0 }}>
        <GText bold color={g.greenText} numberOfLines={1} size={16}>
          {rate ? tc("Up to {rate} cashback", { rate }) : tc("Earn cashback on this shop")}
        </GText>
        <GText color={g.ink2} numberOfLines={1} size={12}>
          {tc("Every order starts from this page")}
        </GText>
      </View>
      <MotionPressable
        hoverLift={false}
        accessibilityLabel={tc("Shop now")}
        accessibilityRole="button"
        onPress={() => {
          playHaptic("primaryPress");
          onShopNow();
        }}
        style={{ alignItems: "center", borderRadius: GUIDE_ROUND, flexDirection: "row", gap: 8, height: 48, overflow: "hidden", paddingHorizontal: 20 }}
        testID="guide-brand-shop-now"
      >
        <GuideGradientFill stops={GUIDE_SHOP_BUTTON_STOPS} />
        {/* A View keeps the icon and words above the gradient (web paints positioned layers over plain ones). */}
        <View style={{ alignItems: "center", flexDirection: "row", gap: 8 }}>
          <ShoppingCartSimple color={g.white} size={20} />
          <GText bold color={g.white} size={16}>
            {tc("Shop now")}
          </GText>
        </View>
      </MotionPressable>
    </View>
  );
}

/** Buy → track → confirm, 52 Tint circles in a white 4 ring on a dashed Line. */
function TrackingSteps({ brand, steps }: { brand: string; steps: ShopDetail["trackingPeriod"] }) {
  const g = useGuide();
  const tc = useCopy();
  return (
    <View style={{ flexDirection: "row" }}>
      <View style={{ borderColor: g.line, borderStyle: "dashed", borderTopWidth: 2, left: "17%", position: "absolute", right: "17%", top: 26 }} />
      {steps.map((step) => {
        const Icon = STEP_ICONS[step.icon];
        return (
          <View key={step.label} style={{ alignItems: "center", flex: 1 }}>
            <View
              style={{ alignItems: "center", backgroundColor: g.tint, borderColor: g.card, borderRadius: GUIDE_ROUND, borderWidth: 4, height: 52, justifyContent: "center", width: 52 }}
            >
              <Icon color={g.green} size={20} />
            </View>
            <GText bold size={14} style={{ marginTop: 4, textAlign: "center" }}>
              {tc(brandTrackingStepLabel(step.label), { brand })}
            </GText>
            <GText color={g.ink2} size={12} style={{ textAlign: "center" }}>
              {translateTrackingDetail(step.detail, tc)}
            </GText>
            {step.subtitle ? (
              <GText color={g.ink3} size={12} style={{ textAlign: "center" }}>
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
  /** The phone's bottom safe area, so the Shop now bar clears the tab bar on every device. */
  readonly bottomInset: number;
  readonly cover: ImageSourcePropType | null;
  readonly coupons: readonly ShopCoupon[];
  readonly dock: ReactNode;
  readonly isAuthed: boolean;
  readonly onShare: () => void;
  readonly onShopNow: () => void;
  readonly onUseCoupon: (coupon: ShopCoupon) => void;
  readonly refreshControl: ReactElement<RefreshControlProps>;
  readonly shop: ShopDetail;
  /** #2835: the programme's shops inside Shopee or Lazada; draws nothing without shops. */
  readonly shopLinksSlot?: ReactNode;
  readonly topInset: number;
};

/** The brand page from the design guide (drawing "Brand"). The screen keeps the data, Shop Now, coupons and the redirect wall. */
export function BrandGuideBody({ bottomInset, cover, coupons, dock, isAuthed, onShare, onShopNow, onUseCoupon, refreshControl, shop, shopLinksSlot, topInset }: BrandGuideBodyProps) {
  const g = useGuide();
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
  // "How cashback works" under this shop's own tracking steps (design C1), while `how-it-works-v1` is on.
  const openHowItWorks = useHowItWorksEntry();
  const more = useGuideTopBrands(11).filter((brand) => brand.id !== shop.id && brand.brand !== shop.brand).slice(0, 10);
  const logo = shop.logoUri ? { uri: shop.logoUri } : null;
  const side = width - 32;
  // Over the tab bar when there is one (the toast's clearance), else over the safe area.
  const barBottom = dock ? getToastBottomClearance(bottomInset) : Math.max(16, bottomInset) + 8;
  return (
    <View style={{ backgroundColor: g.page, flex: 1, position: "relative", width: "100%" }} testID="guide-brand">
      <ScrollView contentContainerStyle={{ paddingBottom: Math.max(GUIDE_NAV_CLEARANCE, barBottom) + BRAND_SHOP_BAR_HEIGHT + 16 }} ref={scrollRef} refreshControl={refreshControl} showsVerticalScrollIndicator={false}>
        <TopBar onShare={onShare} shop={shop} showFavorite={isAuthed} topInset={topInset} />
        <View style={{ marginHorizontal: 16 }}>
          {cover ? (
            <Image accessibilityIgnoresInvertColors resizeMode="cover" source={cover} style={{ backgroundColor: g.surface, borderRadius: 20, height: side, width: side }} />
          ) : (
            <View style={{ backgroundColor: g.surface, borderRadius: 20, height: side, width: side }} />
          )}
        </View>
        <View style={{ gap: 8, paddingHorizontal: 16, paddingTop: 16 }}>
          <GText accessibilityRole="header" bold size={22} testID="guide-brand-name">
            {shop.brand}
          </GText>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {topRate ? (
              <Chip tone="rate">
                <GText bold color={g.green} size={14}>
                  {tc("Up to {rate} cashback", { rate: topRate })}
                </GText>
              </Chip>
            ) : null}
            <MotionPressable hoverLift={false} accessibilityRole="link" hitSlop={{ bottom: 8, top: 8 }} onPress={() => router.push(`/category/${encodeURIComponent(shop.category)}` as never)}>
              <Chip tone="plain">
                <CategoryGlyph category={shop.category} color={g.ink2} iconKey={iconKeys[shop.category]} size={16} />
                <GText color={g.ink2} numberOfLines={1} size={14}>
                  {shop.category}
                </GText>
              </Chip>
            </MotionPressable>
          </View>
        </View>
        <View style={{ flexDirection: "row", gap: 8, paddingHorizontal: 16, paddingTop: 16 }}>
          <ActionButton icon={Percent} label={tc("Rates and terms")} onPress={() => setRatesOpen(true)} testID="guide-brand-rates" />
          <ActionButton
            icon={Ticket}
            label={coupons.length === 0 ? tc("Coupons") : coupons.length === 1 ? tc("1 coupon") : tc("{count} coupons", { count: coupons.length })}
            onPress={openCoupons}
            testID="guide-brand-coupons"
          />
        </View>
        <View onLayout={(event) => (sectionsY.current = event.nativeEvent.layout.y)} style={{ gap: 32, paddingHorizontal: 16, paddingTop: 32 }}>
          {shopLinksSlot}
          {shop.trackingPeriod.length > 0 ? (
            <GuideSection title={tc("Cashback Tracking Period")}>
              <TrackingSteps brand={shop.brand} steps={shop.trackingPeriod} />
              <View style={{ gap: 4 }}>
                <GText color={g.ink2} size={14}>
                  {tc(BRAND_DECIDES_COPY.decides, { brand: shop.brand })}
                </GText>
                <GText color={g.ink2} size={12}>
                  {tc(BRAND_DECIDES_COPY.reserve, { brand: shop.brand })}
                </GText>
              </View>
              {openHowItWorks ? (
                <View style={{ alignItems: "flex-start" }}>
                  <GuideTextLink label={tc(HOW_IT_WORKS_COPY.shopLink)} onPress={openHowItWorks} />
                </View>
              ) : null}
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
      <ShopNowBar bottom={barBottom} onShopNow={onShopNow} rate={topRate} />
      {dock}
      <BrandCashbackSheet onClose={() => setRatesOpen(false)} shop={shop} visible={ratesOpen} />
    </View>
  );
}
