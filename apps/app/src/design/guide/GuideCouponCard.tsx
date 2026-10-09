import { Image, Pressable, View, type ImageSourcePropType } from "react-native";

import type { ShopCoupon } from "@mobile/api/shopCouponTypes";
import { useLocale } from "@mobile/i18n/LocaleProvider";
import { useCopy } from "@mobile/i18n/useCopy";
import { brandCouponEnds, brandCouponHeadline } from "@mobile/screens/guide/brand/brandGuideModel";
import { walletLocale, walletShortDate } from "@mobile/screens/guide/wallet/walletGuideModel";

import { GText } from "./GuideText";
import { GUIDE } from "./guideTokens";

/**
 * Coupon card (guide 5): 148 × 168, 16 corners, the deal in 20 Bold, its name, the brand logo and "ถึง 12 ต.ค.".
 * Without `onPress` it looks the same but is a disabled button: a coupon nobody can use yet.
 */
export function GuideCouponCard({
  coupon,
  logo,
  onPress,
  tint = GUIDE.amberBg,
}: {
  coupon: ShopCoupon;
  logo: ImageSourcePropType | null;
  onPress?: () => void;
  tint?: string;
}) {
  const tc = useCopy();
  const { locale } = useLocale();
  const headline = brandCouponHeadline(coupon);
  const end = brandCouponEnds(coupon);
  const title =
    headline.kind === "percent"
      ? tc("{value}% off", { value: headline.value })
      : headline.kind === "amount"
        ? tc("{amount} off", { amount: headline.value })
        : headline.value;
  return (
    <Pressable
      accessibilityRole="button"
      disabled={!onPress}
      onPress={onPress}
      style={{ backgroundColor: tint, borderRadius: 16, flexShrink: 0, height: 168, justifyContent: "space-between", padding: 12, width: 148 }}
    >
      <View style={{ gap: 4 }}>
        <GText bold numberOfLines={2} size={20}>
          {title}
        </GText>
        {headline.kind !== "name" ? (
          <GText color={GUIDE.ink2} numberOfLines={2} size={14}>
            {coupon.name}
          </GText>
        ) : null}
      </View>
      <View style={{ alignItems: "center", flexDirection: "row", justifyContent: "space-between" }}>
        {logo ? <Image accessibilityIgnoresInvertColors source={logo} style={{ backgroundColor: GUIDE.white, borderRadius: 8, height: 32, width: 32 }} /> : <View />}
        {end ? (
          <GText color={GUIDE.ink2} size={12}>
            {tc("Until {date}", { date: walletShortDate(end.getTime(), walletLocale(locale)) })}
          </GText>
        ) : null}
      </View>
    </Pressable>
  );
}
