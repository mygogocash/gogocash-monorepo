import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

// designMix.ts reads EXPO_PUBLIC_DESIGN_MIX on use; each test picks its pieces.
const originalDesignMix = vi.hoisted(() => process.env.EXPO_PUBLIC_DESIGN_MIX);

// Same seams as shop-detail-no-demo-fallback.render.test.tsx: a merchant
// answer each test controls, everything else from fixtures.
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => ({ isAuthed: true, ready: true }),
}));
vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => ({
    access_token: "backend-jwt",
    _id: "member-1",
  }),
}));
vi.mock("@mobile/auth/sharedSessionStore", () => ({
  getSharedSessionStore: async () => ({ getSession: async () => null }),
}));
vi.mock("@mobile/navigation/appChrome", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/navigation/appChrome")>()),
  useMarketCompareEnabled: () => false,
}));

const merchant = vi.hoisted(() => ({ data: null as unknown }));

vi.mock("@mobile/account/customerAccountResource", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@mobile/account/customerAccountResource")
  >()),
  useCustomerAccountResource: (options: {
    fixtureData: unknown;
    resourceId: string;
  }) => {
    if (options.resourceId === "merchant") {
      return {
        data: merchant.data,
        endpoint: "/offer/test",
        error: null,
        retry: vi.fn(),
        source: "backend" as const,
        status: "ready" as const,
      };
    }
    if (options.resourceId === "merchantCoupons") {
      return {
        data: [],
        endpoint: "/offer/get-coupon-id/test",
        error: null,
        retry: vi.fn(),
        source: "backend" as const,
        status: "empty" as const,
      };
    }
    return {
      data: options.fixtureData,
      endpoint: "/fixture",
      error: null,
      retry: vi.fn(),
      source: "backend" as const,
      status: "ready" as const,
    };
  },
}));

import { ToastProvider } from "@mobile/components/Toast";
import { CustomerShopDetailScreen } from "@mobile/screens/CustomerShopDetailScreen";

/*
 * #3129 — founder decision (2026-10-21): the shop page never shows the
 * partner's raw rate (`commissions[0].Commission`) as the member rate, on the
 * live (legacy) body, the v2 body or the drawn brand page. With a member rate
 * it shows that rate as before; without one the live body says "Earn
 * cashback" with no figure, like the GoGoLink result after #3843.
 */

const OFFER_ID = "68345f00aa11bb22cc33dd44";
const BRAND = "Partner Shop";
/** A distinctive partner rate, so any leak of it is easy to spot. */
const PARTNER_RATE = "13.37";

function offer(fields: Record<string, unknown>) {
  return {
    _id: OFFER_ID,
    categories: "Marketplace",
    commissions: [{ Commission: `${PARTNER_RATE}%` }],
    offer_name: BRAND,
    ...fields,
  };
}

const MEMBER_RATE_CASES: ReadonlyArray<
  [string, Record<string, unknown>, string]
> = [
  [
    "commission_store set",
    offer({
      commission_store: 9.36,
      product_type: [
        { name: "Fashion", pay_in: "cashback", commission_info: "6.66" },
      ],
    }),
    "9.36%",
  ],
  [
    "product-type rows only",
    offer({
      commission_store: 0,
      product_type: [
        { name: "Electronics", pay_in: "cashback", commission_info: "4.44" },
        { name: "Fashion", pay_in: "cashback", commission_info: "6.66" },
      ],
    }),
    "6.66%",
  ],
  [
    "a fixed amount",
    offer({
      commission_store: 0,
      product_type: [
        { name: "1-month plan", pay_in: "cash", amount: 6.37, currency: "USD" },
        {
          name: "12-month plan",
          pay_in: "cash",
          amount: 17.64,
          currency: "USD",
        },
      ],
    }),
    "USD 17.64",
  ],
];

/** The partner rate is in the payload but no member rate is. */
const NO_MEMBER_RATE = offer({});

function setViewportWidth(width: number) {
  Object.defineProperty(document.documentElement, "clientWidth", {
    configurable: true,
    value: width,
  });
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: width,
    writable: true,
  });
  act(() => window.dispatchEvent(new Event("resize")));
}

function renderShop(data: unknown, designMix: string) {
  merchant.data = data;
  process.env.EXPO_PUBLIC_DESIGN_MIX = designMix;
  setViewportWidth(390);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(
        ToastProvider,
        {},
        createElement(CustomerShopDetailScreen, { shopId: OFFER_ID }),
      ),
    ),
  );
}

function expectNoPartnerRate() {
  expect(document.body.textContent).not.toContain(PARTNER_RATE);
  expect(document.title).not.toContain(PARTNER_RATE);
}

beforeEach(() => {
  merchant.data = null;
  // scrollIntoView is not implemented by happy-dom.
  Element.prototype.scrollIntoView = vi.fn();
});

afterAll(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = originalDesignMix;
});

describe("#3129 > live shop page (legacy body)", () => {
  it.each(MEMBER_RATE_CASES)(
    "given %s > then the hero shows the member rate",
    (_name, data, rate) => {
      renderShop(data, "none");

      expect(screen.getByText("Cashback up to")).toBeTruthy();
      expect(screen.getAllByText(rate).length).toBeGreaterThan(0);
      expect(document.title).toBe(`${BRAND} — Cashback up to ${rate}`);
      expectNoPartnerRate();
    },
  );

  it("given no member rate and a partner rate > then it says Earn cashback with no figure", () => {
    renderShop(NO_MEMBER_RATE, "none");

    expect(screen.getByText("Earn cashback")).toBeTruthy();
    expect(screen.queryByText("Cashback up to")).toBeNull();
    expect(document.title).toBe(`${BRAND} — Earn cashback`);
    expectNoPartnerRate();
  });

  it("given the Extra Cashback tag on > then it carries the member rate, or no figure without one", () => {
    const tag = { offer_display_tags: { extra_cashback_tag: true } };

    const view = renderShop({ ...MEMBER_RATE_CASES[0][1], ...tag }, "none");
    expect(
      screen.getByTestId("shop-detail-extra-cashback-tag").textContent,
    ).toContain(`Extra Cashback ${MEMBER_RATE_CASES[0][2]}`);
    view.unmount();

    renderShop({ ...NO_MEMBER_RATE, ...tag }, "none");
    const text = screen.getByTestId(
      "shop-detail-extra-cashback-tag",
    ).textContent;
    expect(text).toContain("Extra Cashback");
    expect(text).not.toMatch(/—|\d/);
    expectNoPartnerRate();
  });
});

describe("#3129 > design-mix v2 shop body (shopPage)", () => {
  it.each(MEMBER_RATE_CASES)(
    "given %s > then the badge shows the member rate",
    (_name, data, rate) => {
      renderShop(data, "shopPage");

      expect(screen.getByTestId("shop-detail-v2-rate-badge").textContent).toBe(
        `Up to ${rate}`,
      );
      expectNoPartnerRate();
    },
  );

  it("given no member rate and a partner rate > then no figure is shown", () => {
    renderShop(NO_MEMBER_RATE, "shopPage");

    expect(screen.getByTestId("shop-detail-v2")).toBeTruthy();
    expect(screen.queryByTestId("shop-detail-v2-rate-badge")).toBeNull();
    expect(screen.queryByTestId("shop-detail-v2-bar-rate")).toBeNull();
    expectNoPartnerRate();
  });
});

describe("#3129 > design-guide brand page (guideBrand)", () => {
  it.each(MEMBER_RATE_CASES)(
    "given %s > then the chip shows the member rate",
    (_name, data, rate) => {
      renderShop(data, "appTextRules,guideBrand");

      expect(screen.getByTestId("guide-brand")).toBeTruthy();
      expect(
        screen.getAllByText(`Up to ${rate} cashback`).length,
      ).toBeGreaterThan(0);
      expectNoPartnerRate();
    },
  );

  it("given no member rate and a partner rate > then no figure is shown", () => {
    renderShop(NO_MEMBER_RATE, "appTextRules,guideBrand");

    expect(screen.getByTestId("guide-brand")).toBeTruthy();
    expect(screen.queryByText(/Up to .* cashback/)).toBeNull();
    expectNoPartnerRate();
  });
});
