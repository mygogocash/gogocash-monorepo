import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

// designMix.ts reads EXPO_PUBLIC_DESIGN_MIX on use; each test picks its pieces.
const originalDesignMix = vi.hoisted(() => process.env.EXPO_PUBLIC_DESIGN_MIX);

// Same seams as design-mix-shop-page.render.test.tsx, plus a merchant answer
// each test controls.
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

const merchant = vi.hoisted(() => ({
  data: null as unknown,
  source: "backend" as "backend" | "fixtures",
}));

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
        data: merchant.data ?? options.fixtureData,
        endpoint: "/offer/test",
        error: null,
        retry: vi.fn(),
        source: merchant.source,
        status: "ready" as const,
      };
    }
    if (options.resourceId === "merchantCoupons") {
      return {
        data: [],
        endpoint: "/offer/get-coupon-id/test",
        error: null,
        retry: vi.fn(),
        source: merchant.source,
        status: "empty" as const,
      };
    }
    return {
      data: options.fixtureData,
      endpoint: "/fixture",
      error: null,
      retry: vi.fn(),
      source: merchant.source,
      status: "ready" as const,
    };
  },
}));

import { ToastProvider } from "@mobile/components/Toast";
import { CustomerShopDetailScreen } from "@mobile/screens/CustomerShopDetailScreen";

/**
 * #2840 — the shop page fell back to the demo shop "Grocery Galaxy" (26.5%
 * cashback) for a live shop with no name (AccessTrade offer 520 sends no
 * `offer_name`) and for a backend answer that is not an offer. The design-mix
 * shop pages (the drawn brand page, #3605 option A, and the v2 shop body) get
 * their shop from the same screen, so each must show a real name or a real
 * empty state too.
 */

// Shaped like AccessTrade offer 520 from GET /offer/:id: no offer_name at all.
// The page shows its member rate (commission_store), never the partner's own
// 3% (#3129, founder decision 2026-10-21).
const namelessOffer = {
  _id: "6a49f3e6ce2e0da81d6dc520",
  categories: "Marketplace",
  commission_store: 2.1,
  commissions: [{ Commission: "3%" }],
  tracking_link: "https://tracking.example/520",
};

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

function renderShop(designMix: string) {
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
        createElement(CustomerShopDetailScreen, { shopId: namelessOffer._id }),
      ),
    ),
  );
}

function expectNoDemoShop() {
  expect(screen.queryByText("Grocery Galaxy")).toBeNull();
  expect(screen.queryByText(/26\.5%/)).toBeNull();
  expect(screen.queryByText(/50 THB per transaction/)).toBeNull();
}

beforeEach(() => {
  merchant.data = null;
  merchant.source = "backend";
  // scrollIntoView is not implemented by happy-dom.
  Element.prototype.scrollIntoView = vi.fn();
});

afterAll(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = originalDesignMix;
});

describe("#2840 > design-guide brand page (guideBrand, #3605 option A)", () => {
  it("given a live shop with no name > then it shows a neutral name and the live rate, never the demo shop", () => {
    merchant.data = namelessOffer;
    renderShop("appTextRules,guideBrand");

    expect(screen.getByTestId("guide-brand")).toBeTruthy();
    expect(screen.getByTestId("guide-brand-name").textContent).toBe(
      "Unnamed shop",
    );
    expect(screen.getAllByText(/2\.1%/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/3%/)).toBeNull();
    expectNoDemoShop();
  });

  it("given a backend answer that is not a shop > then it shows the empty state, not the demo shop", () => {
    merchant.data = { message: "not an offer" };
    renderShop("appTextRules,guideBrand");

    expect(screen.getByText("No merchant details yet")).toBeTruthy();
    expect(screen.queryByTestId("guide-brand")).toBeNull();
    expectNoDemoShop();
  });
});

describe("#2840 > design-mix v2 shop body (shopPage)", () => {
  it("given a live shop with no name > then it shows a neutral name, never the demo shop", () => {
    merchant.data = namelessOffer;
    renderShop("shopPage");

    expect(screen.getByTestId("shop-detail-v2")).toBeTruthy();
    expect(screen.getAllByText("Unnamed shop").length).toBeGreaterThan(0);
    expectNoDemoShop();
  });

  it("given a backend answer that is not a shop > then it shows the empty state, not the demo shop", () => {
    merchant.data = { message: "not an offer" };
    renderShop("shopPage");

    expect(screen.getByText("No merchant details yet")).toBeTruthy();
    expect(screen.queryByTestId("shop-detail-v2")).toBeNull();
    expectNoDemoShop();
  });
});
