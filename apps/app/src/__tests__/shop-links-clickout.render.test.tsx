import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const originalDesignMix = vi.hoisted(() => process.env.EXPO_PUBLIC_DESIGN_MIX);
const originalXtraFlag = vi.hoisted(
  () => process.env.EXPO_PUBLIC_ENABLE_INVOLVE_XTRA_SHOPS,
);

const harness = vi.hoisted(() => ({
  auth: { isAuthed: true, ready: true },
  merchant: {
    data: null as unknown,
    source: "backend" as "backend" | "fixtures",
  },
  mint: vi.fn(),
  routerPush: vi.fn(),
  session: {
    current: { access_token: "backend-jwt", _id: "member-1" } as {
      access_token: string;
      _id?: string;
    } | null,
  },
  shopLinksAnswer: { current: null as unknown },
  sharedGet: vi.fn(),
}));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("expo-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("expo-router")>();
  const router = { ...actual.router, push: harness.routerPush };
  return { ...actual, router, useRouter: () => router };
});
vi.mock("@mobile/api/affiliateDeeplink", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/api/affiliateDeeplink")>()),
  mintUserTrackingLink: harness.mint,
}));
vi.mock("@mobile/api/sharedClient", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/api/sharedClient")>()),
  getSharedMobileApiClient: async () => ({
    get: harness.sharedGet,
    post: vi.fn(async () => null),
  }),
}));
vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => harness.auth,
}));
vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => harness.session.current,
}));
vi.mock("@mobile/auth/sharedSessionStore", () => ({
  getSharedSessionStore: async () => ({
    getSession: async () => harness.session.current,
  }),
}));
vi.mock("@mobile/navigation/appChrome", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/navigation/appChrome")>()),
  useMarketCompareEnabled: () => false,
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
        data: harness.merchant.data,
        endpoint: "/offer/test",
        error: null,
        retry: vi.fn(),
        source: harness.merchant.source,
        status: "ready" as const,
      };
    }
    if (options.resourceId === "merchantCoupons") {
      return {
        data: [],
        endpoint: "/offer/get-coupon-id/test",
        error: null,
        retry: vi.fn(),
        source: harness.merchant.source,
        status: "empty" as const,
      };
    }
    return {
      data: options.fixtureData,
      endpoint: "/fixture",
      error: null,
      retry: vi.fn(),
      source: harness.merchant.source,
      status: "ready" as const,
    };
  },
}));

import {
  _resetAnalyticsAmbientForTesting,
  registerAnalyticsAdapter,
  unregisterAnalyticsAdapter,
} from "@mobile/analytics/bus";
import {
  peekPendingShopNowIntent,
  resetPendingShopNowIntentForTests,
  setPendingShopNowIntent,
} from "@mobile/auth/shopNowIntent";
import { ToastProvider } from "@mobile/components/Toast";
import {
  _resetConsentCacheForTesting,
  writeGranularConsent,
} from "@mobile/pdpa/cookieConsentStorage";
import { CustomerShopDetailScreen } from "@mobile/screens/CustomerShopDetailScreen";

const OFFER_ID = "68345f00aa11bb22cc33dd44";
const BRAND = "Shopee TH";
const SHOP_LINKS_PATH =
  "/shop-links?source=involve&offer_id=5031&merchant_id=98765";
const MINTED = "https://invl.me/shop-a-minted?aff_sub=user_id%3Amember-1";
const SHOP_A = {
  id: "66a000000000000000000001",
  shop_name: "Mint Home Store",
  marketplace: "shopee",
  country: "TH",
  shop_url: "https://shopee.co.th/minthomestore",
  logo_url: "https://cf.shopee.co.th/file/mint-logo",
};
const SHOP_B = {
  id: "66a000000000000000000002",
  shop_name: "Bangkok Gadgets",
  marketplace: "shopee",
  country: "TH",
  shop_url: "https://shopee.co.th/bkkgadgets",
  logo_url: null,
};

function partnerOffer(fields: Record<string, unknown> = {}) {
  return {
    _id: OFFER_ID,
    categories: "Marketplace",
    commission_store: 5,
    merchant_id: 98765,
    offer_id: 5031,
    offer_name: BRAND,
    source: "involve",
    ...fields,
  };
}

function shopLinkCalls() {
  return harness.sharedGet.mock.calls.filter(([path]) =>
    String(path).startsWith("/shop-links"),
  );
}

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

function shopTree(
  queryClient: QueryClient,
  props: { isXtra?: boolean; xtraShopId?: number } = {},
) {
  return createElement(
    QueryClientProvider,
    { client: queryClient },
    createElement(
      ToastProvider,
      {},
      createElement(CustomerShopDetailScreen, { shopId: OFFER_ID, ...props }),
    ),
  );
}

// The client is returned so a test can rerender the same tree on it with
// shopTree(queryClient, ...): the shop-link cache then outlives one render.
function renderShop(
  designMix: string,
  props: { isXtra?: boolean; xtraShopId?: number } = {},
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  }),
) {
  process.env.EXPO_PUBLIC_DESIGN_MIX = designMix;
  setViewportWidth(390);
  return { ...render(shopTree(queryClient, props)), queryClient };
}

// Registers a PH analytics adapter with product analytics consented and
// returns the mock that records what the adapter receives.
async function recordPhEvents() {
  const capture = vi.fn();
  _resetConsentCacheForTesting();
  _resetAnalyticsAmbientForTesting();
  unregisterAnalyticsAdapter("PH");
  registerAnalyticsAdapter({
    name: "PH",
    track: (event, props) => {
      capture(event, props);
    },
  });
  vi.mocked(globalThis.fetch).mockResolvedValue(
    new Response(JSON.stringify({ recorded: true }), { status: 200 }),
  );
  await writeGranularConsent({ product_analytics: true });
  return capture;
}

beforeEach(() => {
  vi.spyOn(window.location, "assign").mockImplementation(() => {});
  vi.spyOn(window, "open").mockImplementation(() => null);
  // scrollIntoView is not implemented by happy-dom.
  Element.prototype.scrollIntoView = vi.fn();
  harness.auth.isAuthed = true;
  harness.auth.ready = true;
  harness.session.current = { access_token: "backend-jwt", _id: "member-1" };
  harness.merchant.data = partnerOffer();
  harness.merchant.source = "backend";
  harness.shopLinksAnswer.current = { shops: [SHOP_A, SHOP_B] };
  harness.sharedGet.mockReset();
  harness.sharedGet.mockImplementation(async (path: string) =>
    String(path).startsWith("/shop-links")
      ? harness.shopLinksAnswer.current
      : null,
  );
  harness.mint.mockReset();
  harness.mint.mockResolvedValue(MINTED);
  harness.routerPush.mockReset();
  resetPendingShopNowIntentForTests();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(globalThis.fetch).mockImplementation(
    async () => new Response(null, { status: 204 }),
  );
  if (originalXtraFlag === undefined) {
    delete process.env.EXPO_PUBLIC_ENABLE_INVOLVE_XTRA_SHOPS;
  } else {
    process.env.EXPO_PUBLIC_ENABLE_INVOLVE_XTRA_SHOPS = originalXtraFlag;
  }
  unregisterAnalyticsAdapter("PH");
});

afterAll(() => {
  if (originalDesignMix === undefined) {
    delete process.env.EXPO_PUBLIC_DESIGN_MIX;
  } else {
    process.env.EXPO_PUBLIC_DESIGN_MIX = originalDesignMix;
  }
});

describe("#2835 > shop links on the brand page (D15)", () => {
  it("switch off > the server lists no shops > no rail, and Shop Now still mints the home page", async () => {
    harness.shopLinksAnswer.current = { shops: [] };
    renderShop("none");

    await waitFor(() => expect(shopLinkCalls().length).toBeGreaterThan(0));
    expect(
      shopLinkCalls().every(([path]) => path === SHOP_LINKS_PATH),
    ).toBe(true);
    await act(async () => {});

    expect(screen.queryByTestId("shop-links-section")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: `Shop now at ${BRAND}` }));

    await waitFor(() => expect(harness.mint).toHaveBeenCalledTimes(1));
    expect(harness.mint.mock.calls[0]?.[0]).toMatchObject({
      deeplink: "",
      merchantId: 98765,
      offerId: 5031,
      source: "involve",
    });
  });

  it("switch on > the legacy page lists the shops > a tap mints that shop's page and opens the minted link", async () => {
    renderShop("none");

    const tile = await screen.findByRole("button", {
      name: "Shop at Mint Home Store",
    });
    expect(screen.getByText("Shops inside Shopee TH")).toBeTruthy();
    expect(screen.getByText("Bangkok Gadgets")).toBeTruthy();
    await act(async () => {});
    fireEvent.click(tile);

    await waitFor(() =>
      expect(window.location.assign).toHaveBeenCalledWith(MINTED),
    );
    expect(harness.mint).toHaveBeenCalledTimes(1);
    expect(harness.mint.mock.calls[0]?.[0]).toMatchObject({
      deeplink: "https://shopee.co.th/minthomestore",
      merchantId: 98765,
      offerId: 5031,
      requestIdentity: { accessToken: "backend-jwt", accountId: "member-1" },
      source: "involve",
    });
  });

  it("switch on > the brand guide page lists the shops > a tap mints that shop's page", async () => {
    renderShop("guideBrand");

    await screen.findByTestId("guide-brand");
    const tile = await screen.findByRole("button", {
      name: "Shop at Bangkok Gadgets",
    });
    await act(async () => {});
    fireEvent.click(tile);

    await waitFor(() => expect(harness.mint).toHaveBeenCalledTimes(1));
    expect(harness.mint.mock.calls[0]?.[0]).toMatchObject({
      deeplink: "https://shopee.co.th/bkkgadgets",
    });
    await waitFor(() =>
      expect(window.location.assign).toHaveBeenCalledWith(MINTED),
    );
  });

  it("a failed shop mint > Try again mints the same shop page again, never the home page", async () => {
    harness.mint.mockReset();
    harness.mint.mockImplementationOnce(
      async ({ onFallback }: { onFallback?: (reason: string) => void }) => {
        onFallback?.("network_error");
        return null;
      },
    );
    harness.mint.mockResolvedValue(MINTED);
    renderShop("none");

    const tile = await screen.findByRole("button", {
      name: "Shop at Mint Home Store",
    });
    await act(async () => {});
    fireEvent.click(tile);

    const retry = await screen.findByRole("button", { name: "Try again" });
    await act(async () => {});
    fireEvent.click(retry);

    await waitFor(() => expect(harness.mint).toHaveBeenCalledTimes(2));
    expect(
      harness.mint.mock.calls.map(
        ([args]) => (args as { deeplink: string }).deeplink,
      ),
    ).toEqual([
      "https://shopee.co.th/minthomestore",
      "https://shopee.co.th/minthomestore",
    ]);
    await waitFor(() =>
      expect(window.location.assign).toHaveBeenCalledWith(MINTED),
    );
  });

  it("signed out > a tap sends the member to sign-in, mints nothing and leaves no Shop Now to resume", async () => {
    harness.auth.isAuthed = false;
    harness.session.current = null;
    setPendingShopNowIntent(OFFER_ID);
    const capture = await recordPhEvents();
    renderShop("none");

    const tile = await screen.findByRole("button", {
      name: "Shop at Mint Home Store",
    });
    await act(async () => {});
    fireEvent.click(tile);

    await waitFor(() =>
      expect(
        capture.mock.calls.some(
          ([event, props]) =>
            event === "cashback_activation_abandoned" &&
            (props as { last_stage?: string }).last_stage === "login_required",
        ),
      ).toBe(true),
    );
    expect(harness.routerPush).toHaveBeenCalledWith(
      `/login?callbackUrl=${encodeURIComponent(`/shop/${OFFER_ID}`)}`,
    );
    expect(harness.mint).not.toHaveBeenCalled();
    expect(peekPendingShopNowIntent(OFFER_ID)).toBeNull();
  });

  it("a tap files cashback_activation_started with the shop's name and host, not its path", async () => {
    const capture = await recordPhEvents();
    renderShop("none");

    const tile = await screen.findByRole("button", {
      name: "Shop at Mint Home Store",
    });
    await act(async () => {});
    fireEvent.click(tile);

    await waitFor(() =>
      expect(
        capture.mock.calls.some(
          ([event]) => event === "cashback_activation_started",
        ),
      ).toBe(true),
    );
    const started = capture.mock.calls.find(
      ([event]) => event === "cashback_activation_started",
    );
    expect(started?.[1]).toMatchObject({
      brand_id: OFFER_ID,
      destination_host: "shopee.co.th",
      destination_kind: "shop",
      inventory_kind: "offer",
      offer_id: "5031",
      shop_name: "Mint Home Store",
      source_section: "shop_detail_shop_link",
    });
    expect(JSON.stringify(started?.[1])).not.toContain("minthomestore");
  });

  it.each([
    ["a manual offer", { source: "manual" }],
    [
      "an offer without partner ids",
      { merchant_id: undefined, offer_id: undefined },
    ],
    ["a zero offer id", { offer_id: 0 }],
    ["a zero merchant id", { merchant_id: 0 }],
    ["a fractional offer id", { offer_id: 5031.5 }],
  ])("%s > no GET /shop-links and no rail", async (_name, fields) => {
    harness.merchant.data = partnerOffer(fields);
    renderShop("none");

    await screen.findAllByText(BRAND);
    await act(async () => {});
    await act(async () => {});

    expect(shopLinkCalls()).toEqual([]);
    expect(screen.queryByTestId("shop-links-section")).toBeNull();
  });

  it("a page from the fixtures, not the server > no GET /shop-links", async () => {
    harness.merchant.source = "fixtures";
    renderShop("none");

    await screen.findAllByText(BRAND);
    await act(async () => {});
    await act(async () => {});

    expect(shopLinkCalls()).toEqual([]);
    expect(screen.queryByTestId("shop-links-section")).toBeNull();
  });

  it("an Xtra shop page (Xtra flag on) > no GET /shop-links", async () => {
    process.env.EXPO_PUBLIC_ENABLE_INVOLVE_XTRA_SHOPS = "1";
    renderShop("none", { isXtra: true, xtraShopId: 77 });

    await screen.findAllByText(BRAND);
    await act(async () => {});
    await act(async () => {});

    expect(shopLinkCalls()).toEqual([]);
  });

  it("a second tap while a shop mint is in flight > mints once and opens once", async () => {
    const capture = await recordPhEvents();
    let release: (link: string | null) => void = () => {};
    harness.mint.mockReset();
    harness.mint.mockImplementation(
      () =>
        new Promise<string | null>((resolve) => {
          release = resolve;
        }),
    );
    renderShop("none");

    const first = await screen.findByRole("button", {
      name: "Shop at Mint Home Store",
    });
    const second = screen.getByRole("button", {
      name: "Shop at Bangkok Gadgets",
    });
    await act(async () => {});
    fireEvent.click(first);
    fireEvent.click(first);
    fireEvent.click(second);
    await act(async () => {});
    await waitFor(() =>
      expect(
        capture.mock.calls.filter(
          ([event]) => event === "cashback_activation_started",
        ),
      ).toHaveLength(1),
    );

    expect(harness.mint).toHaveBeenCalledTimes(1);
    expect(harness.mint.mock.calls[0]?.[0]).toMatchObject({
      deeplink: "https://shopee.co.th/minthomestore",
    });
    await act(async () => {
      release(MINTED);
    });
    await waitFor(() =>
      expect(window.location.assign).toHaveBeenCalledWith(MINTED),
    );
    expect(window.location.assign).toHaveBeenCalledTimes(1);
    expect(
      capture.mock.calls.filter(
        ([event]) => event === "cashback_activation_started",
      ),
    ).toHaveLength(1);
  });

  it("an Xtra page on the same client as a live page > shows no shop links", async () => {
    const { queryClient, rerender } = renderShop("none");
    await screen.findByRole("button", { name: "Shop at Mint Home Store" });

    process.env.EXPO_PUBLIC_ENABLE_INVOLVE_XTRA_SHOPS = "1";
    rerender(shopTree(queryClient, { isXtra: true, xtraShopId: 77 }));
    await act(async () => {});

    expect(screen.queryByTestId("shop-links-section")).toBeNull();
  });

  it.each([
    [
      "only the offer id",
      { offer_id: 6000 },
      "/shop-links?source=involve&offer_id=6000&merchant_id=98765",
    ],
    [
      "only the merchant id",
      { merchant_id: 12345 },
      "/shop-links?source=involve&offer_id=5031&merchant_id=12345",
    ],
    [
      "only the network",
      { source: "accesstrade" },
      "/shop-links?source=accesstrade&offer_id=5031&merchant_id=98765",
    ],
  ])(
    "%s changes on the same client > that programme's shop links are read",
    async (_name, fields, path) => {
      const { queryClient, rerender } = renderShop("none");
      await screen.findByRole("button", { name: "Shop at Mint Home Store" });

      harness.merchant.data = partnerOffer(fields);
      rerender(shopTree(queryClient));

      await waitFor(() =>
        expect(shopLinkCalls().map(([called]) => called)).toContain(path),
      );
    },
  );

  it("a tap after the account changed > mints nothing and opens nothing", async () => {
    const { queryClient, rerender } = renderShop("none");
    await screen.findByRole("button", { name: "Shop at Mint Home Store" });
    await act(async () => {});

    harness.session.current = { access_token: "other-jwt", _id: "member-2" };
    rerender(shopTree(queryClient));
    await act(async () => {});
    fireEvent.click(
      screen.getByRole("button", { name: "Shop at Mint Home Store" }),
    );
    await act(async () => {});

    expect(harness.mint).not.toHaveBeenCalled();
    expect(window.location.assign).not.toHaveBeenCalled();
  });

  it("a shop tap before the sign-in state is known > waits: no mint, no sign-in redirect, no activation event", async () => {
    harness.auth.ready = false;
    const capture = await recordPhEvents();
    renderShop("none");

    const tile = await screen.findByRole("button", {
      name: "Shop at Mint Home Store",
    });
    await act(async () => {});
    fireEvent.click(tile);
    await act(async () => {});

    expect(harness.mint).not.toHaveBeenCalled();
    expect(harness.routerPush).not.toHaveBeenCalled();
    expect(
      capture.mock.calls.some(
        ([event]) => event === "cashback_activation_started",
      ),
    ).toBe(false);
  });

  it("an AccessTrade programme > reads and mints its shop links on its own network", async () => {
    harness.merchant.data = partnerOffer({ source: "accesstrade" });
    renderShop("none");

    const tile = await screen.findByRole("button", {
      name: "Shop at Mint Home Store",
    });
    expect(shopLinkCalls().map(([path]) => path)).toEqual([
      "/shop-links?source=accesstrade&offer_id=5031&merchant_id=98765",
    ]);
    await act(async () => {});
    fireEvent.click(tile);

    await waitFor(() => expect(harness.mint).toHaveBeenCalledTimes(1));
    expect(harness.mint.mock.calls[0]?.[0]).toMatchObject({
      deeplink: "https://shopee.co.th/minthomestore",
      source: "accesstrade",
    });
  });
});
