import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ShopCoupon } from "@mobile/api/shopCouponTypes";

const state = vi.hoisted(() => ({
  data: [] as unknown,
  status: "ready" as string,
  openLink: vi.fn(),
}));

vi.mock("@mobile/account/customerAccountResource", () => ({
  useCustomerAccountResource: () => ({ data: state.data, status: state.status, retry: vi.fn() }),
}));
vi.mock("@mobile/api/shopCouponMapper", () => ({
  mapPublicShopCoupons: (data: unknown) => data as ShopCoupon[],
}));
vi.mock("@mobile/navigation/useOpenCustomerV2Link", () => ({
  useOpenCustomerV2Link: () => state.openLink,
}));
// 2026-10-15 10:00 Bangkok.
vi.mock("@mobile/screens/v2/deals/useBangkokDayClock", () => ({
  useBangkokDayClock: () => Date.parse("2026-10-15T03:00:00Z"),
}));

import { resetSessionEntrances } from "@mobile/components/v2/useSessionEntrance";
import {
  HOME_PROMOTIONS_MAX,
  HomeV2PromotionsGrid,
  promoHeroValue,
  selectHomePromotions,
} from "@mobile/screens/home/HomeV2PromotionsGrid";

const coupon = (overrides: Partial<ShopCoupon>): ShopCoupon => ({
  brandId: "brand-1",
  brandLogoUri: null,
  brandName: "Siam Mall Online",
  code: "SIAM100",
  codeEnabled: true,
  description: null,
  linkAvailable: false,
  discount: 100,
  discountCurrency: "THB",
  discountType: "cash",
  endDate: "2026-10-20",
  endTime: null,
  eligibility: null,
  id: "c1",
  link: null,
  maxCap: null,
  maxCapCurrency: null,
  minimumSpend: "999",
  minimumSpendCurrency: "THB",
  name: "THB 100 off orders over THB 999",
  oneTimeUse: true,
  remainingQuantity: null,
  startDate: null,
  startTime: null,
  termsAndConditions: null,
  totalQuantity: null,
  usagePerUser: null,
  ...overrides,
});

const NOW = Date.parse("2026-10-15T03:00:00Z");

describe("home promotions model", () => {
  it("splits the coupon's own saving for the creative, never inventing one", () => {
    expect(promoHeroValue(coupon({}))).toEqual({ amount: "100", currency: "THB", percent: false });
    expect(promoHeroValue(coupon({ discount: 12, discountType: "percent" }))).toEqual({
      amount: "12%",
      currency: null,
      percent: true,
    });
    expect(promoHeroValue(coupon({ discountCurrency: null }))?.currency).toBeNull();
    expect(promoHeroValue(coupon({ discount: 0 }))).toBeNull();
    expect(promoHeroValue(coupon({ discount: null }))).toBeNull();
    expect(promoHeroValue(coupon({ discountType: null }))).toBeNull();
  });

  it("cuts a saving past 2 decimals, never rounding it (#3106)", () => {
    expect(promoHeroValue(coupon({ discount: 24.958, discountType: "percent" }))?.amount).toBe(
      "24.95%",
    );
    expect(promoHeroValue(coupon({ discount: 0.1 + 0.2 }))?.amount).toBe("0.30");
    expect(promoHeroValue(coupon({ discount: 97.87000000000012 }))?.amount).toBe("97.87");
  });

  it("keeps live coupons with a brand page, in server order, capped", () => {
    const list = [
      coupon({ id: "expired", endDate: "2026-10-01" }),
      coupon({ id: "no-brand", brandId: null }),
      ...Array.from({ length: 8 }, (_, index) => coupon({ id: `live-${index}` })),
      coupon({ id: "open-ended", endDate: null }),
    ];
    const picked = selectHomePromotions(list, NOW);
    expect(picked.map((item) => item.id)).toEqual(
      Array.from({ length: HOME_PROMOTIONS_MAX }, (_, index) => `live-${index}`),
    );
    expect(selectHomePromotions([coupon({ id: "open-ended", endDate: null })], NOW)).toHaveLength(1);
  });
});

describe("HomeV2PromotionsGrid", () => {
  beforeEach(() => {
    resetSessionEntrances();
    state.openLink.mockClear();
    state.status = "ready";
    state.data = [];
  });

  it("renders two-up promotion cards that open the brand page, and See all opens Promos", () => {
    state.data = [
      coupon({ id: "c1" }),
      coupon({
        id: "c2",
        brandId: "brand-2",
        brandName: "Glow Theory",
        code: null,
        codeEnabled: false,
        discount: 12,
        discountType: "percent",
        endDate: "2026-10-16",
        minimumSpend: null,
        name: "12% off beauty week",
      }),
    ];
    render(<HomeV2PromotionsGrid />);

    const first = screen.getByRole("link", {
      name: "Siam Mall Online, THB 100 off orders over THB 999, THB 100 OFF",
    });
    expect(first.getAttribute("href")).toBe("/shop/brand-1");
    // The second ends tomorrow: the real urgency label rides along.
    expect(
      screen.getByRole("link", { name: "Glow Theory, 12% off beauty week, 12% OFF, Ends tomorrow" }),
    ).toBeTruthy();
    expect(screen.getAllByText("Collect code")).toHaveLength(1);
    expect(screen.getByText("No min. spend")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "See all" }));
    expect(state.openLink).toHaveBeenCalledWith("/coupons");
  });

  it("renders nothing without live coupons and a labelled skeleton while loading", () => {
    state.data = [coupon({ endDate: "2026-10-01" })];
    const view = render(<HomeV2PromotionsGrid />);
    expect(screen.queryByTestId("home-v2-promotions")).toBeNull();

    state.data = [];
    state.status = "loading";
    view.rerender(<HomeV2PromotionsGrid />);
    expect(screen.getByRole("progressbar", { name: "Loading…" })).toBeTruthy();
  });
});
