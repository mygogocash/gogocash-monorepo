import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * FE-040b — the v2 (Gojek-pattern) shop detail body re-runs the critical
 * activation matrix. CustomerShopDetailScreen stays the controller; the v2
 * body is presentation only, so every assertion below goes through the SAME
 * module seams as customer-shop-detail.render.test.tsx (mint, auth, session,
 * resources) and proves the v2 CTA reaches the controller's handlers.
 */
const platformState = { OS: "web" as "web" | "ios" | "android" };

vi.mock("react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native")>();
  return {
    ...actual,
    get Platform() {
      return { ...actual.Platform, OS: platformState.OS };
    },
  };
});

const mocks = vi.hoisted(() => ({
  auth: { isAuthed: true, ready: true },
  activateManualTrackingLink: vi.fn(),
  mintUserTrackingLink: vi.fn(),
  registerXtraClick: vi.fn(),
  routerBack: vi.fn(),
  routerCanGoBack: vi.fn(() => true),
  routerPush: vi.fn(),
  routerReplace: vi.fn(),
  session: {
    current: { access_token: "backend-jwt" } as { access_token: string; _id?: string } | null,
  },
}));

/*
 * expo-image resolves to a react-native Image stub in this harness, which never
 * reports a load. This wrapper replays expo-image's onLoad payload for images
 * whose URI contains `match` (the mapper may proxy/resize the URL), so the
 * hero's "logo-shaped banner" branch can be exercised.
 */
const imageLoad = vi.hoisted(() => ({
  match: null as string | null,
  width: 0,
  height: 0,
}));

vi.mock("expo-image", async () => {
  const React = await import("react");
  const { Image } = await import("react-native");
  type Props = {
    source?: { uri?: string } | null;
    onLoad?: (event: unknown) => void;
  } & Record<string, unknown>;
  function TestImage(props: Props) {
    const uri = props.source && typeof props.source === "object" ? props.source.uri : undefined;
    const { onLoad } = props;
    React.useEffect(() => {
      if (uri && imageLoad.match && decodeURIComponent(uri).includes(imageLoad.match)) {
        onLoad?.({
          cacheType: "none",
          source: { url: uri, width: imageLoad.width, height: imageLoad.height, mediaType: null },
        });
      }
    }, [uri, onLoad]);
    return React.createElement(Image as never, props);
  }
  return { Image: TestImage };
});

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

vi.mock("@mobile/api/affiliateDeeplink", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/api/affiliateDeeplink")>();
  return {
    ...actual,
    activateManualTrackingLink: mocks.activateManualTrackingLink,
    mintUserTrackingLink: mocks.mintUserTrackingLink,
    registerXtraClick: mocks.registerXtraClick,
  };
});

vi.mock("@mobile/observability/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/observability/client")>();
  return { ...actual, captureHandledException: vi.fn() };
});

vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => mocks.auth,
}));

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => mocks.session.current,
}));

vi.mock("@mobile/auth/sharedSessionStore", () => ({
  getSharedSessionStore: async () => ({
    getSession: async () => mocks.session.current,
  }),
}));

const merchantState = vi.hoisted(() => ({
  data: null as unknown,
  status: "ready" as "ready" | "loading" | "empty" | "error" | "offline",
  source: "fixtures" as "fixtures" | "backend",
}));
const couponState = vi.hoisted(() => ({
  data: null as unknown,
  status: "empty" as "ready" | "loading" | "empty" | "error" | "offline",
  source: "fixtures" as "fixtures" | "backend",
}));
const policyState = vi.hoisted(() => ({ data: null as unknown }));

vi.mock("@mobile/navigation/appChrome", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/navigation/appChrome")>();
  return { ...actual, useMarketCompareEnabled: () => false };
});

vi.mock("@mobile/account/customerAccountResource", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/account/customerAccountResource")>();
  return {
    ...actual,
    useCustomerAccountResource: (options: { resourceId: string; fixtureData: unknown }) => {
      const base = { endpoint: "/fixture", error: null, retry: vi.fn() };
      if (options.resourceId === "merchant") {
        return {
          ...base,
          data: merchantState.data ?? options.fixtureData,
          source: merchantState.source,
          status: merchantState.status,
        };
      }
      if (options.resourceId === "merchantCoupons") {
        return {
          ...base,
          data: couponState.data,
          source: couponState.source,
          status: couponState.status,
        };
      }
      if (options.resourceId === "policyCategory") {
        return {
          ...base,
          data: policyState.data ?? options.fixtureData,
          source: merchantState.source,
          status: "ready" as const,
        };
      }
      return {
        ...base,
        data: options.fixtureData,
        source: merchantState.source,
        status: "ready" as const,
      };
    },
  };
});

import { ToastProvider } from "@mobile/components/Toast";
import { resetSessionEntrances } from "@mobile/components/v2/useSessionEntrance";
import {
  peekPendingShopNowIntent,
  resetPendingShopNowIntentForTests,
} from "@mobile/auth/shopNowIntent";
import { CustomerShellContext } from "@mobile/navigation/CustomerShellProvider";
import { CustomerShopDetailScreen } from "@mobile/screens/CustomerShopDetailScreen";

const DEFAULT_WINDOW_WIDTH = window.innerWidth;
const MINTED = "https://attributed.example/user-shop-link";

function setViewportWidth(width: number) {
  Object.defineProperty(document.documentElement, "clientWidth", {
    configurable: true,
    value: width,
  });
  act(() => window.dispatchEvent(new Event("resize")));
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: width,
    writable: true,
  });
}

function renderShop(
  variant: "legacy" | "v2" = "v2",
  props: { isXtra?: boolean; xtraShopId?: number } = {},
) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(
        ToastProvider,
        {},
        createElement(
          CustomerShellContext.Provider,
          { value: variant },
          createElement(CustomerShopDetailScreen, props),
        ),
      ),
    ),
  );
}

function mountMerchant(name: string, id: string, extra: Record<string, unknown> = {}) {
  merchantState.data = {
    _id: id,
    merchant_id: 7339,
    offer_name: name,
    offer_id: 339,
    commissions: [{ Commission: "4%" }],
    ...extra,
  };
  merchantState.source = "backend";
}

const shopNowButtons = (brand: string) =>
  screen.getAllByRole("button", { name: `Shop now at ${brand}` });

let navigate: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  platformState.OS = "web";
  vi.restoreAllMocks();
  navigate = vi.spyOn(window.location, "assign").mockImplementation(() => {});
  vi.spyOn(window, "open").mockImplementation(() => null);
  setViewportWidth(390);
  resetSessionEntrances();
  mocks.auth.isAuthed = true;
  mocks.auth.ready = true;
  mocks.session.current = { access_token: "backend-jwt" };
  mocks.activateManualTrackingLink.mockReset();
  mocks.registerXtraClick.mockReset();
  mocks.mintUserTrackingLink.mockReset();
  mocks.mintUserTrackingLink.mockResolvedValue(MINTED);
  mocks.routerPush.mockReset();
  mocks.routerBack.mockReset();
  mocks.routerReplace.mockReset();
  mocks.routerCanGoBack.mockReset();
  mocks.routerCanGoBack.mockReturnValue(true);
  resetPendingShopNowIntentForTests();
  merchantState.data = null;
  merchantState.status = "ready";
  merchantState.source = "fixtures";
  couponState.data = null;
  couponState.status = "empty";
  couponState.source = "fixtures";
  policyState.data = null;
  imageLoad.match = null;
  imageLoad.width = 0;
  imageLoad.height = 0;
});

afterEach(() => {
  setViewportWidth(DEFAULT_WINDOW_WIDTH);
});

describe("shop detail v2 body — branch", () => {
  it("renders the v2 body on a v2 phone, and the legacy body on a legacy phone", () => {
    mountMerchant("Branch Merchant", "merchant-branch");
    const v2 = renderShop("v2");
    expect(screen.getByTestId("shop-detail-v2")).toBeTruthy();
    expect(screen.getByTestId("shop-detail-v2-activation-bar")).toBeTruthy();
    v2.unmount();

    renderShop("legacy");
    expect(screen.queryByTestId("shop-detail-v2")).toBeNull();
    expect(screen.queryByTestId("shop-detail-v2-activation-bar")).toBeNull();
    // Legacy still exposes its single card Shop Now.
    expect(shopNowButtons("Branch Merchant")).toHaveLength(1);
  });

  it("keeps desktop on the legacy body even when the variant is v2", () => {
    setViewportWidth(1280);
    mountMerchant("Desktop Merchant", "merchant-desktop");
    renderShop("v2");
    expect(screen.queryByTestId("shop-detail-v2")).toBeNull();
    expect(shopNowButtons("Desktop Merchant")).toHaveLength(1);
  });

  it("hands CustomerAccountResourceState the v2 skeleton while the merchant loads", () => {
    merchantState.status = "loading";
    const v2 = renderShop("v2");
    const loading = screen.getByRole("progressbar");
    expect(within(loading).getByTestId("shop-detail-v2-skeleton")).toBeTruthy();
    expect(screen.queryByTestId("shop-detail-skeleton")).toBeNull();
    // Never a rate while loading.
    expect(screen.queryByText(/\d+(\.\d+)?%/)).toBeNull();
    v2.unmount();

    renderShop("legacy");
    expect(screen.getByTestId("shop-detail-skeleton")).toBeTruthy();
  });
});

/*
 * Owner, 2026-10-03: "please add back button in the top left to let user tap to
 * go back to previous page". Supersedes #1090 (founder), which left the dock and
 * the OS gesture as the only exits. The button lives in the collapsing header so
 * it stays reachable over the hero and on the collapsed bar alike.
 */
describe("shop detail v2 body — back button (owner 2026-10-03, supersedes #1090)", () => {
  it("sits top-left in the collapsing header, before the title, for guests too", () => {
    mocks.auth.isAuthed = false;
    mocks.session.current = null;
    mountMerchant("Back Merchant", "merchant-back");
    renderShop();

    const header = screen.getByTestId("shop-detail-v2-header");
    const back = within(header).getByTestId("shop-detail-v2-back");
    expect(within(header).getByRole("button", { name: "Back" })).toBe(back);
    const title = within(header).getByTestId("shop-detail-v2-header-title");
    expect(back.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // A guest still sees no heart (#432); the back button does not depend on it.
    expect(screen.queryByTestId("shop-detail-v2-favorite")).toBeNull();
  });

  it("given history to pop > goes back to the previous page", () => {
    mountMerchant("History Merchant", "merchant-history");
    renderShop();

    fireEvent.click(screen.getByTestId("shop-detail-v2-back"));

    expect(mocks.routerBack).toHaveBeenCalledTimes(1);
    expect(mocks.routerReplace).not.toHaveBeenCalled();
    expect(mocks.routerPush).not.toHaveBeenCalled();
  });

  it("given no history (deep link, refresh, cold start) > falls back to Home instead of doing nothing", () => {
    mocks.routerCanGoBack.mockReturnValue(false);
    mountMerchant("Deep Link Merchant", "merchant-deeplink");
    renderShop();

    fireEvent.click(screen.getByTestId("shop-detail-v2-back"));

    expect(mocks.routerBack).not.toHaveBeenCalled();
    expect(mocks.routerReplace).toHaveBeenCalledWith("/");
  });

  it("does not navigate on mount, and leaves the favourite heart and Shop Now alone", () => {
    mountMerchant("Calm Merchant", "merchant-calm");
    renderShop();

    expect(mocks.routerBack).not.toHaveBeenCalled();
    expect(mocks.routerReplace).not.toHaveBeenCalled();
    expect(screen.getByTestId("shop-detail-v2-favorite")).toBeTruthy();
    expect(shopNowButtons("Calm Merchant")).toHaveLength(1);
  });
});

describe("shop detail v2 body — the one Shop Now", () => {
  it("exposes exactly one 'Shop now at {brand}', in the sticky bar, never in the identity card", () => {
    mountMerchant("Single Merchant", "merchant-single");
    renderShop();
    const [button] = shopNowButtons("Single Merchant");
    expect(shopNowButtons("Single Merchant")).toHaveLength(1);
    expect(within(screen.getByTestId("shop-detail-v2-activation-bar")).getByRole("button", {
      name: "Shop now at Single Merchant",
    })).toBe(button);
    expect(
      within(screen.getByTestId("shop-detail-v2-identity")).queryByRole("button", {
        name: /Shop now/i,
      }),
    ).toBeNull();
    // Owner, 2026-10-03 (supersedes #1090): exactly one back control, in the header.
    expect(screen.getAllByRole("button", { name: "Back" })).toEqual([
      screen.getByTestId("shop-detail-v2-back"),
    ]);
    expect(screen.getByTestId("shop-detail-brand-name").textContent).toBe("Single Merchant");
    // Owner, 2026-09-27: the bar says plainly what the MAX cashback is, beside
    // ONE solid button; no other element on the page is named like it.
    const bar = screen.getByTestId("shop-detail-v2-activation-bar");
    expect(within(bar).getByText("Max cashback")).toBeTruthy();
    expect(within(bar).getByTestId("shop-detail-v2-bar-rate").textContent).toBe("4%");
    expect(screen.getByLabelText("Max cashback, 4%")).toBe(
      within(bar).getByTestId("shop-detail-v2-bar-recap"),
    );
    expect(button.textContent).toContain("Shop Now");
    expect(button.textContent).not.toContain("4%");
    expect(screen.queryAllByRole("button", { name: /Shop now at/i })).toHaveLength(1);
    expect(screen.queryAllByLabelText(/Shop now at/i)).toHaveLength(1);
  });

  it("guest Shop Now stores the pending intent and pushes login with the callback — no mint", () => {
    mocks.auth.isAuthed = false;
    mocks.session.current = null;
    mountMerchant("Guest Merchant", "merchant-guest");
    renderShop();

    fireEvent.click(shopNowButtons("Guest Merchant")[0]);

    expect(mocks.routerPush).toHaveBeenCalledWith("/login?callbackUrl=%2Fshop%2Fmerchant-guest");
    expect(peekPendingShopNowIntent("merchant-guest")).toEqual({});
    expect(mocks.mintUserTrackingLink).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    // #432 — a guest sees no favourite heart.
    expect(screen.queryByTestId("shop-detail-v2-favorite")).toBeNull();
  });

  it("authed Shop Now mints exactly once, even on a double tap, and shows the redirect overlay", async () => {
    mocks.mintUserTrackingLink.mockReturnValue(new Promise<string | null>(() => {}));
    mountMerchant("Slow Merchant", "merchant-slow");
    renderShop();

    fireEvent.click(shopNowButtons("Slow Merchant")[0]);
    fireEvent.click(shopNowButtons("Slow Merchant")[0]);

    expect(mocks.mintUserTrackingLink).toHaveBeenCalledTimes(1);
    expect(mocks.mintUserTrackingLink).toHaveBeenCalledWith(
      expect.objectContaining({ deeplink: "", merchantId: 7339, offerId: 339 }),
    );
    expect(screen.getByRole("alert", { name: "Moving to Slow Merchant" })).toBeTruthy();
    // The bar reads the controller's redirect state: busy, still the one control.
    const [button] = shopNowButtons("Slow Merchant");
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(shopNowButtons("Slow Merchant")).toHaveLength(1);
    expect(navigate).not.toHaveBeenCalled();
  });

  it("authed Shop Now opens only the minted link", async () => {
    mountMerchant("Open Merchant", "merchant-open");
    renderShop();
    fireEvent.click(shopNowButtons("Open Merchant")[0]);
    await waitFor(() => expect(navigate).toHaveBeenCalledWith(MINTED));
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).not.toHaveBeenCalledWith("https://merchant.example/general-tracked");
  });

  it("a transient mint failure raises the failure overlay with Try again, and the retry re-mints", async () => {
    mocks.mintUserTrackingLink
      .mockImplementationOnce(async ({ onFallback }: { onFallback?: (reason: string) => void }) => {
        onFallback?.("timeout");
        return null;
      })
      .mockImplementationOnce(async () => "https://track.example/cached-mint");
    mountMerchant("Retry Merchant", "merchant-retry");
    renderShop();

    fireEvent.click(shopNowButtons("Retry Merchant")[0]);
    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(navigate).not.toHaveBeenCalled();
    expect(screen.queryByText("Continue without cashback")).toBeNull();

    fireEvent.click(retry);
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("https://track.example/cached-mint"));
    expect(mocks.mintUserTrackingLink).toHaveBeenCalledTimes(2);
  });

  it("a hard mint failure fails closed and 'Stay on GoGoCash' returns the bar to idle", async () => {
    mocks.mintUserTrackingLink.mockResolvedValue(null);
    mountMerchant("Closed Merchant", "merchant-closed");
    renderShop();

    fireEvent.click(shopNowButtons("Closed Merchant")[0]);
    await screen.findByText("Cashback tracking unavailable");
    expect(navigate).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Stay on GoGoCash" }));
    await waitFor(() => expect(screen.queryByText("Cashback tracking unavailable")).toBeNull());
    const [button] = shopNowButtons("Closed Merchant");
    expect(button.getAttribute("aria-busy")).not.toBe("true");
  });

  it("while auth is not ready the CTA is disabled and a tap does nothing", () => {
    mocks.auth.ready = false;
    mountMerchant("Waiting Merchant", "merchant-waiting");
    renderShop();
    const [button] = shopNowButtons("Waiting Merchant");
    expect(button.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(button);
    expect(mocks.mintUserTrackingLink).not.toHaveBeenCalled();
    expect(mocks.routerPush).not.toHaveBeenCalled();
  });
});

describe("shop detail v2 body — coupons, cap, terms, hero", () => {
  it("renders the Design D coupon and routes its action through handleUseCoupon", async () => {
    mountMerchant("Coupon Merchant", "merchant-coupon");
    couponState.data = [
      {
        _id: "coupon-link-only",
        name: "Link-only deal",
        code_enabled: false,
        discount: 10,
        discount_type: "cash",
        discount_currency: "THB",
        link_available: true,
        start_date: "2026-07-01",
        end_date: "2026-07-31",
      },
    ];
    couponState.status = "ready";
    couponState.source = "backend";
    renderShop();

    expect(screen.getByTestId("coupon-headline")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Get code now! Link-only deal" }));

    // #3130 — a coupon never carries a partner URL; Use asks for a general
    // member-tagged mint.
    expect(mocks.mintUserTrackingLink).toHaveBeenCalledWith(
      expect.objectContaining({
        deeplink: "",
        merchantId: 7339,
        offerId: 339,
      }),
    );
    expect(screen.getByRole("alert", { name: "Moving to Coupon Merchant" })).toBeTruthy();
    await waitFor(() => expect(navigate).toHaveBeenCalledWith(MINTED));
  });

  const summaryCoupons = ["First real deal", "Second real deal", "Third real deal"].map(
    (name, index) => ({
      _id: `coupon-summary-${index}`,
      name,
      code_enabled: false,
      discount: 10,
      discount_type: "cash",
      discount_currency: "THB",
      link_available: true,
      start_date: "2026-07-01",
      end_date: "2026-07-31",
    }),
  );

  it("CouponsSummaryCard > the real count and two real titles, between identity and how it works; a tap stays on the page", () => {
    mountMerchant("Summary Merchant", "merchant-summary");
    couponState.data = summaryCoupons;
    couponState.status = "ready";
    couponState.source = "backend";
    renderShop();

    const card = screen.getByTestId("shop-detail-v2-coupons-summary");
    expect(screen.getByRole("button", { name: "3 coupons available" })).toBe(card);
    expect(within(card).getByText("3 coupons available")).toBeTruthy();
    expect(within(card).getByText("First real deal")).toBeTruthy();
    expect(within(card).getByText("Second real deal")).toBeTruthy();
    expect(within(card).queryByText("Third real deal")).toBeNull();

    // Placement: identity card → summary card → rates → how it works
    // (owner, 2026-09-29: the rates card sits above the tracking period).
    const identity = screen.getByTestId("shop-detail-v2-identity");
    const rates = screen.getByTestId("shop-detail-v2-rates");
    const howItWorks = screen.getByTestId("shop-detail-v2-how-it-works");
    expect(identity.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(card.compareDocumentPosition(rates) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(rates.compareDocumentPosition(howItWorks) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // It scrolls to the coupon list in place: no mint, no route, no handoff,
    // and the sticky bar keeps the page's only Shop Now.
    fireEvent.click(card);
    expect(mocks.mintUserTrackingLink).not.toHaveBeenCalled();
    expect(mocks.routerPush).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    expect(within(card).queryByText(/Shop now/i)).toBeNull();
    expect(shopNowButtons("Summary Merchant")).toHaveLength(1);
    expect(screen.getByTestId("shop-detail-v2-coupons")).toBeTruthy();
  });

  it("CouponsSummaryCard > one coupon reads in the singular", () => {
    mountMerchant("Single Coupon Merchant", "merchant-summary-one");
    couponState.data = summaryCoupons.slice(0, 1);
    couponState.status = "ready";
    couponState.source = "backend";
    renderShop();
    const card = screen.getByRole("button", { name: "1 coupon available" });
    expect(card).toBe(screen.getByTestId("shop-detail-v2-coupons-summary"));
    expect(within(card).getByText("First real deal")).toBeTruthy();
  });

  it("CouponsSummaryCard > hidden at 0 coupons, while loading and on error", () => {
    const cases = [
      { status: "empty", data: [] },
      { status: "ready", data: [] },
      { status: "loading", data: summaryCoupons },
      { status: "error", data: summaryCoupons },
    ] as const;
    for (const { status, data } of cases) {
      mountMerchant("Hidden Summary Merchant", "merchant-summary-hidden");
      couponState.data = data;
      couponState.status = status;
      couponState.source = "backend";
      const view = renderShop();
      expect(screen.queryByTestId("shop-detail-v2-coupons-summary")).toBeNull();
      expect(screen.queryByText(/coupons? available/)).toBeNull();
      view.unmount();
    }
  });

  it("shows Max cap with the offer's own currency in the rates card and the bar, never a hardcoded THB", () => {
    mountMerchant("Dollar Merchant", "merchant-usd", { max_cap: 25, currency: "USD" });
    renderShop();
    const cap = screen.getByTestId("shop-detail-max-cap");
    expect(cap.textContent).toBe("25 USD");
    const rates = screen.getByTestId("shop-detail-v2-rates");
    expect(within(rates).getByTestId("shop-detail-max-cap")).toBe(cap);
    expect(within(screen.getByTestId("shop-detail-v2-max-cap-row")).getByText("Max cap")).toBeTruthy();
    expect(rates.textContent).not.toContain("THB");
    // The bar appends the cap under the max-cashback figure.
    const bar = screen.getByTestId("shop-detail-v2-activation-bar");
    expect(within(bar).getByTestId("shop-detail-v2-bar-max-cap").textContent).toBe("Max cap 25 USD");
    expect(screen.getByLabelText("Max cashback, 4%, Max cap 25 USD")).toBeTruthy();
    expect(bar.textContent).not.toContain("THB");
    // Nothing in the identity sheet repeats it.
    expect(screen.getByTestId("shop-detail-v2-identity").textContent).not.toContain("Max cap");
  });

  it("a 6-digit cap on a VND shop is shown in USD, digit-grouped and never clipped to one line", () => {
    mountMerchant("Dong Merchant", "merchant-vnd", { max_cap: 150000, currency: "VND" });
    renderShop();
    const cap = screen.getByTestId("shop-detail-max-cap");
    // Payouts at non-THB/USD shops are normalised to USD at ingest, so the cap is in USD.
    expect(cap.textContent).toBe("150,000 USD");
    const barCap = screen.getByTestId("shop-detail-v2-bar-max-cap");
    expect(barCap.textContent).toBe("Max cap 150,000 USD");
    // react-native-web compiles numberOfLines={1} into a nowrap utility class
    // (and >1 into a -webkit-box line clamp): the rates card figure has no
    // clamp at all, and the bar's cap line may wrap to a second line.
    expect(cap.className).not.toMatch(/\br-whiteSpace-|\br-WebkitBoxOrient-/);
    expect(barCap.className).not.toMatch(/\br-whiteSpace-/);
    expect(barCap.className).toMatch(/\br-WebkitBoxOrient-/);
  });

  it("hides every Max cap when the offer has none", () => {
    mountMerchant("Uncapped Merchant", "merchant-uncapped");
    renderShop();
    expect(screen.queryByTestId("shop-detail-max-cap")).toBeNull();
    expect(screen.queryByTestId("shop-detail-v2-bar-max-cap")).toBeNull();
    expect(screen.getByTestId("shop-detail-v2-activation-bar").textContent).not.toContain("Max cap");
  });

  it("FE-042 > long terms show their first exclusions before expanding in place", () => {
    mountMerchant("Terms Merchant", "merchant-terms", { policy_category_id: "fashion" });
    const lines = [
      "No cashback on gift cards.",
      "No cashback when a third-party coupon is used.",
      "Returned orders are reversed.",
      "Orders over 50,000 are reviewed manually.",
      "App-only orders are excluded.",
      "Cashback is paid after the return window.",
    ];
    policyState.data = { category_id: "fashion", terms: { translations: { en: lines.join("\n") } } };
    renderShop();

    const panel = screen.getByTestId("shop-detail-terms-panel");
    for (const line of lines.slice(0, 3)) {
      expect(within(panel).getByText(line)).toBeTruthy();
    }
    expect(within(panel).queryByText(lines[3])).toBeNull();

    fireEvent.click(within(panel).getByTestId("shop-detail-terms-toggle"));
    for (const line of lines) {
      expect(within(panel).getByText(line)).toBeTruthy();
    }
    expect(within(panel).getByText("View less")).toBeTruthy();
  });

  it("FE-042 > short terms show in full with no toggle", () => {
    renderShop();
    const panel = screen.getByTestId("shop-detail-terms-panel");
    expect(
      within(panel).getByText(
        "You will not earn cashback if you visit the merchant directly instead of using GoGoCash.",
      ),
    ).toBeTruthy();
    expect(within(panel).queryByTestId("shop-detail-terms-toggle")).toBeNull();
    expect(within(panel).getByTestId("shop-detail-v2-take-note")).toBeTruthy();
  });

  it("#427 > band hero carries the logo tile; a banner photo drops it", () => {
    mountMerchant("Band Merchant", "merchant-band");
    const band = renderShop();
    const hero = screen.getByTestId("shop-detail-v2-hero-band");
    expect(within(hero).getByTestId("shop-detail-v2-logo-plate")).toBeTruthy();
    band.unmount();

    mountMerchant("Photo Merchant", "merchant-photo", {
      banner: "https://media.example/photo-banner.png",
    });
    renderShop();
    expect(screen.getByTestId("shop-detail-v2-hero-photo")).toBeTruthy();
    expect(screen.queryByTestId("shop-detail-v2-logo-plate")).toBeNull();
  });

  it("bannerless hero > no giant monogram: the initials sit on the 96dp white logo tile", () => {
    mountMerchant("Siam Mall Online", "merchant-bannerless");
    renderShop();
    const hero = screen.getByTestId("shop-detail-v2-hero-band");
    const tile = within(hero).getByTestId("shop-detail-v2-logo-plate");
    expect(within(tile).getByTestId("shop-detail-v2-logo-monogram").textContent).toBe("SM");
    // The initials render once, inside the tile — never as the hero itself.
    expect(within(hero).getAllByText("SM")).toHaveLength(1);
    // Decorative: the whole hero is hidden from assistive tech.
    expect(hero.getAttribute("aria-hidden")).toBe("true");
  });

  it("bannerless hero > a brand logo shows on the tile instead of the initials", () => {
    mountMerchant("Logo Merchant", "merchant-logo", {
      logo_desktop: "https://media.example/logo-merchant.png",
    });
    renderShop();
    const tile = within(screen.getByTestId("shop-detail-v2-hero-band")).getByTestId(
      "shop-detail-v2-logo-plate",
    );
    expect(within(tile).queryByTestId("shop-detail-v2-logo-monogram")).toBeNull();
    expect(within(tile).getByLabelText("Logo Merchant logo")).toBeTruthy();
  });

  it("a logo-shaped 'banner' (the logo_circle fallback) drops to the band + logo tile once it loads", async () => {
    const circle = "https://media.example/logo-circle.png";
    imageLoad.match = "logo-circle.png";
    imageLoad.width = 320;
    imageLoad.height = 320;
    mountMerchant("Circle Merchant", "merchant-circle", { logo_circle: circle });
    renderShop();
    await waitFor(() => expect(screen.getByTestId("shop-detail-v2-hero-band")).toBeTruthy());
    expect(screen.queryByTestId("shop-detail-v2-hero-photo")).toBeNull();
    expect(screen.getByTestId("shop-detail-v2-logo-plate")).toBeTruthy();
  });

  it("a wide banner that loads stays the cover photo", async () => {
    const banner = "https://media.example/wide-banner.png";
    imageLoad.match = "wide-banner.png";
    imageLoad.width = 1200;
    imageLoad.height = 410;
    const loads = vi.spyOn(imageLoad, "width", "get");
    mountMerchant("Wide Merchant", "merchant-wide", { banner });
    renderShop();
    await act(async () => {});
    // The load really was replayed (the width was read), and the photo stayed.
    expect(loads).toHaveBeenCalled();
    expect(screen.getByTestId("shop-detail-v2-hero-photo")).toBeTruthy();
    expect(screen.queryByTestId("shop-detail-v2-logo-plate")).toBeNull();
  });

  describe("owner, 2026-09-27: no stat strip — each figure lives where it is true", () => {
    it("the identity sheet draws no strip and no cells", () => {
      mountMerchant("No Strip Merchant", "merchant-no-strip", {
        max_cap: 500,
        currency: "THB",
        tracking_period: { tracking_days: 7, confirm_days: 45 },
      });
      renderShop();
      const sheet = screen.getByTestId("shop-detail-v2-identity");
      expect(screen.queryByTestId("shop-detail-v2-rate-plate")).toBeNull();
      expect(sheet.querySelectorAll("[data-testid^='shop-detail-v2-stat-']")).toHaveLength(0);
      expect(sheet.textContent).not.toMatch(/Cashback up to|Max cap|days?\b|—/);
    });

    it("no merchant tracking data > the timeline shows labels only, never the default 30-day windows", () => {
      mountMerchant("Default Window Merchant", "merchant-default-windows");
      renderShop();
      const howItWorks = screen.getByTestId("shop-detail-v2-how-it-works");
      expect(within(howItWorks).getByText("Tracking")).toBeTruthy();
      expect(within(howItWorks).getByText("Confirm")).toBeTruthy();
      expect(howItWorks.textContent).not.toMatch(/within|30/);
    });

    it("the merchant's own windows show in the timeline, in their own day counts", () => {
      mountMerchant("Window Merchant", "merchant-windows", {
        tracking_period: { tracking_days: 7, confirm_days: 45 },
      });
      renderShop();
      const howItWorks = screen.getByTestId("shop-detail-v2-how-it-works");
      expect(howItWorks.textContent).toContain("within 7 day");
      expect(howItWorks.textContent).toContain("within 45 day");
    });

    it("a zero rate shows no max-cashback block at all: never '0%' or '—', and the button fills the bar", () => {
      mountMerchant("Zero Merchant", "merchant-zero", {
        commissions: [{ Commission: "0%" }],
        max_cap: 500,
        currency: "THB",
      });
      renderShop();
      const bar = screen.getByTestId("shop-detail-v2-activation-bar");
      expect(within(bar).queryByTestId("shop-detail-v2-bar-recap")).toBeNull();
      expect(within(bar).queryByText("Max cashback")).toBeNull();
      expect(bar.textContent).not.toContain("0%");
      expect(bar.textContent).not.toContain("—");
      expect(shopNowButtons("Zero Merchant")).toHaveLength(1);
      expect(screen.getByTestId("shop-detail-v2-identity").textContent).not.toMatch(/0%|—/);
    });

    it("a rate-less offer draws no 'starting from 0% up to 0%' summary in the rates card", () => {
      mountMerchant("Rateless Merchant", "merchant-rateless", { commissions: [] });
      renderShop();
      const rates = screen.getByTestId("shop-detail-v2-rates");
      expect(within(rates).queryByTestId("shop-detail-v2-rate-summary")).toBeNull();
      expect(rates.textContent).not.toMatch(/starting from|0%/);
    });

    // #3129 — founder decision (2026-10-03), option A.
    it("a fixed-amount shop lists plain amounts, heads with the highest one, and draws no % summary", () => {
      mountMerchant("Express VPN", "merchant-fixed-amount", {
        currency: "USD",
        commission_store: 0,
        commissions: [{ Commission: "USD 9.10" }],
        all_product_types: false,
        product_type: [
          { name: "1-month plan", pay_in: "cash", amount: 6.37, currency: "USD" },
          { name: "6-month plan", pay_in: "cash", amount: 17.64, currency: "USD" },
        ],
      });
      renderShop();
      const rates = screen.getByTestId("shop-detail-v2-rates");
      expect(within(rates).getByText("USD 6.37")).toBeTruthy();
      expect(within(rates).getByText("USD 17.64")).toBeTruthy();
      expect(within(rates).queryByTestId("shop-detail-v2-rate-summary")).toBeNull();
      expect(rates.textContent).not.toMatch(/%/);
      expect(screen.getByTestId("shop-detail-v2-identity").textContent).toContain("USD 17.64");
    });

    it("a real rate keeps the rates card summary", () => {
      mountMerchant("Summary Rate Merchant", "merchant-summary-rate");
      renderShop();
      const summary = screen.getByTestId("shop-detail-v2-rate-summary");
      expect(summary.textContent).toContain("4%");
      expect(summary.textContent).not.toContain("0%");
    });
  });

  it("owner, 2026-09-27: no Terms link in the sheet; the rates card's exclusions row still reaches the terms in place", () => {
    mountMerchant("Terms Link Merchant", "merchant-terms-link");
    renderShop();
    const sheet = screen.getByTestId("shop-detail-v2-identity");
    expect(screen.queryByTestId("shop-detail-v2-terms-link")).toBeNull();
    expect(within(sheet).queryByText("Terms & Conditions")).toBeNull();
    const exclusions = screen.getByTestId("shop-detail-v2-check-exclusions");
    expect(exclusions.textContent).toContain("Check exclusions and T&Cs");
    fireEvent.click(exclusions);
    expect(mocks.routerPush).not.toHaveBeenCalled();
    expect(mocks.mintUserTrackingLink).not.toHaveBeenCalled();
    expect(within(screen.getByTestId("shop-detail-v2-activation-bar")).queryByText(/T&C/)).toBeNull();
  });

  it("collapsed header > carries the brand name beside a small logo, hidden from assistive tech", () => {
    mountMerchant("Header Merchant", "merchant-header");
    renderShop();
    const title = screen.getByTestId("shop-detail-v2-header-title");
    expect(within(title).getByText("Header Merchant")).toBeTruthy();
    expect(within(title).getByText("HM")).toBeTruthy();
    expect(title.getAttribute("aria-hidden")).toBe("true");
  });

  it("#564 > collapses a >5 product-rate list, and a signed-in member gets the favourite heart", () => {
    mountMerchant("Rates Merchant", "merchant-rates", {
      all_product_types: false,
      product_type: ["A", "B", "C", "D", "E", "F"].map((letter, index) => ({
        name: `Rate Cat ${letter}`,
        pay_in: "cashback",
        commission_info: String(index + 1),
      })),
    });
    renderShop();

    expect(screen.getByRole("button", { name: "Save brand: Rates Merchant" })).toBeTruthy();
    const rates = screen.getByTestId("shop-detail-v2-rates");
    expect(within(rates).getByText("Rate Cat E")).toBeTruthy();
    expect(within(rates).queryByText("Rate Cat F")).toBeNull();
    const toggle = within(rates).getByTestId("shop-detail-product-rate-toggle");
    expect(toggle.textContent).toBe("View more (1)");
    fireEvent.click(toggle);
    expect(within(rates).getByText("Rate Cat F")).toBeTruthy();
    expect(within(rates).getByTestId("shop-detail-product-rate-toggle").textContent).toBe("View less");
  });
});

/**
 * #3130 — GET /offer/:id and the coupon read no longer carry the raw partner
 * link. Every v2 click-out still mints a member-tagged link server-side.
 */
describe("shop detail v2 — no raw partner link (#3130)", () => {
  it("Xtra Shop Now registers the click from xtraShopId alone and never mints", async () => {
    mocks.registerXtraClick.mockResolvedValue(
      "https://invl.me/aff_m/shopee-xtra?aff_sub=user_id%3A6a49f3e6ce2e0da81d6dc375",
    );
    mountMerchant("Xtra Merchant", "merchant-xtra");
    renderShop("v2", { isXtra: true, xtraShopId: 2422275 });

    fireEvent.click(shopNowButtons("Xtra Merchant")[0]);

    expect(mocks.registerXtraClick).toHaveBeenCalledWith(
      expect.objectContaining({ offerId: 339, xtraShopId: 2422275 }),
    );
    expect(mocks.mintUserTrackingLink).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith(
        "https://invl.me/aff_m/shopee-xtra?aff_sub=user_id%3A6a49f3e6ce2e0da81d6dc375",
      ),
    );
  });

  it("a coupon from an older API with destination_url still mints with deeplink \"\"", async () => {
    mountMerchant("Legacy Coupon Merchant", "merchant-legacy-coupon", {
      tracking_link: "https://invl.me/aff_m/legacy",
    });
    couponState.data = [
      {
        _id: "coupon-legacy",
        name: "Legacy link deal",
        code_enabled: false,
        destination_url: "https://invl.me/aff_m/legacy?coupon=1",
        start_date: "2026-07-01",
        end_date: "2026-07-31",
      },
    ];
    couponState.status = "ready";
    couponState.source = "backend";
    renderShop();

    fireEvent.click(screen.getByRole("button", { name: "Get code now! Legacy link deal" }));

    expect(mocks.mintUserTrackingLink).toHaveBeenCalledWith(
      expect.objectContaining({ deeplink: "", offerId: 339 }),
    );
    await waitFor(() => expect(navigate).toHaveBeenCalledWith(MINTED));
    expect(navigate).not.toHaveBeenCalledWith(expect.stringContaining("invl.me/aff_m/legacy"));
  });
});
