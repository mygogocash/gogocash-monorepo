import { describe, expect, it } from "vitest";

import { formatXtraCashback } from "@mobile/account/exploreShopsResource";
import type { ShopCoupon } from "@mobile/api/shopCouponTypes";
import { mapXtraShopToGoLinkOffer } from "@mobile/features/golinkResolve";
import { formatReferralEarned } from "@mobile/referral/referralInviteRow";
import { homeGuideTopRates } from "@mobile/screens/guide/home/homeGuideModel";
import { groupNumber } from "@mobile/screens/guide/quest/questGuideModel";
import { formatFlashSalePromoValue } from "@mobile/screens/home/flashSale/flashSaleModel";
import { discountHeadline } from "@mobile/screens/v2/deals/couponPresentation";
import { formatShopV2MaxCap } from "@mobile/screens/v2/shop/shopDetailV2Model";
import { shopV2CouponValue } from "@mobile/screens/v2/shop/shopV2CouponModel";

/**
 * #3106 (owner decision, 2 October 2026): every money amount and rate shown to
 * a member is cut to 2 decimals, never rounded. 24.958 shows 24.95, 0.1 + 0.2
 * shows 0.30, 97.87000000000012 shows 97.87. These labels only display; none
 * of them is written back or paid.
 */

const tc = (english: string, values?: Readonly<Record<string, string | number>>) =>
  values
    ? english.replace(/\{(\w+)\}/g, (token, key: string) =>
        values[key] === undefined ? token : String(values[key]),
      )
    : english;

function coupon(overrides: Partial<ShopCoupon>): ShopCoupon {
  return {
    brandId: null,
    brandLogoUri: null,
    brandName: null,
    code: null,
    codeEnabled: false,
    description: null,
    discount: null,
    discountCurrency: null,
    discountType: null,
    endDate: null,
    endTime: null,
    eligibility: null,
    id: "c1",
    link: null,
    linkAvailable: false,
    maxCap: null,
    maxCapCurrency: null,
    minimumSpend: null,
    minimumSpendCurrency: null,
    name: "Coupon",
    oneTimeUse: null,
    remainingQuantity: null,
    startDate: null,
    startTime: null,
    termsAndConditions: null,
    totalQuantity: null,
    usagePerUser: null,
    ...overrides,
  };
}

describe("money labels are cut, never rounded (#3106)", () => {
  it("referral row earnings", () => {
    expect(formatReferralEarned(24.958, "THB")).toBe("24.95 THB");
    expect(formatReferralEarned(0.1 + 0.2, "THB")).toBe("0.30 THB");
    expect(formatReferralEarned(97.87000000000012, "THB")).toBe("97.87 THB");
    expect(formatReferralEarned(1234.999, "THB")).toBe("1,234.99 THB");
  });

  it("shop detail Max cap", () => {
    expect(formatShopV2MaxCap(24.958, "THB")).toBe("24.95 THB");
    expect(formatShopV2MaxCap(0.999, "THB")).toBe("0.99 THB");
    expect(formatShopV2MaxCap(150_000, "VND")).toBe("150,000 VND");
  });

  it("Xtra shop rate", () => {
    // 0.012489 is 1.2489%, shown 1.24% (a rounding said 1.25%).
    expect(formatXtraCashback(0.012489)).toBe("1.24%");
    expect(formatXtraCashback(0.015)).toBe("1.5%");
  });

  it("GoLink Xtra offer rate, the same cut as the API decision", () => {
    expect(
      mapXtraShopToGoLinkOffer({ shopId: 12_700_335, shopName: "OPA", cashbackRate: 0.012489 })
        ?.commission_store,
    ).toBe(1.24);
    expect(
      mapXtraShopToGoLinkOffer({ shopId: 12_700_335, shopName: "OPA", cashbackRate: 0.7147 })
        ?.commission_store,
    ).toBe(71.47);
  });

  it("flash sale percent tag", () => {
    expect(formatFlashSalePromoValue({ type: "percent", percent: 24.958 })).toBe("24.95%");
    expect(formatFlashSalePromoValue({ type: "percent", percent: 0.1 + 0.2 })).toBe("0.3%");
    // A share that cuts to 0 gets no tag, never "0% off".
    expect(formatFlashSalePromoValue({ type: "percent", percent: 0.009 })).toBeNull();
  });

  it("home guide top-rate badges", () => {
    expect(homeGuideTopRates(null, ["24.958", "3"]).all).toBe("24.95%");
    expect(homeGuideTopRates(null, ["97.87000000000012"]).all).toBe("97.87%");
  });

  it("quest guide figures in whole baht", () => {
    expect(groupNumber(2999.99)).toBe("2,999");
    expect(groupNumber(1250)).toBe("1,250");
  });

  it("deal and shop coupon values and caps", () => {
    const percent = coupon({ discount: 24.958, discountType: "percent", maxCap: 99.999, maxCapCurrency: "THB" });
    const cash = coupon({ discount: 0.1 + 0.2, discountType: "cash", discountCurrency: "THB" });

    expect(discountHeadline(percent, tc)).toBe("24.95% off · max THB 99.99");
    expect(discountHeadline(cash, tc)).toBe("THB 0.30 off");
    expect(shopV2CouponValue(percent, tc)).toEqual({ value: "24.95% off", cap: "Max THB 99.99" });
    expect(shopV2CouponValue(cash, tc)?.value).toBe("THB 0.30 off");
  });
});
