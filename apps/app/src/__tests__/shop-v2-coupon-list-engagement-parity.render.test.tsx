import { createElement } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * useShopCouponEngagement duplicates the legacy brand-page card's engagement
 * sinks (ShopCouponDeals → ShopCouponCard) so the v2 ticket stays free of
 * track* calls. The legacy card is not refactored onto the hook, so this
 * suite is the contract that keeps the two copies from drifting: the SAME
 * events, in the same order, with the same payload keys and values, for the
 * same coupon actions (view on mount, a successful code copy, a link-only use).
 */
const sinks = vi.hoisted(() => ({
  calls: [] as Array<{ sink: string; payload: Record<string, unknown> }>,
  copy: vi.fn(async (_text: string) => true),
}));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("@mobile/api/couponAnalytics", () => ({
  createCouponEventId: (type: string) => `${type}-event`,
  recordCouponEngagement: async (input: Record<string, unknown>) => {
    sinks.calls.push({ sink: "recordCouponEngagement", payload: input });
    return true;
  },
}));
vi.mock("@mobile/analytics/events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/analytics/events")>()),
  trackCouponCopied: (_client: unknown, payload: Record<string, unknown>) => {
    sinks.calls.push({ sink: "coupon_copied", payload });
  },
  trackCouponViewed: (_client: unknown, payload: Record<string, unknown>) => {
    sinks.calls.push({ sink: "coupon_viewed", payload });
  },
}));
vi.mock("@mobile/lib/clipboard", () => ({ copyToClipboard: sinks.copy }));
vi.mock("@mobile/lib/hapticMoment", () => ({ playHaptic: vi.fn() }));
vi.mock("@mobile/lib/haptics", () => ({
  haptics: { success: vi.fn(async () => {}), light: vi.fn(async () => {}) },
}));

import type { ShopCoupon } from "@mobile/api/shopCouponTypes";
import { ToastProvider } from "@mobile/components/Toast";
import { ShopCouponDeals } from "@mobile/components/shop/ShopCouponDeals";
import { resetSessionEntrances } from "@mobile/components/v2/useSessionEntrance";
import { ShopV2CouponList } from "@mobile/screens/v2/shop/ShopV2CouponList";

const codeCoupon: ShopCoupon = {
  brandId: null,
  brandLogoUri: null,
  brandName: null,
  code: "GOTRAVEL2026",
  codeEnabled: true,
  description: null,
  // Production's coupon still carries its destination: the legacy card shows Use
  // only with one, the v2 ticket reads linkAvailable.
  destinationUrl: null,
  linkAvailable: true,
  discount: 8,
  discountCurrency: null,
  discountType: "percent",
  endDate: "2099-09-30",
  endTime: "23:59",
  eligibility: null,
  id: "coupon-code",
  link: null,
  maxCap: null,
  maxCapCurrency: null,
  minimumSpend: null,
  minimumSpendCurrency: null,
  name: "GoTravel2026",
  oneTimeUse: true,
  remainingQuantity: null,
  startDate: "2026-08-01",
  startTime: "00:01",
  termsAndConditions: null,
  totalQuantity: null,
  usagePerUser: 1,
};

const linkCoupon: ShopCoupon = {
  ...codeCoupon,
  code: null,
  codeEnabled: false,
  destinationUrl: "https://tracking.example.test/no-code-deal",
  linkAvailable: true,
  discount: 100,
  discountCurrency: "THB",
  discountType: "cash",
  id: "coupon-link",
  name: "No-code deal",
};

// A coupon that names its own brand: both lists must credit that brand.
const ownBrandCoupon: ShopCoupon = {
  ...codeCoupon,
  brandId: "brand-own",
  brandName: "Own Brand",
  code: "OWN10",
  id: "coupon-own",
  name: "Own brand deal",
};

const COUPONS = [codeCoupon, linkCoupon, ownBrandCoupon];

type Variant = "legacy" | "v2";

function renderVariant(variant: Variant, onUseCoupon: (coupon: ShopCoupon) => void) {
  const shared = {
    brandId: "shop-1",
    brandName: "Traveloka",
    coupons: COUPONS,
    emptySubtitle: "Please favorite us to stay updated on great deals",
    emptyTitle: "No deals available right now",
    onRetry: vi.fn(),
    onUseCoupon,
    status: "ready" as const,
    title: "Deals",
  };
  return render(
    createElement(
      ToastProvider,
      {},
      variant === "legacy"
        ? createElement(ShopCouponDeals, shared)
        : createElement(ShopV2CouponList, shared),
    ),
  );
}

/** Mount, copy one code, use the link-only coupon; return every sink call. */
async function exercise(variant: Variant) {
  sinks.calls.length = 0;
  const onUseCoupon = vi.fn();
  const view = renderVariant(variant, onUseCoupon);
  const mounted = [...sinks.calls];

  sinks.calls.length = 0;
  fireEvent.click(screen.getByRole("button", { name: "Copy code GOTRAVEL2026" }));
  await waitFor(() => expect(sinks.calls.some((call) => call.sink === "coupon_copied")).toBe(true));
  const copied = [...sinks.calls];

  sinks.calls.length = 0;
  fireEvent.click(screen.getByRole("button", { name: "Get code now! No-code deal" }));
  const used = [...sinks.calls];
  expect(onUseCoupon).toHaveBeenCalledTimes(1);
  expect(onUseCoupon).toHaveBeenCalledWith(linkCoupon);

  view.unmount();
  return { copied, mounted, used };
}

const shape = (calls: ReadonlyArray<{ sink: string; payload: Record<string, unknown> }>) =>
  calls.map(({ sink, payload }) => ({ sink, keys: Object.keys(payload).sort() }));

beforeEach(() => {
  resetSessionEntrances();
  sinks.copy.mockReset();
  sinks.copy.mockResolvedValue(true);
});

describe("coupon engagement parity: legacy ShopCouponCard vs useShopCouponEngagement (v2 ticket)", () => {
  it("emits the same events with the same payload keys and values for view, copy and use", async () => {
    const legacy = await exercise("legacy");
    const v2 = await exercise("v2");

    // Sanity: the actions really produced events on both sides.
    expect(legacy.mounted.filter((call) => call.sink === "coupon_viewed")).toHaveLength(COUPONS.length);
    expect(legacy.copied.map((call) => call.sink)).toEqual(["recordCouponEngagement", "coupon_copied"]);
    expect(legacy.used.map((call) => call.sink)).toEqual(["coupon_copied"]);

    for (const phase of ["mounted", "copied", "used"] as const) {
      expect(shape(v2[phase]), phase).toEqual(shape(legacy[phase]));
      // Order-insensitive only across coupons' mount effects; values match 1:1.
      const byKey = (calls: typeof legacy.mounted) =>
        calls
          .map((call) => JSON.stringify({ sink: call.sink, payload: call.payload }))
          .sort();
      expect(byKey(v2[phase]), phase).toEqual(byKey(legacy[phase]));
    }
  });

  it("a coupon's own brand is credited identically on both sides", async () => {
    const legacy = await exercise("legacy");
    const v2 = await exercise("v2");
    const ownBrandView = (calls: typeof legacy.mounted) =>
      calls.find((call) => call.sink === "coupon_viewed" && call.payload.couponId === "coupon-own")
        ?.payload;
    expect(ownBrandView(legacy.mounted)).toEqual(expect.objectContaining({ brandId: "brand-own" }));
    expect(ownBrandView(v2.mounted)).toEqual(ownBrandView(legacy.mounted));
  });

  it("neither side ever puts a URL in an analytics event, or a code in any payload", async () => {
    for (const variant of ["legacy", "v2"] as const) {
      const run = await exercise(variant);
      const all = [...run.mounted, ...run.copied, ...run.used];
      // The first-party coupon route is called with the API base (apiUrl);
      // the product analytics events carry ids and the discount type only.
      const analytics = JSON.stringify(all.filter((call) => call.sink !== "recordCouponEngagement"));
      expect(analytics, variant).not.toMatch(/https?:\/\//);
      const serialized = JSON.stringify(all);
      expect(serialized, variant).not.toContain("tracking.example");
      expect(serialized, variant).not.toContain("GOTRAVEL2026");
      expect(serialized, variant).not.toContain("OWN10");
    }
  });
});
