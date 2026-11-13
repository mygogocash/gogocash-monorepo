import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * The design-mix shop pages are presentation only. The drawn brand page
 * (guideBrand) and the new shop page body (shopPage) hand every tap to
 * CustomerShopDetailScreen's own handlers, so Shop Now and a coupon's Use
 * mint through exactly the call the legacy page makes, single-flight, behind
 * the same fail-closed redirect wall. Harness as customer-shop-detail.render.
 */
const mocks = vi.hoisted(() => ({
  activateManualTrackingLink: vi.fn(),
  mintUserTrackingLink: vi.fn(),
  registerXtraClick: vi.fn(),
  routerBack: vi.fn(),
  routerCanGoBack: vi.fn(() => true),
  routerPush: vi.fn(),
  routerReplace: vi.fn(),
  coupons: null as unknown,
}));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("expo-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("expo-router")>();
  const router = {
    ...actual.router,
    back: mocks.routerBack,
    canGoBack: mocks.routerCanGoBack,
    push: mocks.routerPush,
    replace: mocks.routerReplace,
  };
  return { ...actual, router, useRouter: () => router };
});
vi.mock("@mobile/api/affiliateDeeplink", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/api/affiliateDeeplink")>()),
  activateManualTrackingLink: mocks.activateManualTrackingLink,
  mintUserTrackingLink: mocks.mintUserTrackingLink,
  registerXtraClick: mocks.registerXtraClick,
}));
vi.mock("@mobile/observability/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/observability/client")>()),
  captureHandledException: vi.fn(),
}));
vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => ({ isAuthed: true, ready: true }),
}));
vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => ({ access_token: "backend-jwt" }),
}));
vi.mock("@mobile/auth/sharedSessionStore", () => ({
  getSharedSessionStore: async () => ({ getSession: async () => ({ access_token: "backend-jwt" }) }),
}));
vi.mock("@mobile/navigation/appChrome", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/navigation/appChrome")>()),
  useMarketCompareEnabled: () => false,
}));
vi.mock("@mobile/account/customerAccountResource", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/account/customerAccountResource")>()),
  useCustomerAccountResource: (options: { resourceId: string; fixtureData: unknown }) => {
    const base = { endpoint: "/test", error: null, retry: vi.fn(), source: "backend" as const, status: "ready" as const };
    if (options.resourceId === "merchant") {
      return {
        ...base,
        data: {
          _id: "merchant-link-only",
          merchant_id: 7339,
          offer_name: "Link Merchant",
          offer_id: 339,
          tracking_link: "https://merchant.example/general",
        },
      };
    }
    if (options.resourceId === "merchantCoupons") return { ...base, data: mocks.coupons };
    return { ...base, data: options.fixtureData, source: "fixtures" as const };
  },
}));

import { ToastProvider } from "@mobile/components/Toast";
import { getMobileEnv } from "@mobile/config/env";
import { CustomerShopDetailScreen } from "@mobile/screens/CustomerShopDetailScreen";

const PAGES = [
  {
    piece: "guideBrand",
    body: "guide-brand",
    back: () => screen.getByRole("button", { name: "Back" }),
    shopNow: () => screen.getByTestId("guide-brand-shop-now"),
    useCoupon: () => screen.getByText("Link-only deal").closest<HTMLElement>('[role="button"]'),
  },
  {
    piece: "shopPage",
    body: "shop-detail-v2",
    back: () => screen.getByTestId("shop-detail-v2-back"),
    shopNow: () => screen.getByTestId("shop-detail-v2-shop-now"),
    useCoupon: () => screen.getByRole("button", { name: "Get code now! Link-only deal" }),
  },
] as const;

const DEFAULT_WIDTH = window.innerWidth;

function setViewportWidth(width: number) {
  Object.defineProperty(document.documentElement, "clientWidth", { configurable: true, value: width });
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width, writable: true });
  act(() => window.dispatchEvent(new Event("resize")));
}

function renderScreen() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    createElement(
      QueryClientProvider,
      { client },
      createElement(ToastProvider, {}, createElement(CustomerShopDetailScreen, {})),
    ),
  );
}

let navigate: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  setViewportWidth(390);
  navigate = vi.spyOn(window.location, "assign").mockImplementation(() => {});
  vi.spyOn(window, "open").mockImplementation(() => null);
  mocks.mintUserTrackingLink.mockReset();
  mocks.mintUserTrackingLink.mockResolvedValue("https://attributed.example/user-link");
  mocks.registerXtraClick.mockReset();
  mocks.activateManualTrackingLink.mockReset();
  mocks.routerPush.mockReset();
  mocks.routerBack.mockReset();
  mocks.routerReplace.mockReset();
  mocks.routerCanGoBack.mockReturnValue(true);
  mocks.coupons = [
    // #3130 — the public coupon read answers `link_available`, never the partner URL.
    { _id: "coupon-link-only", name: "Link-only deal", code_enabled: false, link_available: true },
  ];
});

afterEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
  vi.restoreAllMocks();
  setViewportWidth(DEFAULT_WIDTH);
});

describe.each(PAGES)("design-mix $piece page · the screen's own Shop Now", (page) => {
  beforeEach(() => {
    process.env.EXPO_PUBLIC_DESIGN_MIX = page.piece;
  });

  it("Shop Now > mints the member's link with the legacy page's payload and opens only the minted link", async () => {
    renderScreen();
    expect(screen.getByTestId(page.body)).toBeTruthy();

    fireEvent.click(page.shopNow());

    expect(mocks.mintUserTrackingLink).toHaveBeenCalledTimes(1);
    expect(mocks.mintUserTrackingLink).toHaveBeenCalledWith(
      expect.objectContaining({ apiUrl: getMobileEnv().apiUrl, deeplink: "", merchantId: 7339, offerId: 339 }),
    );
    expect(mocks.registerXtraClick).not.toHaveBeenCalled();
    expect(screen.getByRole("alert", { name: "Moving to Link Merchant" })).toBeTruthy();
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("https://attributed.example/user-link"));
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).not.toHaveBeenCalledWith("https://merchant.example/general");
  });

  it("Shop Now > tapped again while minting > still one mint (single-flight)", () => {
    mocks.mintUserTrackingLink.mockReturnValue(new Promise(() => {}));
    renderScreen();

    fireEvent.click(page.shopNow());
    fireEvent.click(page.shopNow());

    expect(mocks.mintUserTrackingLink).toHaveBeenCalledTimes(1);
  });

  it("Shop Now > the mint fails > the same fail-closed wall, nothing opened", async () => {
    mocks.mintUserTrackingLink.mockResolvedValue(null);
    renderScreen();

    fireEvent.click(page.shopNow());

      // Owner, 13 Nov 2026: every failed link shows one screen.
      await screen.findByText(
        "Cashback tracking is temporarily unavailable for this shop. Please try again shortly.",
      );
      expect(screen.queryByText("Continue without cashback")).toBeNull();
      expect(navigate).not.toHaveBeenCalled();
    });

  // #3130 — a no-code coupon's only destination was the offer's own partner
  // link, which the public read no longer sends: Use asks for a general
  // member-tagged mint, as the legacy card does.
  it("a no-code coupon > Use mints a member-tagged link, as the legacy card does", async () => {
    renderScreen();
    const use = page.useCoupon();
    if (!use) throw new Error("no coupon button");

    fireEvent.click(use);

    expect(mocks.mintUserTrackingLink).toHaveBeenCalledWith(
      expect.objectContaining({ deeplink: "", merchantId: 7339, offerId: 339 }),
    );
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("https://attributed.example/user-link"));
    expect(navigate).not.toHaveBeenCalledWith("https://merchant.example/general");
  });
});

describe.each(PAGES)("design-mix $piece page · back", (page) => {
  beforeEach(() => {
    process.env.EXPO_PUBLIC_DESIGN_MIX = page.piece;
  });

  it("back > given somewhere to go back to > goes back; otherwise Home", () => {
    renderScreen();

    fireEvent.click(page.back());
    expect(mocks.routerBack).toHaveBeenCalledTimes(1);

    mocks.routerCanGoBack.mockReturnValue(false);
    fireEvent.click(page.back());
    expect(mocks.routerReplace).toHaveBeenCalledWith("/");
  });
});

describe("design-mix shop pages · off", () => {
  it("no piece > today's page, with no design-mix body", () => {
    renderScreen();

    expect(screen.queryByTestId("guide-brand")).toBeNull();
    expect(screen.queryByTestId("shop-detail-v2")).toBeNull();
    expect(screen.getByRole("button", { name: "Shop now at Link Merchant" })).toBeTruthy();
    // The legacy hero still stages no back control (#1090).
    expect(screen.queryByLabelText("Back")).toBeNull();
  });
});
