import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppState, Linking } from "react-native";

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

const couponRedirectMocks = vi.hoisted(() => ({
  auth: { isAuthed: true, ready: true },
  activateManualTrackingLink: vi.fn(),
  mintUserTrackingLink: vi.fn(),
  registerXtraClick: vi.fn(),
  routerPush: vi.fn(),
  session: {
    current: { access_token: "backend-jwt" } as {
      access_token: string;
      _id?: string;
    } | null,
  },
}));

// CustomerShopDetailScreen reaches i18n/LocaleProvider (via useCopy/AccountPageShell-free
// path it still uses tc()), which touches expo-localization (-> expo-modules-core) and the
// native `expo` global that does not exist under happy-dom. Device locale is not under test,
// so mock the module at the seam — the same pattern the wallet/auth/profile render tests use.
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("expo-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("expo-router")>();
  const router = {
    ...actual.router,
    push: couponRedirectMocks.routerPush,
  };
  return {
    ...actual,
    router,
    useRouter: () => router,
  };
});

// #1398 — the mint wall's "Review Terms now" asks the legal gate to present via
// a module channel. Spy on that seam while keeping the rest of the module real
// (the API client imports `requestLegalAcceptanceRecheck` from it).
const legalPromptMocks = vi.hoisted(() => ({
  requestLegalAcceptancePrompt: vi.fn(),
}));
vi.mock("@mobile/legal/legalAcceptanceRecheck", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@mobile/legal/legalAcceptanceRecheck")
    >();
  return {
    ...actual,
    requestLegalAcceptancePrompt: legalPromptMocks.requestLegalAcceptancePrompt,
  };
});

// Keep the real pure helpers; mock only the network-bound mint/registration.
vi.mock("@mobile/api/affiliateDeeplink", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@mobile/api/affiliateDeeplink")>();
  return {
    ...actual,
    activateManualTrackingLink: couponRedirectMocks.activateManualTrackingLink,
    mintUserTrackingLink: couponRedirectMocks.mintUserTrackingLink,
    registerXtraClick: couponRedirectMocks.registerXtraClick,
  };
});

// Fail-closed mint failures must reach error tracking (restored after 3707904).
// Spy on the seam while keeping every other observability export real so
// AppProviders' initObservability etc. still resolve.
const captureHandledException = vi.hoisted(() => vi.fn());
vi.mock("@mobile/observability/client", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@mobile/observability/client")>();
  return {
    ...actual,
    captureHandledException,
  };
});

vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => couponRedirectMocks.auth,
}));

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => couponRedirectMocks.session.current,
}));

vi.mock("@mobile/auth/sharedSessionStore", () => ({
  getSharedSessionStore: async () => ({
    getSession: async () => couponRedirectMocks.session.current,
  }),
}));

// The referral card draws only while the admin bonus switch is on (#3101);
// this harness reads the offer as on at the parity fixture's 10%, so the card
// and its place on the page stay under test. The off state lives in
// referral-bonus-switch.render.test.tsx.
vi.mock("@mobile/api/referralProgramme", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/api/referralProgramme")>()),
  useReferralProgramme: () => ({ bonusEnabled: true, copy: { en: {}, th: {} }, percent: 10 }),
}));

const merchantResourceState = vi.hoisted(() => ({
  data: null as unknown,
  status: "ready" as "ready" | "loading" | "empty" | "error" | "offline",
  source: "fixtures" as "fixtures" | "backend",
}));

const couponResourceState = vi.hoisted(() => ({
  data: null as unknown,
  status: "empty" as "ready" | "loading" | "empty" | "error" | "offline",
  source: "fixtures" as "fixtures" | "backend",
}));

// Market chrome is compiled hidden in this harness, so the GoGoCompare card is
// invisible to every test above. The placement block below flips this on.
const compareState = vi.hoisted(() => ({ live: false }));
vi.mock("@mobile/navigation/appChrome", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@mobile/navigation/appChrome")>();
  return {
    ...actual,
    useMarketCompareEnabled: () => compareState.live,
  };
});

vi.mock("@mobile/account/customerAccountResource", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@mobile/account/customerAccountResource")
    >();
  return {
    ...actual,
    useCustomerAccountResource: (options: {
      resourceId: string;
      fixtureData: unknown;
    }) => {
      if (options.resourceId === "merchant") {
        return {
          data: merchantResourceState.data ?? options.fixtureData,
          endpoint: "/offer/test",
          error: null,
          retry: vi.fn(),
          source: merchantResourceState.source,
          status: merchantResourceState.status,
        };
      }
      if (options.resourceId === "policyCategory") {
        return {
          data: options.fixtureData,
          endpoint: "/policy/test",
          error: null,
          retry: vi.fn(),
          source: merchantResourceState.source,
          status: "ready" as const,
        };
      }
      if (options.resourceId === "merchantCoupons") {
        return {
          data: couponResourceState.data,
          endpoint: "/offer/get-coupon-id/test",
          error:
            couponResourceState.status === "error"
              ? new Error("coupon request failed")
              : null,
          retry: vi.fn(),
          source: couponResourceState.source,
          status: couponResourceState.status,
        };
      }
      if (options.resourceId === "brandCatalog") {
        return {
          data: options.fixtureData,
          endpoint: "/offer/catalog",
          error: null,
          retry: vi.fn(),
          source: merchantResourceState.source,
          status: "ready" as const,
        };
      }
      return {
        data: options.fixtureData,
        endpoint: "/fixture",
        error: null,
        retry: vi.fn(),
        source: merchantResourceState.source,
        status: "ready" as const,
      };
    },
  };
});

import {
  _resetAnalyticsAmbientForTesting,
  registerAnalyticsAdapter,
  unregisterAnalyticsAdapter,
} from "@mobile/analytics/bus";
import { ToastProvider } from "@mobile/components/Toast";
import { ShopCouponDeals } from "@mobile/components/shop/ShopCouponDeals";
import {
  peekPendingShopNowIntent,
  resetPendingShopNowIntentForTests,
  setPendingShopNowIntent,
} from "@mobile/auth/shopNowIntent";
import { getMobileEnv } from "@mobile/config/env";
import { haptics } from "@mobile/lib/haptics";
import {
  writeGranularConsent,
  _resetConsentCacheForTesting,
} from "@mobile/pdpa/cookieConsentStorage";
import { CustomerShopDetailScreen } from "@mobile/screens/CustomerShopDetailScreen";
import { lightColors } from "@mobile/theme/colorPalettes";
import {
  getWebMcpSession,
  resetWebMcpSessionForTests,
} from "@mobile/webmcp/session";
import { executeSiteTool } from "@mobile/webmcp/tools";

// Wave B (B4 — discovery cluster) per-screen UX adoption for the merchant/SHOP DETAIL
// screen. RENDER suite: it MOUNTS the screen (react-native -> react-native-web, happy-dom)
// to prove the page still renders after the additive changes, AND reads the screen source
// to assert a behavior/source signal for each applied Wave A foundation.
//
// Unlike the home/discovery/category screens (which the B4 NOTE flagged as backed by
// SYNCHRONOUS in-memory parity consts — no resource, so skeleton/real-refresh didn't apply),
// THIS screen is backed by useCustomerAccountResource — an ASYNC resource with a real
// `/offer/${merchantId}` backend endpoint + a `retry` refetch, exactly like the sibling B3
// wallet screen. So pull-to-refresh + a loading skeleton DO apply here and are adopted,
// mirroring CustomerWalletScreen:
//   - RefreshControl on the main ScrollView, wired to merchantResource.retry.
//   - loadingSkeleton passed to the shared CustomerAccountResourceState guard.
// Plus screen-local fixes: a toast + success haptic on the referral "Share" action
// (REUSING the existing translated "Copied to clipboard" string -> walletTransactionsCopied
// catalog key -> Thai, so no new copy), a hitSlop on the sub-44px icon+text share button,
// and numberOfLines Thai-truncation guards on overflow-prone titles.
// KeyboardAwareScreen is skipped: the screen has no text inputs.
const shopSource = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../screens/CustomerShopDetailScreen.tsx",
  ),
  "utf8",
);
const shopShareSource = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../screens/customerShopDetail/useShopShare.tsx",
  ),
  "utf8",
);

// Mount inside QueryClientProvider (useCustomerAccountResource calls useQuery
// unconditionally; default account data source is "fixtures" so the resource resolves to
// "ready" and the screen renders its content) AND ToastProvider (the referral Share action
// consumes useToast(), which throws without a provider — same as the offers render test).
/**
 * #1405 — the web click-out no longer goes through `Linking.openURL`.
 *
 * On web that is react-native-web's `window.open(url, target, 'noopener')`, and
 * iOS Safari blocks it because the awaited server mint consumes the tap's
 * transient activation. `window.open` signals a block by returning null rather
 * than throwing, so `openURL` RESOLVED and every blocked member was recorded as
 * a successful `affiliate_link_opened`. The screen now navigates THIS tab via
 * `location.assign`, which needs no activation at all.
 *
 * So every `vi.spyOn(Linking, "openURL")` seam below became this spy. The old
 * expectation ("openURL was called with the minted link") was not wrong about
 * intent, it was wrong about what it proved on web: it passed for a member who
 * never left the page. Asserting the navigation itself is what the fix pins.
 */
function createNavigationSpy() {
  return vi.spyOn(window.location, "assign").mockImplementation(() => {});
}
let webNavigation: ReturnType<typeof createNavigationSpy> | null = null;
let windowOpen: ReturnType<typeof createWindowOpenSpy> | null = null;

function createWindowOpenSpy() {
  return vi.spyOn(window, "open").mockImplementation(() => null);
}

function webNavigationSpy() {
  if (!webNavigation) throw new Error("navigation spy not installed");
  return webNavigation;
}

function renderScreen(props: { isXtra?: boolean; xtraShopId?: number } = {}) {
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
        createElement(CustomerShopDetailScreen, props),
      ),
    ),
  );
}

describe("CustomerShopDetailScreen (render)", () => {
  beforeEach(() => {
    platformState.OS = "web";
    vi.restoreAllMocks();
    // Installed for EVERY test, not just the ones that assert on it: without a
    // stub a real happy-dom top-level navigation would fire mid-suite. The
    // window.open stub is the anti-regression lock — nothing on this path may
    // reintroduce a popup.
    webNavigation = createNavigationSpy();
    windowOpen = createWindowOpenSpy();
    couponRedirectMocks.auth.isAuthed = true;
    couponRedirectMocks.auth.ready = true;
    couponRedirectMocks.session.current = { access_token: "backend-jwt" };
    captureHandledException.mockReset();
    couponRedirectMocks.activateManualTrackingLink.mockReset();
    couponRedirectMocks.activateManualTrackingLink.mockResolvedValue(
      "https://invl.me/manual?aff_sub=user_id%3Aabc",
    );
    couponRedirectMocks.mintUserTrackingLink.mockReset();
    couponRedirectMocks.registerXtraClick.mockReset();
    couponRedirectMocks.registerXtraClick.mockResolvedValue(
      "https://invl.me/aff_m/shopee-xtra?aff_sub=user_id%3A6a49f3e6ce2e0da81d6dc375",
    );
    couponRedirectMocks.mintUserTrackingLink.mockResolvedValue(
      "https://attributed.example/user-coupon-link",
    );
    couponRedirectMocks.routerPush.mockReset();
    resetPendingShopNowIntentForTests();
    merchantResourceState.data = null;
    merchantResourceState.status = "ready";
    merchantResourceState.source = "fixtures";
    couponResourceState.data = null;
    couponResourceState.status = "empty";
    couponResourceState.source = "fixtures";
  });

  it("mounts the shop detail page without throwing inside the providers", () => {
    expect(() => renderScreen()).not.toThrow();
  });

  it("renders core merchant content (brand, cashback, tracking, referral)", () => {
    renderScreen();
    // Brand appears in the hero summary card.
    expect(screen.getAllByText("Grocery Galaxy").length).toBeGreaterThan(0);
    // A few stable section strings prove the body mounted.
    expect(screen.getByText("Cashback Tracking Period")).toBeTruthy();
    expect(screen.getByText("10% Cashback Bonus")).toBeTruthy();
  });

  it("#465 > keeps the per-type breakdown for a multi-type offer (fixture)", () => {
    // The Grocery Galaxy fixture carries per-type rows (Groceries / Lifestyle) and
    // is not "all product types", so the summary + rate rows render as before.
    renderScreen();
    expect(screen.getByText("Groceries")).toBeTruthy();
    expect(screen.getByText("Lifestyle")).toBeTruthy();
  });

  it("#465 > hides the per-type rate breakdown for an 'all product types' offer", () => {
    merchantResourceState.data = {
      _id: "6a49f3e6ce2e0da81d6dc999",
      offer_name: "Shopee Affiliate Program",
      offer_name_display: "Shopee",
      categories: "Marketplace",
      commissions: [{ Commission: "0.29%" }],
      all_product_types: true,
      product_type: [
        { name: "Phones", pay_in: "cashback", commission_info: "0.29" },
      ],
      tracking_link: "https://tracking.example/shopee",
    };
    merchantResourceState.source = "backend";

    renderScreen();

    // The rail still mounts (headline brand shows)…
    expect(screen.getAllByText("Shopee").length).toBeGreaterThan(0);
    // …but the redundant "Cashback starting from … up to …" summary is gone.
    expect(
      screen.queryByText((content) =>
        content.startsWith("Cashback starting from"),
      ),
    ).toBeNull();
  });

  // #3129 — founder decision (2026-10-03), option A: fixed-amount rows are
  // listed as plain amounts, the headline is the highest amount when no % row
  // exists, and there is no "Cashback starting from 0% up to 0%" line.
  it("#3129 > lists fixed-amount rows as plain amounts with no '0%' range", () => {
    merchantResourceState.data = {
      _id: "6a49f3e6ce2e0da81d6dc4819",
      offer_name: "Express VPN",
      categories: "Software",
      currency: "USD",
      commission_store: 0,
      commissions: [{ Commission: "USD 9.10" }, { Commission: "USD 25.20" }],
      all_product_types: false,
      product_type: [
        {
          name: "1-month plan",
          pay_in: "cash",
          amount: 6.37,
          currency: "USD",
        },
        {
          name: "6-month plan",
          pay_in: "cash",
          amount: 17.64,
          currency: "USD",
        },
      ],
      tracking_link: "https://tracking.example/expressvpn",
    };
    merchantResourceState.source = "backend";

    renderScreen();

    const list = screen.getByTestId("shop-detail-product-rate-list");
    expect(within(list).getByText("1-month plan")).toBeTruthy();
    expect(within(list).getByText("USD 6.37")).toBeTruthy();
    expect(within(list).getByText("6-month plan")).toBeTruthy();
    expect(within(list).getByText("USD 17.64")).toBeTruthy();
    // The headline outside the list is the highest amount, never "0%".
    expect(screen.getAllByText("USD 17.64").length).toBeGreaterThan(1);
    expect(screen.queryByText(/USD [\d.]+%/)).toBeNull();
    expect(
      screen.queryByText((content) =>
        content.startsWith("Cashback starting from"),
      ),
    ).toBeNull();
  });

  it("renders live-mapped brand name in the hero summary card", () => {
    merchantResourceState.data = {
      _id: "6a49f3e6ce2e0da81d6dc375",
      offer_name: "Shopee Affiliate Program",
      offer_name_display: "Shopee",
      categories: "Marketplace",
      // #3129 — the member rate is shown; the partner's own 2.89% never is.
      commission_store: 2.02,
      commissions: [{ Commission: "2.89%" }],
      logo: "https://media-staging.gogocash.co/brands/shopee-logo.png",
      tracking_link: "https://tracking.example/shopee",
    };
    merchantResourceState.source = "backend";

    renderScreen();

    expect(screen.getAllByText("Shopee").length).toBeGreaterThan(0);
    expect(screen.getAllByText("2.02%").length).toBeGreaterThan(0);
    expect(screen.queryByText("2.89%")).toBeNull();
    expect(screen.getByTestId("shop-detail-brand-name")).toBeTruthy();
    // The logo circle is desktop-only since 2026-07-10 — on the mobile layout
    // this test renders, the banner above the pill carries the brand instead.
    expect(screen.queryByTestId("shop-detail-brand-logo")).toBeNull();
    expect(screen.queryByTestId("shop-detail-brand-logo-fallback")).toBeNull();
    expect(screen.queryByText("Grocery Galaxy")).toBeNull();
  });

  // #2840 — a live shop with no name (AccessTrade offer 520 sends no
  // offer_name at all) used to open the demo shop "Grocery Galaxy" with 26.5%
  // cashback, and a live shop with no cover showed the demo watch photo.
  it("#2840 > a live shop with no name shows a neutral name, never the demo shop", () => {
    merchantResourceState.data = {
      _id: "6a49f3e6ce2e0da81d6dc520",
      categories: "Marketplace",
      // #3129 — the member rate is shown; the partner's own 3% never is.
      commission_store: 2.1,
      commissions: [{ Commission: "3%" }],
      tracking_link: "https://tracking.example/520",
    };
    merchantResourceState.source = "backend";

    renderScreen();

    expect(screen.getAllByText("Unnamed shop").length).toBeGreaterThan(0);
    expect(screen.getAllByText("2.1%").length).toBeGreaterThan(0);
    expect(screen.queryByText("3%")).toBeNull();
    expect(screen.queryByText("Grocery Galaxy")).toBeNull();
    expect(screen.queryByText("26.5%")).toBeNull();
  });

  it("#2840 > a live shop with no cover shows a neutral placeholder, not the demo cover", () => {
    merchantResourceState.data = {
      _id: "6a49f3e6ce2e0da81d6dc521",
      offer_name: "Coverless Merchant",
      categories: "Marketplace",
      commissions: [{ Commission: "2%" }],
      tracking_link: "https://tracking.example/coverless",
    };
    merchantResourceState.source = "backend";

    renderScreen();

    expect(screen.getByTestId("shop-detail-hero-placeholder")).toBeTruthy();
    expect(
      screen.queryByLabelText("Coverless Merchant promotion banner"),
    ).toBeNull();
  });

  it("#2840 > a backend answer that is not a shop shows the empty state, not the demo shop", () => {
    merchantResourceState.data = { message: "not an offer" };
    merchantResourceState.source = "backend";

    renderScreen();

    expect(screen.getByText("No merchant details yet")).toBeTruthy();
    expect(screen.queryByText("Grocery Galaxy")).toBeNull();
    expect(screen.queryByText("26.5%")).toBeNull();
  });

  it("updates the browser tab title from the resolved merchant without a reload", async () => {
    const homeTitle = "GoGoCash — Earn Cashback on Every Spend";
    document.title = homeTitle;
    merchantResourceState.data = {
      _id: "6a49f3e6ce2e0da81d6dc375",
      offer_name: "Shopee Affiliate Program",
      offer_name_display: "Shopee",
      categories: "Marketplace",
      // #3129 — the title carries the member rate, never the partner's 0.42%.
      commission_store: 0.29,
      commissions: [{ Commission: "0.42%" }],
      tracking_link: "https://tracking.example/shopee",
    };
    merchantResourceState.source = "backend";

    const view = renderScreen();

    await waitFor(() => {
      expect(document.title).toBe("Shopee — Cashback up to 0.29%");
    });

    view.unmount();
    expect(document.title).toBe(homeTitle);
  });

  it("renders the active GoDaddy code-less coupon without a fake code or copy action", () => {
    merchantResourceState.data = {
      _id: "6a5647ed535424c5c9370c0a",
      offer_name: "GoDaddy - CPS",
      offer_name_display: "GoDaddy",
      categories: "Digital Services",
      commissions: [{ Commission: "5%" }],
      tracking_link: "https://tracking.example/godaddy",
    };
    merchantResourceState.source = "backend";
    couponResourceState.data = [
      {
        _id: "6a564de4535424c5c9370c0e",
        name: "Love U",
        description: "10% off eligible orders",
        code: "",
        discount: 10,
        discount_type: "cash",
        discount_currency: "THB",
        code_enabled: false,
        link_available: true,
        eligibility: "members",
        min_spend: "100",
        min_spend_currency: "THB",
        max_cap: 500,
        max_cap_enabled: true,
        max_cap_currency: "THB",
        one_time_use_enabled: false,
        usage_per_user: 3,
        quantity: 40,
        remaining_quantity: 4,
        terms_and_conditions: "Valid for members only.",
        start_date: "2026-07-10",
        start_time: "09:30",
        end_date: "2026-07-22",
        end_time: "22:15",
      },
    ];
    couponResourceState.status = "ready";
    couponResourceState.source = "backend";

    renderScreen();

    expect(screen.getByText("Love U")).toBeTruthy();
    // Owner pick, 2026-09-05: the saving is one band, the conditions one line,
    // and the window always reads "Now to <end date>" — the old per-field
    // "Minimum spend" / "Valid from" / "Valid until" stack is gone.
    expect(screen.getByTestId("coupon-headline").textContent).toBe(
      "THB 10 off, up to THB 500",
    );
    // This fixture allows three uses each, which now reads on the line.
    expect(screen.getByTestId("coupon-conditions").textContent).toBe(
      "members · 3 uses per person · Min spend THB 100",
    );
    expect(screen.getByTestId("coupon-quantity").textContent).toBe(
      "Limited for first 40 persons only!",
    );
    expect(screen.getByTestId("coupon-period").textContent).toBe(
      "Now to 22 Jul 2026",
    );
    expect(screen.queryByText("Minimum spend THB 100")).toBeNull();
    expect(screen.queryByText("Valid from 2026-07-10 09:30")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Copy code/ })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Get code now! Love U" }),
    ).toBeTruthy();
    const termsButton = screen.getByRole("button", {
      name: "Read terms & conditions for Love U",
    });
    expect(termsButton).toBeTruthy();
    expect(screen.queryByText("Valid for members only.")).toBeNull();
    fireEvent.click(termsButton);
    expect(screen.getByText("Valid for members only.")).toBeTruthy();
    // The old per-field stack is folded into the band, the conditions line and
    // the quantity line, all asserted above.
    expect(screen.queryByText("Eligibility members")).toBeNull();
    expect(screen.queryByText("Maximum discount THB 500")).toBeNull();
    expect(screen.queryByText("4 remaining")).toBeNull();
    expect(screen.queryByText("No deals available right now")).toBeNull();
  });

  // #3130 — the public coupon read says only `link_available`; the Use button
  // asks the signed-in mint for a member-tagged general link.
  it("mints a member-tagged general link for a no-code coupon with link_available", async () => {
    merchantResourceState.data = {
      _id: "merchant-link-only",
      merchant_id: 7339,
      offer_name: "Link Merchant",
      offer_id: 339,
    };
    merchantResourceState.source = "backend";
    couponResourceState.data = [
      {
        _id: "coupon-link-only",
        name: "Link-only deal",
        code_enabled: false,
        link_available: true,
        start_date: "2026-07-01",
        end_date: "2026-07-31",
      },
    ];
    couponResourceState.status = "ready";
    couponResourceState.source = "backend";
    const openUrl = webNavigationSpy();

    renderScreen();
    fireEvent.click(
      screen.getByRole("button", { name: "Get code now! Link-only deal" }),
    );

    expect(couponRedirectMocks.mintUserTrackingLink).toHaveBeenCalledWith(
      expect.objectContaining({
        apiUrl: getMobileEnv().apiUrl,
        deeplink: "",
        merchantId: 7339,
        offerId: 339,
      }),
    );
    expect(
      couponRedirectMocks.mintUserTrackingLink.mock.calls[0]?.[0],
    ).not.toHaveProperty("accessToken");
    expect(
      screen.getByRole("alert", { name: "Moving to Link Merchant" }),
    ).toBeTruthy();

    // New flow: the redirect fires automatically the moment the mint resolves —
    // no "Tap here" needed — and opens the attributed (minted) link.
    await waitFor(() => {
      expect(openUrl).toHaveBeenCalledWith(
        "https://attributed.example/user-coupon-link",
      );
    });
    expect(openUrl).toHaveBeenCalledTimes(1);
  });

  // #3130 — an older API still sends the raw partner link as `destination_url`
  // (and `tracking_link` on the offer). Neither is ever minted against or
  // opened: the coupon only asks for a general member-tagged mint.
  it("requests a general mint when an older API still sends a coupon destination_url", () => {
    merchantResourceState.data = {
      _id: "merchant-catalog-coupon",
      merchant_id: 7339,
      offer_name: "Catalog Coupon Merchant",
      offer_id: 339,
      tracking_link: "https://invl.me/campaign/339",
    };
    merchantResourceState.source = "backend";
    couponResourceState.data = [
      {
        _id: "coupon-catalog-link",
        name: "Catalog link deal",
        code_enabled: false,
        destination_url: "https://invl.me/campaign/339?coupon=1",
      },
    ];
    couponResourceState.status = "ready";
    couponResourceState.source = "backend";
    webNavigationSpy();

    renderScreen();
    fireEvent.click(
      screen.getByRole("button", { name: "Get code now! Catalog link deal" }),
    );

    expect(couponRedirectMocks.mintUserTrackingLink).toHaveBeenCalledWith(
      expect.objectContaining({
        deeplink: "",
        merchantId: 7339,
        offerId: 339,
      }),
    );
  });

  it("manual offer Shop Now uses the pre-minted activation path and never sends synthetic ids to Involve mint", async () => {
    merchantResourceState.data = {
      _id: "manual-lazada",
      merchant_id: 116955730846111,
      offer_name: "Lazada - CPS",
      offer_id: 116955730846111,
      source: "manual",
      tracking_link: "https://invl.me/manual-lazada",
    };
    merchantResourceState.source = "backend";
    const openUrl = webNavigationSpy();

    renderScreen();
    fireEvent.click(
      screen.getByRole("button", { name: "Shop now at Lazada - CPS" }),
    );

    expect(couponRedirectMocks.activateManualTrackingLink).toHaveBeenCalledWith(
      expect.objectContaining({
        apiUrl: getMobileEnv().apiUrl,
        offerId: 116955730846111,
      }),
    );
    expect(couponRedirectMocks.mintUserTrackingLink).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(openUrl).toHaveBeenCalledWith(
        "https://invl.me/manual?aff_sub=user_id%3Aabc",
      );
    });
  });

  it("manual offer without a public tracking link still never enters the provider mint path", () => {
    merchantResourceState.data = {
      _id: "manual-missing-link",
      merchant_id: 116955730846111,
      offer_name: "Manual Merchant",
      offer_id: 116955730846111,
      source: "manual",
    };
    merchantResourceState.source = "backend";
    couponRedirectMocks.activateManualTrackingLink.mockResolvedValueOnce(null);

    renderScreen();
    fireEvent.click(
      screen.getByRole("button", { name: "Shop now at Manual Merchant" }),
    );

    expect(couponRedirectMocks.activateManualTrackingLink).toHaveBeenCalledWith(
      expect.objectContaining({ offerId: 116955730846111 }),
    );
    expect(couponRedirectMocks.mintUserTrackingLink).not.toHaveBeenCalled();
  });

  it("manual offer ignores a spoofed Xtra route marker and still uses manual activation", () => {
    merchantResourceState.data = {
      _id: "manual-spoofed-xtra",
      merchant_id: 116955730846111,
      offer_name: "Manual Merchant",
      offer_id: 116955730846111,
      source: "manual",
      tracking_link: "https://invl.me/manual-link",
    };
    merchantResourceState.source = "backend";

    renderScreen({ isXtra: true, xtraShopId: 2422275 });
    fireEvent.click(
      screen.getByRole("button", { name: "Shop now at Manual Merchant" }),
    );

    expect(couponRedirectMocks.activateManualTrackingLink).toHaveBeenCalledWith(
      expect.objectContaining({ offerId: 116955730846111 }),
    );
    expect(couponRedirectMocks.registerXtraClick).not.toHaveBeenCalled();
    expect(couponRedirectMocks.mintUserTrackingLink).not.toHaveBeenCalled();
  });

  it("fails closed when Shop Now minting fails and exposes no unattributed continue", async () => {
    couponRedirectMocks.mintUserTrackingLink.mockResolvedValue(null);
    merchantResourceState.data = {
      _id: "merchant-shop-now-fallback",
      merchant_id: 7339,
      offer_name: "Fallback Merchant",
      offer_id: 339,
      tracking_link: "https://merchant.example/general-tracked",
    };
    merchantResourceState.source = "backend";
    const openUrl = webNavigationSpy();

    renderScreen();
    fireEvent.click(
      screen.getByRole("button", { name: "Shop now at Fallback Merchant" }),
    );

    expect(couponRedirectMocks.mintUserTrackingLink).toHaveBeenCalledWith(
      expect.objectContaining({
        apiUrl: getMobileEnv().apiUrl,
        deeplink: "",
        merchantId: 7339,
        offerId: 339,
      }),
    );
    expect(
      couponRedirectMocks.mintUserTrackingLink.mock.calls[0]?.[0],
    ).not.toHaveProperty("accessToken");
    await screen.findByText("Cashback tracking unavailable");
    expect(openUrl).not.toHaveBeenCalled();
    expect(
      screen.getByText(
        "Cashback tracking could not be activated. Stay on GoGoCash and try again later.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("Continue without cashback")).toBeNull();
    expect(screen.queryByText("Search on Google")).toBeNull();
  });

  it("Shop Now > mint fail with no merchant URL > keeps the cashback CTA fail-closed", async () => {
    couponRedirectMocks.mintUserTrackingLink.mockResolvedValue(null);
    merchantResourceState.data = {
      _id: "merchant-search-only",
      merchant_id: 7339,
      offer_name: "Search Only Merchant",
      offer_id: 339,
      // No tracking_link — continue must not hide Google behind "without cashback".
    };
    merchantResourceState.source = "backend";
    const openUrl = webNavigationSpy();

    renderScreen();
    fireEvent.click(
      screen.getByRole("button", { name: "Shop now at Search Only Merchant" }),
    );

    await screen.findByText("Cashback tracking unavailable");
    expect(screen.queryByText("Search on Google")).toBeNull();
    expect(screen.queryByText("Continue without cashback")).toBeNull();
    expect(openUrl).not.toHaveBeenCalled();
  });

  // #3130 — GET /offer/:id no longer sends `tracking_link`. The Xtra branch
  // keys on the route's xtraShopId; the API loads the shop link server-side.
  it("Xtra 'Shop Now' registers the click from xtraShopId alone and opens the member link, never minting (#711 REQ-ATTR-1/2, #3130)", async () => {
    couponRedirectMocks.session.current = {
      access_token: "backend-jwt",
      _id: "6a49f3e6ce2e0da81d6dc375",
    };
    merchantResourceState.data = {
      _id: "6a49f3e6ce2e0da81d6dc375-offer",
      merchant_id: 7339,
      offer_name: "Shopee Xtra Store",
      offer_id: 339,
    };
    merchantResourceState.source = "backend";
    const openUrl = webNavigationSpy();

    renderScreen({ isXtra: true, xtraShopId: 2422275 });
    fireEvent.click(
      screen.getByRole("button", { name: "Shop now at Shopee Xtra Store" }),
    );

    // REQ-ATTR-1 AC: the Xtra path reuses the pre-minted link — NO create-affiliate
    // / /deeplink/generate mint, so the 1,000-unique/30-day cap is untouched.
    expect(couponRedirectMocks.mintUserTrackingLink).not.toHaveBeenCalled();
    expect(couponRedirectMocks.registerXtraClick).toHaveBeenCalledWith(
      expect.objectContaining({ offerId: 339, xtraShopId: 2422275 }),
    );

    // REQ-ATTR-2 AC: the outbound URL is the server-returned member link.
    await waitFor(() => {
      expect(openUrl).toHaveBeenCalledWith(
        "https://invl.me/aff_m/shopee-xtra?aff_sub=user_id%3A6a49f3e6ce2e0da81d6dc375",
      );
    });
    expect(openUrl).toHaveBeenCalledTimes(1);
  });

  it("Xtra 'Shop Now' with no local account id opens the API-returned member link, never a guest link", async () => {
    couponRedirectMocks.session.current = { access_token: "backend-jwt" };
    couponRedirectMocks.registerXtraClick.mockResolvedValueOnce(
      "https://invl.me/aff_m/shopee-xtra?aff_sub=user_id%3A68bf99fed9667685c1637607",
    );
    merchantResourceState.data = {
      _id: "xtra-offer",
      merchant_id: 7339,
      offer_name: "Shopee Xtra Store",
      offer_id: 339,
    };
    merchantResourceState.source = "backend";
    const openUrl = webNavigationSpy();

    renderScreen({ isXtra: true, xtraShopId: 2422275 });
    fireEvent.click(
      screen.getByRole("button", { name: "Shop now at Shopee Xtra Store" }),
    );

    await waitFor(() => {
      expect(openUrl).toHaveBeenCalledWith(
        "https://invl.me/aff_m/shopee-xtra?aff_sub=user_id%3A68bf99fed9667685c1637607",
      );
    });
  });

  it("Xtra 'Shop Now' blocks the redirect until its durable click receipt exists", async () => {
    // The no-mint design leaves the API with no record of this click, and its
    // postback attribution gate quarantines conversions it cannot tie to one —
    // the member silently loses the cashback. This registration is the only
    // thing that makes an Xtra purchase payable.
    couponRedirectMocks.session.current = {
      access_token: "backend-jwt",
      _id: "6a49f3e6ce2e0da81d6dc375",
    };
    merchantResourceState.data = {
      _id: "6a49f3e6ce2e0da81d6dc375-offer",
      merchant_id: 7339,
      offer_name: "Shopee Xtra Store",
      offer_id: 339,
    };
    merchantResourceState.source = "backend";
    couponRedirectMocks.registerXtraClick.mockResolvedValue(null);
    const openUrl = webNavigationSpy();

    renderScreen({ isXtra: true, xtraShopId: 2422275 });
    fireEvent.click(
      screen.getByRole("button", { name: "Shop now at Shopee Xtra Store" }),
    );

    expect(couponRedirectMocks.registerXtraClick).toHaveBeenCalledWith(
      expect.objectContaining({
        offerId: 339,
        xtraShopId: 2422275,
      }),
    );
    await screen.findByText("Cashback tracking unavailable");
    expect(openUrl).not.toHaveBeenCalled();
  });

  it("#1874 leftover > dark Xtra flag + isXtra prop > Shop Now mints and never registerXtraClick", async () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_INVOLVE_XTRA_SHOPS", "0");
    try {
      couponRedirectMocks.session.current = {
        access_token: "backend-jwt",
        _id: "6a49f3e6ce2e0da81d6dc375",
      };
      merchantResourceState.data = {
        _id: "6a49f3e6ce2e0da81d6dc375-offer",
        merchant_id: 7339,
        offer_name: "Shopee Xtra Store",
        offer_id: 339,
        };
      merchantResourceState.source = "backend";
      const openUrl = webNavigationSpy();

      renderScreen({ isXtra: true, xtraShopId: 2422275 });
      fireEvent.click(
        screen.getByRole("button", { name: "Shop now at Shopee Xtra Store" }),
      );

      expect(couponRedirectMocks.registerXtraClick).not.toHaveBeenCalled();
      expect(couponRedirectMocks.mintUserTrackingLink).toHaveBeenCalled();
      await waitFor(() => {
        expect(openUrl).toHaveBeenCalled();
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("shows the GoGoCash -> brand-partner logos on the redirect interstitial", () => {
    // Never-resolving mint keeps the overlay up so we can assert its content
    // (the real client caps this at 2.5s via AbortController).
    couponRedirectMocks.mintUserTrackingLink.mockReturnValue(
      new Promise<string | null>(() => {}),
    );
    merchantResourceState.data = {
      _id: "merchant-logo",
      merchant_id: 7339,
      offer_name: "Lazada",
      offer_id: 339,
      tracking_link: "https://merchant.example/general",
      logo: "https://media.example/lazada-logo.png",
    };
    merchantResourceState.source = "backend";

    renderScreen();
    fireEvent.click(screen.getByRole("button", { name: "Shop now at Lazada" }));

    expect(
      screen.getByRole("alert", { name: "Moving to Lazada" }),
    ).toBeTruthy();
    expect(screen.getByTestId("shop-redirect-gogocash-logo")).toBeTruthy();
    expect(screen.getByTestId("shop-redirect-partner-logo")).toBeTruthy();
  });

  it("single-flights repeated Shop Now taps and never exposes an unattributed bypass while minting", async () => {
    couponRedirectMocks.mintUserTrackingLink.mockReturnValue(
      new Promise<string | null>(() => {}),
    );
    merchantResourceState.data = {
      _id: "merchant-tap",
      merchant_id: 7339,
      offer_name: "Slow Merchant",
      offer_id: 339,
      tracking_link: "https://merchant.example/raw-tracked",
    };
    merchantResourceState.source = "backend";
    const openUrl = webNavigationSpy();

    renderScreen();
    fireEvent.click(
      screen.getByRole("button", { name: "Shop now at Slow Merchant" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Shop now at Slow Merchant" }),
    );

    expect(couponRedirectMocks.mintUserTrackingLink).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Continue without cashback")).toBeNull();
    expect(openUrl).not.toHaveBeenCalled();
  });

  it("preserves only the coupon id through login and re-resolves the current backend coupon", async () => {
    couponRedirectMocks.auth.isAuthed = false;
    couponRedirectMocks.session.current = null;
    merchantResourceState.data = {
      _id: "merchant-link-only",
      merchant_id: 7339,
      offer_name: "Link Merchant",
      offer_id: 339,
      tracking_link: "https://merchant.example/general",
    };
    merchantResourceState.source = "backend";
    couponResourceState.data = [
      {
        _id: "coupon-link-only",
        name: "Link-only deal",
        code_enabled: false,
        link_available: true,
        start_date: "2026-07-01",
        end_date: "2026-07-31",
      },
    ];
    couponResourceState.status = "ready";
    couponResourceState.source = "backend";
    const openUrl = webNavigationSpy();

    const loggedOutRender = renderScreen();
    fireEvent.click(
      screen.getByRole("button", { name: "Get code now! Link-only deal" }),
    );

    expect(couponRedirectMocks.routerPush).toHaveBeenCalledWith(
      "/login?callbackUrl=%2Fshop%2Fmerchant-link-only",
    );
    expect(peekPendingShopNowIntent("merchant-link-only")).toEqual({
      couponId: "coupon-link-only",
    });
    expect(couponRedirectMocks.mintUserTrackingLink).not.toHaveBeenCalled();
    expect(openUrl).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();

    loggedOutRender.unmount();
    couponRedirectMocks.auth.isAuthed = true;
    couponRedirectMocks.session.current = { access_token: "backend-jwt" };
    couponResourceState.data = [
      {
        _id: "coupon-link-only",
        name: "Link-only deal",
        code_enabled: false,
        link_available: true,
        start_date: "2026-07-01",
        end_date: "2026-07-31",
      },
    ];

    renderScreen();

    await waitFor(() => {
      expect(couponRedirectMocks.mintUserTrackingLink).toHaveBeenCalledWith(
        expect.objectContaining({ deeplink: "", offerId: 339 }),
      );
    });
    expect(couponRedirectMocks.mintUserTrackingLink).toHaveBeenCalledTimes(1);
  });

  it("drops a pending coupon intent when the coupon has no link after login", async () => {
    couponRedirectMocks.auth.isAuthed = false;
    couponRedirectMocks.session.current = null;
    merchantResourceState.data = {
      _id: "merchant-link-only",
      merchant_id: 7339,
      offer_name: "Link Merchant",
      offer_id: 339,
    };
    merchantResourceState.source = "backend";
    couponResourceState.data = [
      {
        _id: "coupon-link-only",
        name: "Link-only deal",
        code_enabled: false,
        link_available: true,
        start_date: "2026-07-01",
        end_date: "2026-07-31",
      },
    ];
    couponResourceState.status = "ready";
    couponResourceState.source = "backend";
    const openUrl = webNavigationSpy();

    const loggedOutRender = renderScreen();
    fireEvent.click(
      screen.getByRole("button", { name: "Get code now! Link-only deal" }),
    );
    loggedOutRender.unmount();

    couponRedirectMocks.auth.isAuthed = true;
    couponRedirectMocks.session.current = { access_token: "backend-jwt" };
    couponResourceState.data = [
      {
        _id: "coupon-link-only",
        name: "Link-only deal",
        code_enabled: false,
        link_available: false,
        start_date: "2026-07-01",
        end_date: "2026-07-31",
      },
    ];

    renderScreen();

    await waitFor(() => {
      expect(peekPendingShopNowIntent("merchant-link-only")).toBeNull();
    });
    expect(couponRedirectMocks.mintUserTrackingLink).not.toHaveBeenCalled();
    expect(openUrl).not.toHaveBeenCalled();
  });

  it("never opens the coupon destination after its tracking mint fails", async () => {
    couponRedirectMocks.mintUserTrackingLink.mockResolvedValue(null);
    merchantResourceState.data = {
      _id: "merchant-link-only",
      merchant_id: 7339,
      offer_name: "Link Merchant",
      offer_id: 339,
      tracking_link: "https://merchant.example/general",
    };
    merchantResourceState.source = "backend";
    couponResourceState.data = [
      {
        _id: "coupon-link-only",
        name: "Link-only deal",
        code_enabled: false,
        link_available: true,
        start_date: "2026-07-01",
        end_date: "2026-07-31",
      },
    ];
    couponResourceState.status = "ready";
    couponResourceState.source = "backend";
    const openUrl = webNavigationSpy();

    renderScreen();
    fireEvent.click(
      screen.getByRole("button", { name: "Get code now! Link-only deal" }),
    );
    await screen.findByText("Cashback tracking unavailable");
    expect(openUrl).not.toHaveBeenCalled();
    expect(screen.queryByText("Continue without cashback")).toBeNull();
    expect(openUrl).not.toHaveBeenCalledWith(
      "https://merchant.example/general",
    );
    expect(openUrl).not.toHaveBeenCalledWith(
      "https://www.google.com/search?q=Link%20Merchant",
    );
  });

  it.each([
    ["no link field", {}],
    ["link_available: false", { link_available: false }],
  ])("renders a safe unavailable state when a no-code coupon has %s", (_label, linkFields) => {
    couponResourceState.data = [
      {
        _id: "coupon-no-destination",
        name: "Unavailable link deal",
        code_enabled: false,
        start_date: "2026-07-01",
        end_date: "2026-07-31",
        ...linkFields,
      },
    ];
    couponResourceState.status = "ready";
    couponResourceState.source = "backend";

    renderScreen();

    expect(screen.getByText("Coupon link unavailable")).toBeTruthy();
    expect(
      screen.queryByRole("button", {
        name: "Get code now! Unavailable link deal",
      }),
    ).toBeNull();
  });
  // Owner pick, 2026-09-05 ("Design D"): the coupon card takes the shape of the
  // brand's own social coupon — brand, code name, a solid brand-green band with
  // the saving, one built conditions line, the optional sentence admin wrote,
  // the quantity when it is limited, and "Now to <end date>" always.
  const socialCoupon = {
    // Null on a shop page: these coupons belong to the brand the page is
    // already about, so the card falls back to the list's brand (#2611).
    brandId: null,
    brandLogoUri: null,
    brandName: null,
    code: "GOTRAVEL2026",
    codeEnabled: true,
    description: "Cannot be combined with other coupons.",
    linkAvailable: true,
    discount: 8,
    discountCurrency: "THB",
    discountType: "percent" as const,
    endDate: "2026-09-30",
    endTime: "23:59",
    eligibility: "New Traveloka Users Only",
    id: "coupon-social",
    link: null,
    maxCap: 100,
    maxCapCurrency: "THB",
    minimumSpend: null,
    minimumSpendCurrency: null,
    name: "GoTravel2026",
    oneTimeUse: true,
    remainingQuantity: 40,
    startDate: "2026-08-01",
    startTime: "00:01",
    termsAndConditions: "Full terms apply.",
    totalQuantity: 40,
    usagePerUser: 1,
  };

  function renderSocialCoupon(overrides: Record<string, unknown> = {}) {
    return render(
      createElement(
        ToastProvider,
        {},
        createElement(ShopCouponDeals, {
          brandId: "shop-1",
          brandName: "Traveloka",
          coupons: [{ ...socialCoupon, ...overrides }],
          emptySubtitle: "No coupons",
          emptyTitle: "No coupons",
          onRetry: vi.fn(),
          onUseCoupon: vi.fn(),
          status: "ready" as const,
          title: "Deals",
        }),
      ),
    );
  }

  it("cuts a discount past 2 decimals on the coupon, never rounding it (#3106)", () => {
    renderSocialCoupon({ discount: 24.958 });

    expect(screen.getByTestId("coupon-headline").textContent).toBe(
      "24.95% off, up to THB 100",
    );
  });

  it("lays the coupon out as the brand's social coupon, fed only by admin fields", () => {
    renderSocialCoupon();

    expect(screen.getByTestId("coupon-brand").textContent).toBe("Traveloka");
    expect(screen.getByTestId("coupon-name").textContent).toBe("GoTravel2026");
    // The saving is one band, built from discount + max cap.
    expect(screen.getByTestId("coupon-headline").textContent).toBe(
      "8% off, up to THB 100",
    );
    // One built conditions line from eligibility + minimum spend.
    expect(screen.getByTestId("coupon-conditions").textContent).toBe(
      "New Traveloka Users Only · One use per person · No minimum spend",
    );
    // Admin's own sentence is not on the face of the coupon: it duplicated the
    // structured fields and contradicted them. It lives behind the terms now.
    expect(screen.queryByTestId("coupon-description")).toBeNull();
    expect(screen.queryByText(/Cannot be combined/)).toBeNull();
    // Uppercased on the card the way the brand's own posts set a code.
    expect(
      window.getComputedStyle(screen.getByTestId("coupon-name")).textTransform,
    ).toBe("uppercase");
    expect(screen.getByTestId("coupon-quantity").textContent).toBe(
      "Limited for first 40 persons only!",
    );
    expect(screen.getByTestId("coupon-period").textContent).toBe(
      "Now to 30 Sep 2026",
    );
    expect(
      screen.getByRole("button", { name: "Copy code GOTRAVEL2026" }),
    ).toBeTruthy();
  });

  it("social coupon > given codes already claimed > then counts the amount admin set, not what is left", () => {
    // "first 40 persons" is a promise about the size of the offer, so it must
    // stay 40 after three people take it — not tick down to 37.
    renderSocialCoupon({ remainingQuantity: 37, totalQuantity: 40 });

    expect(screen.getByTestId("coupon-quantity").textContent).toBe(
      "Limited for first 40 persons only!",
    );
  });

  it("social coupon > given an older coupon with no stored amount > then falls back to what is left", () => {
    renderSocialCoupon({ remainingQuantity: 12, totalQuantity: null });

    expect(screen.getByTestId("coupon-quantity").textContent).toBe(
      "Limited for first 12 persons only!",
    );
  });

  it("social coupon > given one use per person > then it sits with eligibility", () => {
    // Owner, 2026-09-05: the per-user limit belongs on the eligibility line.
    // Left off, a one-per-person coupon still announced "Unlimited for you
    // all!" — the quantity line is about total stock, not per person.
    renderSocialCoupon({ oneTimeUse: true, usagePerUser: 1 });

    expect(screen.getByTestId("coupon-conditions").textContent).toBe(
      "New Traveloka Users Only · One use per person · No minimum spend",
    );
  });

  it("social coupon > given several uses each > then it counts them", () => {
    renderSocialCoupon({ oneTimeUse: false, usagePerUser: 3 });

    expect(screen.getByTestId("coupon-conditions").textContent).toBe(
      "New Traveloka Users Only · 3 uses per person · No minimum spend",
    );
  });

  it("social coupon > given no per-user limit stored > then the line stays as it was", () => {
    renderSocialCoupon({ oneTimeUse: null, usagePerUser: null });

    expect(screen.getByTestId("coupon-conditions").textContent).toBe(
      "New Traveloka Users Only · No minimum spend",
    );
  });

  it("social coupon > given a per-user limit and a minimum spend > then all three read in order", () => {
    renderSocialCoupon({
      minimumSpend: "500",
      minimumSpendCurrency: "THB",
      oneTimeUse: true,
      usagePerUser: 1,
    });

    expect(screen.getByTestId("coupon-conditions").textContent).toBe(
      "New Traveloka Users Only · One use per person · Min spend THB 500",
    );
  });

  it("social coupon > given a description > then it waits behind the terms panel", () => {
    renderSocialCoupon();

    // Nothing of it on the face.
    expect(screen.queryByTestId("coupon-description")).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: /Read terms & conditions/ }),
    );

    expect(screen.getByTestId("coupon-terms-description").textContent).toBe(
      "Cannot be combined with other coupons.",
    );
    expect(screen.getByText("Full terms apply.")).toBeTruthy();
  });

  it("social coupon > given only a description and no terms > then the panel still opens", () => {
    renderSocialCoupon({ termsAndConditions: null });

    fireEvent.click(
      screen.getByRole("button", { name: /Read terms & conditions/ }),
    );

    expect(screen.getByTestId("coupon-terms-description").textContent).toBe(
      "Cannot be combined with other coupons.",
    );
  });

  it("social coupon > given neither description nor terms > then there is no panel", () => {
    renderSocialCoupon({ description: null, termsAndConditions: null });

    expect(
      screen.queryByRole("button", { name: /Read terms & conditions/ }),
    ).toBeNull();
  });

  it("says the coupon is unlimited when admin set no quantity, and keeps the period", () => {
    renderSocialCoupon({ remainingQuantity: null, description: null });

    expect(screen.getByTestId("coupon-quantity").textContent).toBe(
      "Unlimited for you all!",
    );
    expect(screen.queryByTestId("coupon-description")).toBeNull();
    expect(screen.getByTestId("coupon-period").textContent).toBe(
      "Now to 30 Sep 2026",
    );
  });

  it("invokes the no-code coupon callback with the selected coupon", () => {
    const onUseCoupon = vi.fn();
    const coupon = {
      brandId: null,
      brandLogoUri: null,
      brandName: null,
      code: null,
      codeEnabled: false,
      description: null,
      linkAvailable: true,
      discount: 10,
      discountCurrency: "THB",
      discountType: "percent" as const,
      endDate: "2026-07-22",
      endTime: "22:15",
      eligibility: null,
      id: "coupon-no-code",
      link: null,
      maxCap: null,
      maxCapCurrency: null,
      minimumSpend: null,
      minimumSpendCurrency: null,
      name: "No-code deal",
      oneTimeUse: true,
      remainingQuantity: null,
      startDate: "2026-07-10",
      startTime: "09:30",
      termsAndConditions: null,
      totalQuantity: null,
      usagePerUser: 1,
    };

    render(
      createElement(
        ToastProvider,
        {},
        createElement(ShopCouponDeals, {
          brandId: "shop-1",
          brandName: "Traveloka",
          coupons: [coupon],
          emptySubtitle: "No coupons",
          emptyTitle: "No coupons",
          onRetry: vi.fn(),
          onUseCoupon,
          status: "ready",
          title: "Deals",
        }),
      ),
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Get code now! No-code deal" }),
    );
    expect(onUseCoupon).toHaveBeenCalledTimes(1);
    expect(onUseCoupon).toHaveBeenCalledWith(coupon);
  });

  it("never reclassifies an enabled coupon with a missing code as link-only", () => {
    const coupon = {
      brandId: null,
      brandLogoUri: null,
      brandName: null,
      code: null,
      codeEnabled: true,
      description: null,
      linkAvailable: true,
      discount: null,
      discountCurrency: null,
      discountType: null,
      endDate: null,
      endTime: null,
      eligibility: null,
      id: "malformed-code-coupon",
      link: null,
      maxCap: null,
      maxCapCurrency: null,
      minimumSpend: null,
      minimumSpendCurrency: null,
      name: "Malformed code deal",
      oneTimeUse: null,
      remainingQuantity: null,
      startDate: null,
      startTime: null,
      termsAndConditions: "Legacy terms.",
      totalQuantity: null,
      usagePerUser: null,
    };

    render(
      createElement(
        ToastProvider,
        {},
        createElement(ShopCouponDeals, {
          brandId: "shop-1",
          brandName: "Traveloka",
          coupons: [coupon],
          emptySubtitle: "No coupons",
          emptyTitle: "No coupons",
          onRetry: vi.fn(),
          onUseCoupon: vi.fn(),
          status: "ready",
          title: "Deals",
        }),
      ),
    );

    expect(screen.getByText("Coupon code unavailable")).toBeTruthy();
    expect(
      screen.queryByRole("button", {
        name: "Get code now! Malformed code deal",
      }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /^Copy code/ })).toBeNull();
  });
  it("renders a code coupon with copy and terms actions but no use CTA", () => {
    couponResourceState.data = [
      {
        _id: "coupon-code",
        name: "Save 20",
        code: "SAVE20",
        code_enabled: true,
        terms_and_conditions: "One use per customer.",
        start_date: "2026-07-10",
        end_date: "2026-07-22",
      },
    ];
    couponResourceState.status = "ready";
    couponResourceState.source = "backend";

    renderScreen();

    expect(screen.getByText("SAVE20")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Copy code SAVE20" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Read terms & conditions for Save 20",
      }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Get code now! Save 20" }),
    ).toBeNull();
  });

  it("renders the deals empty state only when the coupon resource is empty", () => {
    couponResourceState.status = "empty";

    renderScreen();

    expect(screen.getByText("No deals available right now")).toBeTruthy();
  });

  it("renders a load failure instead of claiming that no deals exist", () => {
    couponResourceState.status = "error";

    renderScreen();

    expect(screen.getByText("We could not load deals right now.")).toBeTruthy();
    expect(screen.queryByText("No deals available right now")).toBeNull();
  });

  it("renders API-derived tracking windows when the live offer carries tracking_period", () => {
    merchantResourceState.data = {
      _id: "6a49f3e6ce2e0da81d6dc375",
      offer_name: "Shopee Affiliate Program",
      offer_name_display: "Shopee",
      commissions: [{ Commission: "2.02%" }],
      tracking_link: "https://tracking.example/shopee",
      tracking_period: { tracking_days: 7, confirm_days: 45 },
    };
    merchantResourceState.source = "backend";

    renderScreen();

    expect(screen.getByText("within 7 day")).toBeTruthy();
    expect(screen.getByText("within 45 day")).toBeTruthy();
    expect(screen.queryByText("within 30 day")).toBeNull();
  });

  it("renders subtitle lines beneath the tracking steps when the API provides them", () => {
    merchantResourceState.data = {
      _id: "6a49f3e6ce2e0da81d6dc375",
      offer_name: "Shopee Affiliate Program",
      offer_name_display: "Shopee",
      commissions: [{ Commission: "2.02%" }],
      tracking_link: "https://tracking.example/shopee",
      tracking_period: {
        tracking_days: 7,
        confirm_days: 45,
        flow_type: "three_step",
        tracking_subtitle: "from the following month",
        confirm_subtitle: "after validation",
      },
    };
    merchantResourceState.source = "backend";

    renderScreen();

    expect(screen.getByText("from the following month")).toBeTruthy();
    expect(screen.getByText("after validation")).toBeTruthy();
  });

  it("renders the combined two-step cell (Purchase + Tracking and confirm) when the live offer is two_step", () => {
    merchantResourceState.data = {
      _id: "6a49f3e6ce2e0da81d6dc375",
      offer_name: "Shopee Affiliate Program",
      offer_name_display: "Shopee",
      commissions: [{ Commission: "2.02%" }],
      tracking_link: "https://tracking.example/shopee",
      tracking_period: {
        tracking_days: 7,
        confirm_days: 45,
        flow_type: "two_step",
        tracking_subtitle: "from the following month",
        confirm_subtitle: "after validation",
      },
    };
    merchantResourceState.source = "backend";

    renderScreen();

    expect(screen.getByText("Tracking and confirm")).toBeTruthy();
    expect(screen.getByText("within 45 day")).toBeTruthy();
    expect(screen.getByText("after validation")).toBeTruthy();
    // The tracking window collapses into the combined step.
    expect(screen.queryByText("within 7 day")).toBeNull();
  });

  // Upsize highlight (owner, 2026-09-04, "A's rows, C's tag"): a live per-line
  // upsize puts its lines at the TOP of the same rate list, each striking out
  // the rate it replaced, under a chip in the shape of the Extra Cashback tag.
  describe("upsize highlight", () => {
    // Traveloka as served by the public offer API on 2026-09-04, with the
    // window pushed out so the fixture stays live.
    const travelokaUpsize = {
      _id: "merchant-traveloka",
      offer_name: "Traveloka",
      offer_name_display: "Traveloka",
      commission_store: 9.8,
      tracking_link: "https://tracking.example/traveloka",
      all_product_types: false,
      product_type: [
        { name: "Hotel", pay_in: "cashback", commission_info: 2.43 },
        {
          name: "International Flights",
          pay_in: "cashback",
          commission_info: 0.66,
        },
        { name: "Domestic Flights", pay_in: "cashback", commission_info: 0.5 },
        {
          name: "Airport Transfer",
          pay_in: "cashback",
          commission_info: 3.43,
        },
        { name: "Cruise", pay_in: "cashback", commission_info: 1.47 },
        { name: "Car Rental", pay_in: "cashback", commission_info: 3.43 },
        { name: "Food and Drink", pay_in: "cashback", commission_info: 2.45 },
        { name: "Beauty and Spa", pay_in: "cashback", commission_info: 2.45 },
        {
          name: "Attractions and Tours",
          pay_in: "cashback",
          commission_info: 1.96,
        },
        {
          name: "Disneyland and Universal Studios Tickets",
          pay_in: "cashback",
          commission_info: 0.49,
        },
        {
          name: "Participating eSIM (GoHub and Billion Connect)",
          pay_in: "cashback",
          commission_info: 9.8,
        },
      ],
      upsize_all_product_types: false,
      upsize_start_date: "2020-01-01",
      upsize_end_date: "2099-09-30",
      upsize_product_types: [
        {
          name: "Attractions and Tours",
          pay_in: "cashback",
          commission_info: 3.92,
        },
        {
          name: "International Flights",
          pay_in: "cashback",
          commission_info: 0.98,
        },
      ],
    };

    function renderUpsize(overrides: Record<string, unknown> = {}) {
      merchantResourceState.data = { ...travelokaUpsize, ...overrides };
      merchantResourceState.source = "backend";
      return renderScreen();
    }

    it("puts the upsized lines at the top of the rate list, old rate struck", () => {
      renderUpsize();

      const list = screen.getByTestId("shop-detail-product-rate-list");
      expect(within(list).getByText("Attractions and Tours")).toBeTruthy();
      expect(within(list).getByText("3.92%")).toBeTruthy();
      expect(within(list).getByText("International Flights")).toBeTruthy();
      expect(within(list).getByText("0.98%")).toBeTruthy();

      // The rate each upsized line replaced stays on the row, crossed out.
      const struck = within(list).getAllByTestId("shop-detail-rate-was");
      expect(struck.map((node) => node.textContent?.trim())).toEqual([
        "1.96%",
        "0.66%",
      ]);
      expect(
        struck.every(
          (node) =>
            window
              .getComputedStyle(node)
              .getPropertyValue("text-decoration-line") === "line-through",
        ),
      ).toBe(true);

      // Each upsized type appears once: it left its old place in the list.
      expect(screen.getAllByText("Attractions and Tours")).toHaveLength(1);
      // …and sits above the first normal line.
      const boosted = within(list).getByText("Attractions and Tours");
      const hotel = within(list).getByText("Hotel");
      expect(
        Boolean(
          boosted.compareDocumentPosition(hotel) &
          Node.DOCUMENT_POSITION_FOLLOWING,
        ),
      ).toBe(true);
    });

    it("hero is the highest rate on the page and the summary spans both lists", () => {
      renderUpsize();

      // eSIM 9.8% outranks the 3.92% upsize, so the hero stays 9.8%.
      expect(screen.getByText("9.8%")).toBeTruthy();
      expect(screen.getByText("Cashback starting from 0.49%")).toBeTruthy();
      expect(screen.getByText("up to 9.8%")).toBeTruthy();
    });

    it("carries the claim and the date in one chip, and no date when open-ended", () => {
      const first = renderUpsize();
      const tag = screen.getByTestId("shop-detail-upsize-tag");
      expect(within(tag).getByText("🔥")).toBeTruthy();
      expect(within(tag).getByText(/Upsized/)).toBeTruthy();
      expect(within(tag).getByText("Now to 30 Sep 2099")).toBeTruthy();
      first.unmount();

      renderUpsize({ upsize_end_date: null });
      expect(screen.getByTestId("shop-detail-upsize-tag")).toBeTruthy();
      expect(screen.queryByText(/^Now to /)).toBeNull();
    });

    it("collapses only the normal lines: upsized lines always show", () => {
      renderUpsize();

      // Nine normal lines → the first five show, four hide.
      expect(screen.getByText("View more (4)")).toBeTruthy();
      expect(screen.getByText("Car Rental")).toBeTruthy();
      expect(screen.queryByText("Food and Drink")).toBeNull();
      expect(screen.getByText("3.92%")).toBeTruthy();

      fireEvent.click(screen.getByTestId("shop-detail-product-rate-toggle"));

      expect(
        screen.getByText("Participating eSIM (GoHub and Billion Connect)"),
      ).toBeTruthy();
      expect(screen.getByText("3.92%")).toBeTruthy();
    });

    // The list container is nothing but a 1px top border, so it must never
    // render empty — but two upsized lines are enough to fill it on their own.
    it("keeps the list for the upsized lines when every product type is upsized", () => {
      renderUpsize({
        product_type: [
          {
            name: "Attractions and Tours",
            pay_in: "cashback",
            commission_info: 1.96,
          },
        ],
        upsize_product_types: [
          {
            name: "Attractions and Tours",
            pay_in: "cashback",
            commission_info: 3.92,
          },
        ],
      });

      const list = screen.getByTestId("shop-detail-product-rate-list");
      expect(within(list).getByText("3.92%")).toBeTruthy();
      expect(within(list).getByTestId("shop-detail-rate-was")).toBeTruthy();
      expect(
        screen.queryByTestId("shop-detail-product-rate-toggle"),
      ).toBeNull();
    });

    it("renders no box and today's list when the window is not live", () => {
      renderUpsize({ upsize_end_date: "2020-12-31" });

      expect(screen.queryByTestId("shop-detail-upsize-tag")).toBeNull();
      expect(screen.queryByText(/Upsized/)).toBeNull();
      expect(screen.queryByTestId("shop-detail-rate-was")).toBeNull();
      // International Flights is back in the normal list at its normal rate.
      expect(screen.getByText("0.66%")).toBeTruthy();
      expect(screen.getByText("View more (6)")).toBeTruthy();
    });
  });

  // #564 — the product-type cashback list collapses to the first 5 rows with a
  // "View more" toggle; brands with <=5 rows show all rows and no control.
  it("collapses a >5 product-rate list to 5 rows and expands on View more", () => {
    merchantResourceState.data = {
      _id: "merchant-many-rates",
      offer_name: "Marketplace Mega",
      offer_name_display: "Marketplace Mega",
      commissions: [{ Commission: "2%" }],
      tracking_link: "https://tracking.example/mega",
      all_product_types: false,
      product_type: [
        { name: "Rate Cat A", pay_in: "cashback", commission_info: "1" },
        { name: "Rate Cat B", pay_in: "cashback", commission_info: "2" },
        { name: "Rate Cat C", pay_in: "cashback", commission_info: "3" },
        { name: "Rate Cat D", pay_in: "cashback", commission_info: "4" },
        { name: "Rate Cat E", pay_in: "cashback", commission_info: "5" },
        { name: "Rate Cat F", pay_in: "cashback", commission_info: "6" },
      ],
    };
    merchantResourceState.source = "backend";

    renderScreen();

    // Only the first 5 rows render; the 6th is hidden behind the toggle.
    expect(screen.getByText("Rate Cat A")).toBeTruthy();
    expect(screen.getByText("Rate Cat E")).toBeTruthy();
    expect(screen.queryByText("Rate Cat F")).toBeNull();

    const toggle = screen.getByTestId("shop-detail-product-rate-toggle");
    // Label advertises how many rows are hidden.
    expect(screen.getByText("View more (1)")).toBeTruthy();

    fireEvent.click(toggle);

    // All rows now visible; control flips to collapse.
    expect(screen.getByText("Rate Cat F")).toBeTruthy();
    expect(screen.getByText("View less")).toBeTruthy();
    expect(screen.queryByText("View more (1)")).toBeNull();
  });

  it("renders every product rate and no toggle when there are <=5 rows", () => {
    merchantResourceState.data = {
      _id: "merchant-few-rates",
      offer_name: "Boutique Five",
      offer_name_display: "Boutique Five",
      commissions: [{ Commission: "2%" }],
      tracking_link: "https://tracking.example/boutique",
      all_product_types: false,
      product_type: [
        { name: "Small Cat A", pay_in: "cashback", commission_info: "1" },
        { name: "Small Cat B", pay_in: "cashback", commission_info: "2" },
        { name: "Small Cat C", pay_in: "cashback", commission_info: "3" },
        { name: "Small Cat D", pay_in: "cashback", commission_info: "4" },
      ],
    };
    merchantResourceState.source = "backend";

    renderScreen();

    expect(screen.getByText("Small Cat A")).toBeTruthy();
    expect(screen.getByText("Small Cat D")).toBeTruthy();
    expect(screen.queryByTestId("shop-detail-product-rate-toggle")).toBeNull();
  });

  // #955 — Max cap from admin/API above the product-type rate list.
  it("#955 > shows Max cap above product rates for a live offer with max_cap", () => {
    merchantResourceState.data = {
      _id: "merchant-max-cap",
      offer_name: "Cap Brand",
      offer_name_display: "Cap Brand",
      commissions: [{ Commission: "2%" }],
      tracking_link: "https://tracking.example/cap",
      max_cap: 500,
      currency: "THB",
      all_product_types: false,
      product_type: [
        { name: "Cat A", pay_in: "cashback", commission_info: "1" },
        { name: "Cat B", pay_in: "cashback", commission_info: "2" },
      ],
    };
    merchantResourceState.source = "backend";

    renderScreen();

    const maxCap = screen.getByTestId("shop-detail-max-cap");
    expect(maxCap).toBeTruthy();
    expect(maxCap.textContent).toContain("Max cap");
    expect(maxCap.textContent).toContain("500");
    expect(maxCap.textContent).toContain("THB");
    // Fixture Grocery Galaxy prose must not appear on live-mapped shops.
    expect(
      screen.queryByText("Cashback maximum up to 50 THB per transaction."),
    ).toBeNull();
  });

  // #2846 — the ledger converts every non-THB purchase to USD at ingest, so a
  // Trip.com cap stored against CNY is a USD cap, and the label must say so.
  it("#2846 > shows Max cap in USD for a shop whose partner currency is not THB", () => {
    merchantResourceState.data = {
      _id: "merchant-cny-cap",
      offer_name: "Trip Cap",
      offer_name_display: "Trip Cap",
      commissions: [{ Commission: "2%" }],
      tracking_link: "https://tracking.example/cny",
      max_cap: 100,
      currency: "CNY",
      all_product_types: true,
    };
    merchantResourceState.source = "backend";

    renderScreen();

    const maxCap = screen.getByTestId("shop-detail-max-cap");
    expect(maxCap.textContent).toContain("100 USD");
    expect(maxCap.textContent).not.toContain("CNY");
  });

  it("#955 > hides Max cap when max_cap is unset", () => {
    merchantResourceState.data = {
      _id: "merchant-no-max-cap",
      offer_name: "No Cap Brand",
      offer_name_display: "No Cap Brand",
      commissions: [{ Commission: "2%" }],
      tracking_link: "https://tracking.example/nocap",
      all_product_types: false,
      product_type: [
        { name: "Plain Cat", pay_in: "cashback", commission_info: "2" },
      ],
    };
    merchantResourceState.source = "backend";

    renderScreen();

    expect(screen.queryByTestId("shop-detail-max-cap")).toBeNull();
    expect(
      screen.queryByText("Cashback maximum up to 50 THB per transaction."),
    ).toBeNull();
  });
});

describe("CustomerShopDetailScreen — Wave B foundations adopted (source signals)", () => {
  it("imports useToast and shows a confirmation toast on the referral share action", () => {
    expect(shopSource).toContain('from "@mobile/hooks/useToast"');
    expect(shopSource).toContain("useToast(");
    expect(shopSource).toContain(".show(");
    // The share action itself lives in useShopShare (share option A, 2026-10-18).
    expect(shopSource).toContain("useShopShare(shop)");
    expect(shopShareSource).toContain("useToast(");
    expect(shopShareSource).toContain("toast.show(");
  });

  it("reuses the existing translated 'Copied to clipboard' string for the toast (no new copy)", () => {
    // tc("Copied to clipboard") reverse-looks-up the walletTransactionsCopied catalog key,
    // which already has a Thai translation ("คัดลอกแล้ว") — so the toast localizes without
    // introducing a new mobile-only string.
    expect(shopShareSource).toContain('tc("Copied to clipboard")');
  });

  it("ticks valueChanged when the summary card's heart flips (haptic language, 2026-10-22)", () => {
    expect(shopSource).toMatch(/playHaptic\("toggle"\);\s*toggleFavorite\(shop\.id, \{ sourceSection: "shop_detail" \}\)/);
  });

  it("fires the valueChanged tick when the share link is copied, not a success (haptic language, 2026-10-22)", () => {
    expect(shopShareSource).toContain('from "@mobile/lib/hapticMoment"');
    expect(shopShareSource).toContain('playHaptic("valueCopied")');
    expect(shopShareSource).not.toContain("haptics.success(");
  });

  it("adds pull-to-refresh (RefreshControl) wired to the merchant resource refetch", () => {
    // The screen IS backed by an async resource (useCustomerAccountResource -> /offer/{id})
    // with a retry refetch — same shape as the wallet screen — so the refresh affordance
    // applies (it does NOT apply to the synchronous-const home/discovery/category screens).
    expect(shopSource).toContain("RefreshControl");
    expect(shopSource).toContain("<RefreshControl");
    expect(shopSource).toContain("onRefresh=");
    expect(shopSource).toContain("merchantResource.retry");
  });

  it("passes a loading skeleton to the shared resource-state guard", () => {
    // The status !== "ready" guard delegates to CustomerAccountResourceState (owned
    // centrally), which accepts an opt-in loadingSkeleton prop (Wave A/B3 enhancement).
    // The shop hands it a content-shaped placeholder so the loading state shows a skeleton
    // instead of the generic spinner. #2840: the guard is `merchantReady`, which
    // also routes a backend answer that is not an offer doc to the empty state.
    expect(shopSource).toMatch(
      /const merchantReady =\s+merchantResource\.status === "ready" && !liveOfferMissing;/,
    );
    expect(shopSource).toContain("if (!merchantReady) {");
    expect(shopSource).toContain("loadingSkeleton=");
  });

  it("gives the sub-44px icon+text share button a hitSlop so the tap target reaches 44px", () => {
    // styles.shareButton has minHeight 38 (< 44); hitSlop expands the tappable area.
    expect(shopSource).toContain("hitSlop=");
  });

  it("guards overflow-prone titles with numberOfLines for Thai truncation", () => {
    // The hero summary title already had numberOfLines={1}; the referral title can overflow
    // under Thai, so it (and the section titles) get a numberOfLines guard. Assert the
    // referral title specifically is now line-clamped.
    expect(shopSource).toContain("styles.referralTitle");
    expect(shopSource).toMatch(
      /numberOfLines=\{\d+\}\s*\n?\s*style=\{styles\.referralTitle\}/,
    );
  });

  it("encodes dynamic category links so backend categories with spaces and ampersands route correctly", () => {
    expect(shopSource).toContain("encodeURIComponent(shop.category)");
  });

  it("related store cards > given the shared BrandCard > then no bespoke caption styles remain", () => {
    // Caption/ink treatment now comes from the shared compact BrandCard.
    expect(shopSource).toContain("<BrandCard");
    expect(shopSource).not.toContain("relatedCashbackCaption");
  });

  it("#1405 > the click-out owns no navigation primitive of its own", () => {
    // openTrackedDestination is the single seam, so the platform decision (web
    // location.assign vs native Linking.openURL) lives in one unit-tested file
    // and cannot drift back into this screen.
    expect(shopSource).toContain("await openTrackedDestination(destination)");
    // Call sites, not the prose above them.
    expect(shopSource).not.toContain("window.open(");
    expect(shopSource).not.toContain("Linking.openURL(");
  });

  it("#1405 > open_method is forwarded from the helper, not hardcoded per branch", () => {
    // This is what keeps native reporting "external" and web "web_same_tab"
    // without a second platform branch here: the helper's own unit test pins
    // each value, this pins that the screen does not override them.
    expect(shopSource).toContain("openMethod: outcome.method");
    expect(shopSource).not.toContain('openMethod: "external"');
  });
});

describe("CustomerShopDetailScreen D9 affiliate click-out analytics", () => {
  const capture = vi.fn();

  beforeEach(async () => {
    platformState.OS = "web";
    vi.restoreAllMocks();
    // #1405 — same-tab navigation seam + the popup anti-regression lock; see
    // createNavigationSpy above.
    webNavigation = createNavigationSpy();
    windowOpen = createWindowOpenSpy();
    capture.mockReset();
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

    legalPromptMocks.requestLegalAcceptancePrompt.mockReset();
    // Default: a mounted gate takes the request. The channel returns its reach
    // (#1398) and the screen branches on it, so a bare vi.fn() returning
    // undefined would silently exercise neither branch honestly.
    legalPromptMocks.requestLegalAcceptancePrompt.mockReturnValue(1);
    couponRedirectMocks.auth.isAuthed = true;
    couponRedirectMocks.auth.ready = true;
    couponRedirectMocks.session.current = { access_token: "backend-jwt" };
    captureHandledException.mockReset();
    couponRedirectMocks.activateManualTrackingLink.mockReset();
    couponRedirectMocks.activateManualTrackingLink.mockResolvedValue(
      "https://invl.me/manual?aff_sub=user_id%3Aabc",
    );
    couponRedirectMocks.mintUserTrackingLink.mockReset();
    couponRedirectMocks.registerXtraClick.mockReset();
    couponRedirectMocks.registerXtraClick.mockResolvedValue(
      "https://invl.me/aff_m/shopee-xtra?aff_sub=user_id%3A6a49f3e6ce2e0da81d6dc375",
    );
    couponRedirectMocks.mintUserTrackingLink.mockResolvedValue(
      "https://attributed.example/user-shop-link",
    );
    couponRedirectMocks.routerPush.mockReset();
    resetPendingShopNowIntentForTests();
    merchantResourceState.data = null;
    merchantResourceState.status = "ready";
    merchantResourceState.source = "fixtures";
    couponResourceState.data = null;
    couponResourceState.status = "empty";
    couponResourceState.source = "fixtures";
  });

  afterEach(() => {
    vi.useRealTimers();
    unregisterAnalyticsAdapter("PH");
  });

  it("Shop Now > authed mint success > started + opened (server owns deeplink_generated, PH-1.2)", async () => {
    merchantResourceState.data = {
      _id: "merchant-analytics-ok",
      merchant_id: 7339,
      offer_name: "Analytics Merchant",
      offer_id: 339,
      tracking_link: "https://merchant.example/general-tracked",
    };
    merchantResourceState.source = "backend";
    webNavigationSpy();

    renderScreen();
    fireEvent.click(
      screen.getByRole("button", { name: "Shop now at Analytics Merchant" }),
    );

    await waitFor(() => {
      expect(
        capture.mock.calls.some(
          (call) => call[0] === "cashback_activation_started",
        ),
      ).toBe(true);
      expect(
        capture.mock.calls.some((call) => call[0] === "affiliate_link_opened"),
      ).toBe(true);
    });

    const started = capture.mock.calls.find(
      (call) => call[0] === "cashback_activation_started",
    );
    expect(started?.[1]).toMatchObject({
      brand_id: "merchant-analytics-ok",
      offer_id: "339",
      source_section: "shop_detail",
      brand_name: "Analytics Merchant",
      inventory_kind: "offer",
      occurred_local_date: expect.any(String),
    });
    // `affiliate_deeplink_generated` is source="server" in the schema catalog
    // (backend owns the mint) — the runtime projector (PH-1.2) rejects a
    // client-side emit, and no client call site exists for it anyway.
    expect(
      capture.mock.calls.some(
        (call) => call[0] === "affiliate_deeplink_generated",
      ),
    ).toBe(false);
  });

  it("Shop Now > guest login detour > started + abandoned, no open", async () => {
    couponRedirectMocks.auth.isAuthed = false;
    couponRedirectMocks.session.current = null;
    merchantResourceState.data = {
      _id: "merchant-analytics-guest",
      merchant_id: 7339,
      offer_name: "Guest Merchant",
      offer_id: 339,
      tracking_link: "https://merchant.example/general-tracked",
    };
    merchantResourceState.source = "backend";
    const openUrl = webNavigationSpy();

    renderScreen();
    fireEvent.click(
      screen.getByRole("button", { name: "Shop now at Guest Merchant" }),
    );

    expect(
      capture.mock.calls.some(
        (call) => call[0] === "cashback_activation_started",
      ),
    ).toBe(true);
    expect(
      capture.mock.calls.some(
        (call) =>
          call[0] === "cashback_activation_abandoned" &&
          call[1].last_stage === "login_required",
      ),
    ).toBe(true);
    expect(couponRedirectMocks.routerPush).toHaveBeenCalled();
    const started = capture.mock.calls.find(
      (call) => call[0] === "cashback_activation_started",
    );
    const brandId = String(started?.[1].brand_id);
    expect(peekPendingShopNowIntent(brandId)).toEqual({});
    expect(String(couponRedirectMocks.routerPush.mock.calls[0]?.[0])).toContain(
      encodeURIComponent(`/shop/${brandId}`),
    );
    expect(openUrl).not.toHaveBeenCalled();
    expect(
      capture.mock.calls.some((call) => call[0] === "affiliate_link_opened"),
    ).toBe(false);
  });

  it("Shop Now > mint fallback > affiliate_link_failed with mint stage", async () => {
    couponRedirectMocks.mintUserTrackingLink.mockImplementation(
      async ({ onFallback }: { onFallback?: (reason: string) => void }) => {
        onFallback?.("timeout");
        return null;
      },
    );
    merchantResourceState.data = {
      _id: "merchant-analytics-fail",
      merchant_id: 7339,
      offer_name: "Fallback Analytics",
      offer_id: 339,
      tracking_link: "https://merchant.example/general-tracked",
    };
    merchantResourceState.source = "backend";
    webNavigationSpy();

    renderScreen();
    fireEvent.click(
      screen.getByRole("button", { name: "Shop now at Fallback Analytics" }),
    );

    await waitFor(() => {
      expect(
        capture.mock.calls.some(
          (call) =>
            call[0] === "affiliate_link_failed" &&
            call[1].failure_stage === "mint" &&
            call[1].failure_reason === "timeout",
        ),
      ).toBe(true);
    });
  });

  it("Shop Now > repeated taps during an HTTP mint failure > emits one typed failure and keeps the redirect closed", async () => {
    couponRedirectMocks.mintUserTrackingLink.mockImplementation(
      ({ onFallback }: { onFallback?: (reason: string) => void }) => {
        onFallback?.("http_error");
        return Promise.resolve(null);
      },
    );
    merchantResourceState.data = {
      _id: "merchant-analytics-single-flight",
      merchant_id: 7339,
      offer_name: "Single Flight Merchant",
      offer_id: 339,
      tracking_link: "https://merchant.example/general-tracked",
    };
    merchantResourceState.source = "backend";
    const openUrl = webNavigationSpy();

    renderScreen();
    const shopNow = screen.getByRole("button", {
      name: "Shop now at Single Flight Merchant",
    });
    fireEvent.click(shopNow);
    fireEvent.click(shopNow);

    await screen.findByText("Cashback tracking unavailable");

    expect(couponRedirectMocks.mintUserTrackingLink).toHaveBeenCalledTimes(1);
    expect(
      capture.mock.calls.filter(
        (call) =>
          call[0] === "affiliate_link_failed" &&
          call[1].failure_stage === "mint" &&
          call[1].failure_reason === "http_error",
      ),
    ).toHaveLength(1);
    // A fail-closed mint blocks the click-out, so it must reach error tracking
    // (restored after 3707904). Single-flight guard => exactly one signal.
    expect(captureHandledException).toHaveBeenCalledTimes(1);
    expect(captureHandledException).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "affiliate_mint_fallback:http_error",
      }),
      expect.objectContaining({
        merchantId: 7339,
        offerId: 339,
        // Stable per-reason grouping key so a 429/500/network blip never
        // reopens a resolved provider-outage issue (#1236).
        $exception_fingerprint: "affiliate_mint_fallback:http_error",
      }),
    );
    expect(capture.mock.calls.some((call) => call[0] === "$exception")).toBe(
      false,
    );
    expect(openUrl).not.toHaveBeenCalled();
    expect(
      screen.getByText(
        "Cashback tracking could not be activated. Stay on GoGoCash and try again later.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("Continue without cashback")).toBeNull();
  });

  it("Shop Now > server-error mint > handled exception records the HTTP status (#1215)", async () => {
    couponRedirectMocks.mintUserTrackingLink.mockImplementation(
      async ({
        onFallback,
      }: {
        onFallback?: (reason: string, detail?: { status?: number }) => void;
      }) => {
        // What production returns on /involve/create-affiliate: a 503 from the
        // upstream provider, bucketed as server_error with the status attached.
        onFallback?.("server_error", { status: 503 });
        return null;
      },
    );
    merchantResourceState.data = {
      _id: "merchant-analytics-503",
      merchant_id: 7339,
      offer_name: "Server Error Merchant",
      offer_id: 339,
      tracking_link: "https://merchant.example/general-tracked",
    };
    merchantResourceState.source = "backend";
    webNavigationSpy();

    renderScreen();
    fireEvent.click(
      screen.getByRole("button", { name: "Shop now at Server Error Merchant" }),
    );

    await waitFor(() => {
      // #1262: server_error spans three unrelated causes with opposite
      // remedies — a mis-rendered provider failure (500), a provider rejection
      // (502), and the provider_started reservation fence (503, which needs
      // scripts/reconcile-affiliate-mint-reservations.cjs). Collapsing them
      // into one issue made the filed alert unactionable. The status was
      // already attached as context; fold it into the fingerprint so each
      // cause resolves independently.
      expect(captureHandledException).toHaveBeenCalledWith(
        expect.objectContaining({
          message: "affiliate_mint_fallback:server_error:503",
        }),
        expect.objectContaining({
          merchantId: 7339,
          offerId: 339,
          status: 503,
          $exception_fingerprint: "affiliate_mint_fallback:server_error:503",
        }),
      );
    });
  });

  it.each([
    ["RATE_LIMITED", "self"],
    ["PROVIDER_RATE_LIMITED", "provider"],
  ])(
    "Shop Now > 429 mint with code %s > fingerprint splits into :rate_limited:%s (#1236 follow-up)",
    async (code, origin) => {
      couponRedirectMocks.mintUserTrackingLink.mockImplementation(
        async ({
          onFallback,
        }: {
          onFallback?: (
            reason: string,
            detail?: { status?: number; code?: string },
          ) => void;
        }) => {
          // Both layers return 429 on /involve/create-affiliate: our own
          // RateLimitGuard (RATE_LIMITED) vs Involve's provider cap
          // (PROVIDER_RATE_LIMITED). The code is what tells them apart.
          onFallback?.("rate_limited", { status: 429, code });
          return null;
        },
      );
      merchantResourceState.data = {
        _id: `merchant-analytics-429-${origin}`,
        merchant_id: 7339,
        offer_name: "Rate Limited Merchant",
        offer_id: 339,
        tracking_link: "https://merchant.example/general-tracked",
      };
      merchantResourceState.source = "backend";
      webNavigationSpy();

      renderScreen();
      fireEvent.click(
        screen.getByRole("button", {
          name: "Shop now at Rate Limited Merchant",
        }),
      );

      await waitFor(() => {
        if (origin === "self") {
          // Our own RateLimitGuard is expected UX — analytics only, no Error Tracking.
          expect(
            capture.mock.calls.some(
              (call) =>
                call[0] === "affiliate_link_failed" &&
                call[1].failure_reason === "rate_limited",
            ),
          ).toBe(true);
          expect(captureHandledException).not.toHaveBeenCalled();
          return;
        }
        expect(captureHandledException).toHaveBeenCalledWith(
          expect.objectContaining({
            message: `affiliate_mint_fallback:rate_limited:${origin}`,
          }),
          expect.objectContaining({
            merchantId: 7339,
            offerId: 339,
            status: 429,
            code,
            $exception_fingerprint: `affiliate_mint_fallback:rate_limited:${origin}`,
          }),
        );
      });
    },
  );

  // #1243 + Error Tracking hygiene: self RATE_LIMITED stays off exceptions even
  // when the guard returns bucket + retry-after.
  it("Shop Now > 429 mint carrying bucket + retry-after > self stays off Error Tracking", async () => {
    couponRedirectMocks.mintUserTrackingLink.mockImplementation(
      async ({
        onFallback,
      }: {
        onFallback?: (
          reason: string,
          detail?: {
            status?: number;
            code?: string;
            bucket?: string;
            retryAfterSeconds?: number;
          },
        ) => void;
      }) => {
        onFallback?.("rate_limited", {
          status: 429,
          code: "RATE_LIMITED",
          bucket: "client-fallback:edge-unverified",
          retryAfterSeconds: 42,
        });
        return null;
      },
    );
    merchantResourceState.data = {
      _id: "merchant-analytics-429-bucket",
      merchant_id: 7339,
      offer_name: "Rate Limited Merchant",
      offer_id: 339,
      tracking_link: "https://merchant.example/general-tracked",
    };
    merchantResourceState.source = "backend";
    webNavigationSpy();

    renderScreen();
    fireEvent.click(
      screen.getByRole("button", {
        name: "Shop now at Rate Limited Merchant",
      }),
    );

    await waitFor(() => {
      expect(
        capture.mock.calls.some(
          (call) =>
            call[0] === "affiliate_link_failed" &&
            call[1].failure_reason === "rate_limited",
        ),
      ).toBe(true);
      expect(captureHandledException).not.toHaveBeenCalled();
    });
  });

  // #1243: a 429 can also arrive with NO usable code — from an edge/WAF or
  // proxy that answers before the API, whose non-JSON body yields no `code`.
  // Left bare, that event is byte-identical to what every pre-#1244 build
  // emitted, so a genuinely new "our 429 isn't even reaching Nest" incident
  // reopens a resolved issue and reads as a stale build. Naming it `:unknown`
  // keeps every 429 in a self-describing bucket. Deliberately scoped to
  // rate_limited so no other reason's existing fingerprint is re-grouped.
  it("Shop Now > 429 mint with no recognizable code > fingerprint is :rate_limited:unknown, never bare (#1243)", async () => {
    couponRedirectMocks.mintUserTrackingLink.mockImplementation(
      async ({
        onFallback,
      }: {
        onFallback?: (
          reason: string,
          detail?: { status?: number; code?: string },
        ) => void;
      }) => {
        onFallback?.("rate_limited", { status: 429 });
        return null;
      },
    );
    merchantResourceState.data = {
      _id: "merchant-analytics-429-unknown",
      merchant_id: 7339,
      offer_name: "Rate Limited Merchant",
      offer_id: 339,
      tracking_link: "https://merchant.example/general-tracked",
    };
    merchantResourceState.source = "backend";
    webNavigationSpy();

    renderScreen();
    fireEvent.click(
      screen.getByRole("button", {
        name: "Shop now at Rate Limited Merchant",
      }),
    );

    await waitFor(() => {
      expect(captureHandledException).toHaveBeenCalledWith(
        expect.objectContaining({
          message: "affiliate_mint_fallback:rate_limited:unknown",
        }),
        expect.objectContaining({
          status: 429,
          $exception_fingerprint:
            "affiliate_mint_fallback:rate_limited:unknown",
        }),
      );
    });
  });

  // #1251: the client caps the mint at DEFAULT_MINT_TIMEOUT_MS (2500ms) but the
  // API's own budget is PROVIDER_TIMEOUT_MS 10s + a 15s reservation wait, so a
  // first-time mint routinely outlives the client. The abandoned mint still
  // completes and persists server-side (createAffiliateForUser checks the
  // destination cache BEFORE any provider call, and coalesces in-flight mints),
  // so a retry is a cache read that costs no /deeplink/generate unique against
  // the 1,000/30-day cap. Without a retry the member sees a permanent-looking
  // wall for a transient, already-resolved condition — reported as #1215.
  it("Shop Now > transient mint timeout > retries once and opens the cached link (#1251)", async () => {
    couponRedirectMocks.mintUserTrackingLink
      .mockImplementationOnce(
        async ({
          onFallback,
        }: {
          onFallback?: (reason: string, detail?: unknown) => void;
        }) => {
          onFallback?.("timeout");
          return null;
        },
      )
      .mockImplementationOnce(async () => "https://track.example/cached-mint");
    merchantResourceState.data = {
      _id: "merchant-timeout-retry",
      merchant_id: 7339,
      offer_name: "Slow Mint Merchant",
      offer_id: 339,
      tracking_link: "https://merchant.example/general-tracked",
    };
    merchantResourceState.source = "backend";
    const openURL = webNavigationSpy();

    renderScreen();
    fireEvent.click(
      screen.getByRole("button", { name: "Shop now at Slow Mint Merchant" }),
    );

    await waitFor(() => {
      expect(openURL).toHaveBeenCalledWith("https://track.example/cached-mint");
    });
    expect(couponRedirectMocks.mintUserTrackingLink).toHaveBeenCalledTimes(2);
    expect(
      capture.mock.calls.some(
        (call) =>
          call[0] === "mint_retry_attempted" &&
          call[1].stage === "affiliate_link_failed" &&
          call[1].reason === "timeout",
      ),
    ).toBe(true);
    expect(
      capture.mock.calls.some(
        (call) =>
          call[0] === "mint_retry_succeeded" &&
          call[1].stage === "affiliate_link_failed" &&
          call[1].reason === "timeout",
      ),
    ).toBe(true);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("Shop Now > mint keeps failing > stops after one automatic retry", async () => {
    couponRedirectMocks.mintUserTrackingLink.mockImplementation(
      async ({ onFallback }: { onFallback?: (reason: string) => void }) => {
        onFallback?.("timeout");
        return null;
      },
    );
    merchantResourceState.data = {
      _id: "merchant-timeout-exhausted",
      merchant_id: 7339,
      offer_name: "Exhausted Mint Merchant",
      offer_id: 339,
      tracking_link: "https://merchant.example/general-tracked",
    };
    merchantResourceState.source = "backend";
    webNavigationSpy();

    renderScreen();
    fireEvent.click(
      screen.getByRole("button", {
        name: "Shop now at Exhausted Mint Merchant",
      }),
    );

    expect(
      await screen.findByText(
        "The cashback link did not open. Try again, or go back.",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Go back" })).toBeTruthy();
    expect(couponRedirectMocks.mintUserTrackingLink).toHaveBeenCalledTimes(2);
    expect(
      capture.mock.calls.filter((call) => call[0] === "mint_retry_attempted"),
    ).toHaveLength(1);
    expect(
      capture.mock.calls.some(
        (call) =>
          call[0] === "mint_retry_failed" &&
          call[1].stage === "affiliate_link_failed" &&
          call[1].reason === "timeout",
      ),
    ).toBe(true);
    expect(
      capture.mock.calls.some(
        (call) =>
          call[1] &&
          JSON.stringify(call[1]).match(
            /email|phone|destination_url|deeplink|access_token/i,
          ),
      ),
    ).toBe(false);
  });

  // Haptic language (owner, 2026-10-22): the fail-closed wall is a failure the
  // member feels once; a retry that opens the shop adds nothing.
  it("Shop Now > the shop could not be opened > one failure haptic, and the retry that opens it adds none", async () => {
    const moment = vi.spyOn(haptics, "moment").mockResolvedValue();
    couponRedirectMocks.mintUserTrackingLink
      .mockImplementationOnce(
        async ({
          onFallback,
        }: {
          onFallback?: (reason: string, detail?: unknown) => void;
        }) => {
          onFallback?.("timeout");
          return null;
        },
      )
      .mockImplementationOnce(
        async ({
          onFallback,
        }: {
          onFallback?: (reason: string, detail?: unknown) => void;
        }) => {
          onFallback?.("timeout");
          return null;
        },
      )
      .mockImplementationOnce(async () => "https://track.example/cached-mint");
    merchantResourceState.data = {
      _id: "merchant-haptic-failure",
      merchant_id: 7339,
      offer_name: "Haptic Failure Merchant",
      offer_id: 339,
      tracking_link: "https://merchant.example/general-tracked",
    };
    merchantResourceState.source = "backend";
    const openURL = webNavigationSpy();

    renderScreen();
    expect(moment).not.toHaveBeenCalledWith("failure");
    fireEvent.click(
      screen.getByRole("button", { name: "Shop now at Haptic Failure Merchant" }),
    );

    const retry = await screen.findByRole("button", { name: "Try again" });
    // The haptic fires from a passive effect after the wall paints, so under
    // load it can land a tick after the button appears (CI flake, 2026-10-22).
    await waitFor(() => {
      expect(moment.mock.calls.filter(([kind]) => kind === "failure")).toHaveLength(1);
    });

    fireEvent.click(retry);
    await waitFor(() => {
      expect(openURL).toHaveBeenCalledWith("https://track.example/cached-mint");
    });
    expect(moment.mock.calls.filter(([kind]) => kind === "failure")).toHaveLength(1);
    moment.mockRestore();
  });

  // The retry is offered only where retrying can actually help. A deterministic
  // failure (the API answered with a link we refuse to open) would fail
  // identically forever, so offering "Try again" there is a lie that costs the
  // member taps and buries the honest continue path.
  it("Shop Now > deterministic mint failure > does NOT offer Try again (#1251)", async () => {
    couponRedirectMocks.mintUserTrackingLink.mockImplementation(
      async ({
        onFallback,
      }: {
        onFallback?: (reason: string, detail?: unknown) => void;
      }) => {
        onFallback?.("invalid_url");
        return null;
      },
    );
    merchantResourceState.data = {
      _id: "merchant-invalid-url",
      merchant_id: 7339,
      offer_name: "Bad Link Merchant",
      offer_id: 339,
      tracking_link: "https://merchant.example/general-tracked",
    };
    merchantResourceState.source = "backend";
    webNavigationSpy();

    renderScreen();
    fireEvent.click(
      screen.getByRole("button", { name: "Shop now at Bad Link Merchant" }),
    );

    await screen.findByText("Cashback tracking unavailable");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });


  // #5242: a provider failure means the API already fenced this
  // mint (an uncertain 502 holds the reservation for its 120 s lease, a
  // rejection starts a 30 s cooldown) or asked us to back off (429). An
  // immediate second mint cannot succeed, so only the member's tap re-mints.
  it.each([
    ["server_error", 502, "PROVIDER_UNAVAILABLE"],
    ["rate_limited", 429, "RATE_LIMITED"],
  ] as const)(
    "Shop Now > %s %s > no automatic second mint, and Try again stays (#5242)",
    async (reason, status, code) => {
      couponRedirectMocks.mintUserTrackingLink.mockImplementation(
        async ({
          onFallback,
        }: {
          onFallback?: (
            reason: string,
            detail?: { status?: number; code?: string },
          ) => void;
        }) => {
          onFallback?.(reason, { status, code });
          return null;
        },
      );
      mountMerchant("Provider Fence Merchant", `merchant-provider-${status}`);
      const navigate = webNavigationSpy();

      renderScreen();
      clickShopNow("Provider Fence Merchant");

      expect(
        await screen.findByText(
          "Cashback tracking is temporarily unavailable for this shop. Please try again shortly.",
        ),
      ).toBeTruthy();
      expect(couponRedirectMocks.mintUserTrackingLink).toHaveBeenCalledTimes(1);
      expect(
        capture.mock.calls.some((call) => call[0] === "mint_retry_attempted"),
      ).toBe(false);
      expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
      expect(
        screen.getByRole("button", { name: "Stay on GoGoCash" }),
      ).toBeTruthy();
      expect(navigate).not.toHaveBeenCalled();
    },
  );

  // #5242: the exhausted sentence promises Try again, so it shows
  // only on a wall that offers it. A deterministic failure on the retry keeps
  // its honest wall.
  it("Shop Now > timeout, then a 404 on the automatic retry > the unrecoverable wall, no Try again (#5242)", async () => {
    couponRedirectMocks.mintUserTrackingLink
      .mockImplementationOnce(
        async ({ onFallback }: { onFallback?: (reason: string) => void }) => {
          onFallback?.("timeout");
          return null;
        },
      )
      .mockImplementationOnce(
        async ({
          onFallback,
        }: {
          onFallback?: (reason: string, detail?: { status?: number }) => void;
        }) => {
          onFallback?.("http_error", { status: 404 });
          return null;
        },
      );
    mountMerchant("Gone Offer Merchant", "merchant-retry-then-404");
    webNavigationSpy();

    renderScreen();
    clickShopNow("Gone Offer Merchant");

    expect(
      await screen.findByText(
        "Cashback tracking could not be activated. Stay on GoGoCash and try again later.",
      ),
    ).toBeTruthy();
    expect(couponRedirectMocks.mintUserTrackingLink).toHaveBeenCalledTimes(2);
    expect(
      screen.queryByText(
        "The cashback link did not open. Try again, or go back.",
      ),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Go back" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Stay on GoGoCash" }),
    ).toBeTruthy();
    expect(
      capture.mock.calls.some(
        (call) =>
          call[0] === "mint_retry_failed" &&
          call[1].stage === "affiliate_link_failed" &&
          call[1].reason === "http_error",
      ),
    ).toBe(true);
  });

  it("Shop Now > network drop, then the Terms gate on the automatic retry > the consent wall and its remedy (#5242)", async () => {
    couponRedirectMocks.mintUserTrackingLink
      .mockImplementationOnce(
        async ({ onFallback }: { onFallback?: (reason: string) => void }) => {
          onFallback?.("network_error");
          return null;
        },
      )
      .mockImplementationOnce(
        async ({
          onFallback,
        }: {
          onFallback?: (reason: string, detail?: unknown) => void;
        }) => {
          onFallback?.("terms_required", {
            status: 428,
            code: "TERMS_REACCEPTANCE_REQUIRED",
          });
          return null;
        },
      );
    mountMerchant("Terms On Retry Merchant", "merchant-retry-then-428");
    webNavigationSpy();

    renderScreen();
    clickShopNow("Terms On Retry Merchant");

    await screen.findByText("Accept the updated Terms");
    expect(screen.getByText(/updated Terms of Service/)).toBeTruthy();
    expect(
      screen.queryByText(
        "The cashback link did not open. Try again, or go back.",
      ),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Review Terms now" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Stay on GoGoCash" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Go back" })).toBeNull();
    expect(couponRedirectMocks.mintUserTrackingLink).toHaveBeenCalledTimes(2);
  });

  // #5242: a signed-in mint that answers unauthorized goes to login, and the
  // same shop mints again after sign-in (the intent is stored).
  it("Shop Now > signed-in mint answers unauthorized > login, and the shop resumes after it (#5242)", async () => {
    couponRedirectMocks.mintUserTrackingLink.mockImplementation(
      async ({
        onFallback,
      }: {
        onFallback?: (reason: string, detail?: { status?: number }) => void;
      }) => {
        onFallback?.("unauthorized", { status: 401 });
        return null;
      },
    );
    mountMerchant("Expired Session Merchant", "merchant-unauthorized");
    const navigate = webNavigationSpy();

    renderScreen();
    clickShopNow("Expired Session Merchant");

    await waitFor(() =>
      expect(couponRedirectMocks.routerPush).toHaveBeenCalledTimes(1),
    );
    expect(couponRedirectMocks.routerPush).toHaveBeenCalledWith(
      `/login?callbackUrl=${encodeURIComponent("/shop/merchant-unauthorized")}`,
    );
    expect(peekPendingShopNowIntent("merchant-unauthorized")).toEqual({});
    expect(couponRedirectMocks.mintUserTrackingLink).toHaveBeenCalledTimes(1);
    expect(navigate).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("alert", {
        name: "Moving to Expired Session Merchant",
      }),
    ).toBeNull();
    expect(
      capture.mock.calls.some(
        (call) =>
          call[0] === "cashback_activation_abandoned" &&
          call[1].last_stage === "login_required",
      ),
    ).toBe(true);
    expect(
      capture.mock.calls.some((call) => call[0] === "mint_retry_failed"),
    ).toBe(false);
  });

  // #5242: a retry that ends in the login detour is closed as failed.
  it("Shop Now > the automatic retry answers unauthorized > the retry is filed as failed and the member goes to login (#5242)", async () => {
    couponRedirectMocks.mintUserTrackingLink
      .mockImplementationOnce(
        async ({ onFallback }: { onFallback?: (reason: string) => void }) => {
          onFallback?.("timeout");
          return null;
        },
      )
      .mockImplementationOnce(
        async ({
          onFallback,
        }: {
          onFallback?: (reason: string, detail?: { status?: number }) => void;
        }) => {
          onFallback?.("unauthorized", { status: 401 });
          return null;
        },
      );
    mountMerchant("Retry Login Merchant", "merchant-retry-login");
    webNavigationSpy();

    renderScreen();
    clickShopNow("Retry Login Merchant");

    await waitFor(() =>
      expect(couponRedirectMocks.routerPush).toHaveBeenCalledTimes(1),
    );
    expect(couponRedirectMocks.routerPush).toHaveBeenCalledWith(
      `/login?callbackUrl=${encodeURIComponent("/shop/merchant-retry-login")}`,
    );
    expect(couponRedirectMocks.mintUserTrackingLink).toHaveBeenCalledTimes(2);
    const retryEvents = capture.mock.calls.filter((call) =>
      String(call[0]).startsWith("mint_retry_"),
    );
    expect(retryEvents.map((call) => call[0])).toEqual([
      "mint_retry_attempted",
      "mint_retry_failed",
    ]);
    expect(retryEvents[1]?.[1]).toMatchObject({
      stage: "affiliate_link_failed",
      reason: "unauthorized",
    });
  });

  // #5242: every gesture gets its own automatic retry. These pin the
  // budget reset in handleShopNow and in retryFailedRedirect.
  it("Shop Now > a new tap after the retry wall > gets its own automatic retry (#5242)", async () => {
    couponRedirectMocks.mintUserTrackingLink.mockImplementation(
      async ({ onFallback }: { onFallback?: (reason: string) => void }) => {
        onFallback?.("timeout");
        return null;
      },
    );
    mountMerchant("Second Tap Merchant", "merchant-second-tap");
    webNavigationSpy();

    renderScreen();
    clickShopNow("Second Tap Merchant");
    await screen.findByText(
      "The cashback link did not open. Try again, or go back.",
    );
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Go back" }));
    await act(async () => {});
    clickShopNow("Second Tap Merchant");

    await waitFor(() =>
      expect(couponRedirectMocks.mintUserTrackingLink).toHaveBeenCalledTimes(
        4,
      ),
    );
    await screen.findByText(
      "The cashback link did not open. Try again, or go back.",
    );
    expect(
      capture.mock.calls.filter((call) => call[0] === "mint_retry_attempted"),
    ).toHaveLength(2);
  });

  it("Shop Now > Try again on the retry wall > gets exactly one more automatic retry (#5242)", async () => {
    couponRedirectMocks.mintUserTrackingLink.mockImplementation(
      async ({ onFallback }: { onFallback?: (reason: string) => void }) => {
        onFallback?.("timeout");
        return null;
      },
    );
    mountMerchant("Manual Retry Merchant", "merchant-manual-retry");
    webNavigationSpy();

    renderScreen();
    clickShopNow("Manual Retry Merchant");
    await screen.findByText(
      "The cashback link did not open. Try again, or go back.",
    );
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    await waitFor(() =>
      expect(couponRedirectMocks.mintUserTrackingLink).toHaveBeenCalledTimes(
        4,
      ),
    );
    await screen.findByText(
      "The cashback link did not open. Try again, or go back.",
    );
    expect(
      capture.mock.calls.filter((call) => call[0] === "mint_retry_attempted"),
    ).toHaveLength(2);
    expect(couponRedirectMocks.mintUserTrackingLink).toHaveBeenCalledTimes(4);
  });

  // ---------------------------------------------------------------------------
  // #1405 — web click-out must be fail-closed-safe against WebKit transient
  // activation loss. The suite runs on react-native-web + happy-dom, i.e. the
  // exact platform branch the defect lived on.
  // ---------------------------------------------------------------------------

  const MINTED = "https://attributed.example/user-shop-link";

  function mountMerchant(name: string, id: string) {
    merchantResourceState.data = {
      _id: id,
      merchant_id: 7339,
      offer_name: name,
      offer_id: 339,
      tracking_link: "https://merchant.example/general-tracked",
    };
    merchantResourceState.source = "backend";
  }

  function clickShopNow(name: string) {
    fireEvent.click(
      screen.getByRole("button", { name: `Shop now at ${name}` }),
    );
  }

  it("#1405 > web click-out navigates THIS tab and never attempts a popup", async () => {
    mountMerchant("Same Tab Merchant", "merchant-same-tab");
    const navigate = webNavigationSpy();
    const openUrl = vi.spyOn(Linking, "openURL").mockResolvedValue(true);

    renderScreen();
    clickShopNow("Same Tab Merchant");

    await waitFor(() => {
      expect(navigate).toHaveBeenCalledWith(MINTED);
    });
    // THE anti-regression lock. window.open is what iOS Safari blocks after the
    // awaited mint, and it reports a block by returning null instead of
    // throwing — which is why the old catch could never see it. Nothing on this
    // path may reintroduce it.
    expect(windowOpen).not.toHaveBeenCalled();
    // react-native-web's Linking.openURL IS that window.open on web.
    expect(openUrl).not.toHaveBeenCalled();
  });

  it("#1405 > web success emits open_method web_same_tab exactly once, never external", async () => {
    mountMerchant("Method Merchant", "merchant-open-method");
    webNavigationSpy();

    renderScreen();
    clickShopNow("Method Merchant");

    await waitFor(() => {
      expect(
        capture.mock.calls.some((call) => call[0] === "affiliate_link_opened"),
      ).toBe(true);
    });
    const opened = capture.mock.calls.filter(
      (call) => call[0] === "affiliate_link_opened",
    );
    expect(opened).toHaveLength(1);
    expect(opened[0][1]).toMatchObject({
      brand_id: "merchant-open-method",
      open_method: "web_same_tab",
    });
    // `external` now means a native Linking.openURL only. If a web click-out
    // ever emits it again, the funnel is back to counting blocked popups as
    // successful activations.
    expect(
      capture.mock.calls.some(
        (call) =>
          call[0] === "affiliate_link_opened" &&
          call[1].open_method === "external",
      ),
    ).toBe(false);
  });

  // Fail-closed matrix. The server-side mint receipt is what makes a later
  // conversion payable — without it the API's postback attribution gate
  // quarantines it and the member loses the cashback (#711, #1215, #1398). So
  // for EVERY mint failure the member must not reach the merchant, and there
  // must be no artefact (no pre-opened tab, no pending navigation) to clean up.
  //
  // The heading is carried per row rather than shared. #1398 landed after this
  // matrix was written and split the wall in two: a 428 consent gate now renders
  // "Accept the updated Terms", not "Cashback tracking unavailable". A single
  // shared heading would have to be loosened to a regex that matches both, which
  // would stop this matrix noticing if a consent gate ever regressed to the
  // give-up wall — the #1398 defect exactly. Pinning it per row keeps the
  // fail-closed assertion AND asserts the member is told the right thing.
  const mintFailures: ReadonlyArray<
    readonly [
      label: string,
      reason: string,
      status: number | undefined,
      heading: string,
    ]
  > = [
    ["server error", "server_error", 500, "Cashback tracking unavailable"],
    ["timeout", "timeout", undefined, "Cashback tracking unavailable"],
    ["terms gate 428", "terms_required", 428, "Accept the updated Terms"],
  ];

  it.each(mintFailures)(
    "#1405 > fail-closed > %s never navigates and never reports an open",
    async (_label, reason, status, heading) => {
      couponRedirectMocks.mintUserTrackingLink.mockImplementation(
        async ({
          onFallback,
        }: {
          onFallback?: (reason: string, detail?: { status?: number }) => void;
        }) => {
          onFallback?.(reason, status === undefined ? undefined : { status });
          return null;
        },
      );
      mountMerchant("Closed Merchant", "merchant-fail-closed");
      const navigate = webNavigationSpy();

      renderScreen();
      clickShopNow("Closed Merchant");

      await screen.findByText(heading);
      expect(navigate).not.toHaveBeenCalled();
      expect(windowOpen).not.toHaveBeenCalled();
      expect(
        capture.mock.calls.some(
          (call) =>
            call[0] === "affiliate_link_failed" &&
            call[1].failure_stage === "mint" &&
            call[1].failure_reason === reason,
        ),
      ).toBe(true);
      expect(
        capture.mock.calls.some((call) => call[0] === "affiliate_link_opened"),
      ).toBe(false);
    },
  );

  it("#1405 > fail-closed > a failed Xtra click registration never navigates", async () => {
    couponRedirectMocks.registerXtraClick.mockResolvedValue(null);
    merchantResourceState.data = {
      _id: "merchant-xtra-fail-closed",
      merchant_id: 7339,
      offer_name: "Xtra Closed Merchant",
      offer_id: 339,
    };
    merchantResourceState.source = "backend";
    const navigate = webNavigationSpy();

    renderScreen({ isXtra: true, xtraShopId: 2422275 });
    clickShopNow("Xtra Closed Merchant");

    await screen.findByText("Cashback tracking unavailable");
    expect(navigate).not.toHaveBeenCalled();
    expect(windowOpen).not.toHaveBeenCalled();
    expect(
      capture.mock.calls.some(
        (call) =>
          call[0] === "affiliate_link_failed" &&
          call[1].failure_stage === "register",
      ),
    ).toBe(true);
    expect(
      capture.mock.calls.some((call) => call[0] === "affiliate_link_opened"),
    ).toBe(false);
  });

  it("#1405 > a failed navigation raises the wall, holds single-flight, and Try again recovers", async () => {
    mountMerchant("Blocked Nav Merchant", "merchant-open-failed");
    const navigate = webNavigationSpy();
    const navigationError = new Error(
      "SecurityError: sandboxed top-level navigation",
    );
    navigate.mockImplementationOnce(() => {
      throw navigationError;
    });

    renderScreen();
    clickShopNow("Blocked Nav Merchant");

    // Open-stage failure is genuinely reachable now — the old catch could not
    // fire on web at all, which is why 30 days of telemetry had zero of these.
    await waitFor(() => {
      expect(
        capture.mock.calls.some(
          (call) =>
            call[0] === "affiliate_link_failed" &&
            call[1].failure_stage === "open" &&
            call[1].failure_reason === "open_url_failed",
        ),
      ).toBe(true);
    });
    await screen.findByText("Cashback tracking unavailable");
    // #5242: an open failure is never retried without a tap. The
    // same blocked navigation would throw again, and every retry mints again.
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(
      capture.mock.calls.some((call) => call[0] === "mint_retry_attempted"),
    ).toBe(false);
    expect(
      screen.getByText(
        "Cashback tracking did not activate in time. Trying again usually works.",
      ),
    ).toBeTruthy();
    // Money-path failure must reach error tracking, not only the funnel.
    expect(captureHandledException).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "affiliate_open_failed:open_url_failed",
        cause: navigationError,
      }),
      expect.objectContaining({
        merchantId: 7339,
        offerId: 339,
        $exception_fingerprint: "affiliate_open_failed:open_url_failed",
      }),
    );

    // clickoutInFlightRef is still HELD: a second CTA tap must be a no-op.
    const mintCallsBeforeRetry =
      couponRedirectMocks.mintUserTrackingLink.mock.calls.length;
    expect(mintCallsBeforeRetry).toBe(1);
    clickShopNow("Blocked Nav Merchant");
    expect(couponRedirectMocks.mintUserTrackingLink).toHaveBeenCalledTimes(
      mintCallsBeforeRetry,
    );

    // "transient" => Try again is offered, and it is the sole releaser.
    await screen.findByRole("button", { name: "Try again" });
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => {
      expect(navigate).toHaveBeenCalledWith(MINTED);
    });
  });

  it("#1405 > post-login resume navigates with no gesture at all", async () => {
    // Option A (pre-open a tab in the tap handler) was structurally unfixable
    // here: a window.open from an effect is blocked in EVERY browser. Same-tab
    // navigation needs no transient activation, so this path just works.
    mountMerchant("Resume Merchant", "merchant-resume");
    const navigate = webNavigationSpy();
    setPendingShopNowIntent("merchant-resume");

    renderScreen();

    await waitFor(() => {
      expect(navigate).toHaveBeenCalledWith(MINTED);
    });
    expect(windowOpen).not.toHaveBeenCalled();
  });

  it("GGC-281 > post-login resume keeps the mint intent until session identity exists", async () => {
    // Native first frame (and any lag between auth-guard and snapshot) can be
    // isAuthed without a session identity. Consuming the pending Shop Now
    // intent there drops mint-on-session: the member is logged in, the shop
    // is on screen, and nothing is minted.
    couponRedirectMocks.session.current = null;
    mountMerchant("Resume Merchant", "merchant-resume");
    const navigate = webNavigationSpy();
    setPendingShopNowIntent("merchant-resume");

    const firstPaint = renderScreen();

    expect(peekPendingShopNowIntent("merchant-resume")).toEqual({});
    expect(couponRedirectMocks.mintUserTrackingLink).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    firstPaint.unmount();

    couponRedirectMocks.session.current = { access_token: "backend-jwt" };
    renderScreen();

    await waitFor(() => {
      expect(navigate).toHaveBeenCalledWith(MINTED);
    });
    expect(windowOpen).not.toHaveBeenCalled();
  });

  it("GGC-281 > authed Shop Now waits for session identity instead of guest shop", () => {
    couponRedirectMocks.session.current = null;
    mountMerchant("Wait Merchant", "merchant-wait");
    const navigate = webNavigationSpy();

    renderScreen();
    clickShopNow("Wait Merchant");

    expect(couponRedirectMocks.mintUserTrackingLink).not.toHaveBeenCalled();
    expect(couponRedirectMocks.routerPush).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    expect(peekPendingShopNowIntent("merchant-wait")).toBeNull();
  });

  it("#1405 > a bfcache restore clears the overlay so the next click-out still works", async () => {
    mountMerchant("Bfcache Merchant", "merchant-bfcache");
    const navigate = webNavigationSpy();

    renderScreen();
    clickShopNow("Bfcache Merchant");

    await waitFor(() => {
      expect(navigate).toHaveBeenCalledWith(MINTED);
    });
    // The overlay deliberately stays mounted THROUGH the navigation so the
    // member sees "Moving to ..." rather than a flash of the shop page.
    expect(
      screen.getByRole("alert", { name: "Moving to Bfcache Merchant" }),
    ).toBeTruthy();

    // iOS Safari Back restores this exact document, overlay state included.
    // Without the pageshow reset that is a permanently stuck overlay that
    // swallows every later tap.
    const pageshow = new Event("pageshow");
    Object.defineProperty(pageshow, "persisted", { value: true });
    act(() => {
      window.dispatchEvent(pageshow);
    });

    await waitFor(() => {
      expect(
        screen.queryByRole("alert", { name: "Moving to Bfcache Merchant" }),
      ).toBeNull();
    });

    navigate.mockClear();
    clickShopNow("Bfcache Merchant");
    await waitFor(() => {
      expect(navigate).toHaveBeenCalledWith(MINTED);
    });
  });

  it("#1405 > a non-persisted pageshow leaves an in-flight redirect alone", async () => {
    couponRedirectMocks.mintUserTrackingLink.mockImplementation(
      () => new Promise<string>(() => {}),
    );
    mountMerchant("Pending Merchant", "merchant-pending");

    renderScreen();
    clickShopNow("Pending Merchant");
    await screen.findByRole("alert", { name: "Moving to Pending Merchant" });

    const pageshow = new Event("pageshow");
    Object.defineProperty(pageshow, "persisted", { value: false });
    act(() => {
      window.dispatchEvent(pageshow);
    });

    expect(
      screen.getByRole("alert", { name: "Moving to Pending Merchant" }),
    ).toBeTruthy();
  });

  /*
   * #1398 — the defect. A member with a pending Terms revision gets 428
   * TERMS_REACCEPTANCE_REQUIRED from the mint. That is correctly not retryable
   * (#1359), but it used to render as `unrecoverable`: "Stay on GoGoCash and try
   * again later" — which is false. The member holds the key. And if they had
   * already dismissed the non-blocking reminder (#1361), nothing on this screen
   * could hand it back to them: a soft-lock out of every click-out.
   *
   * The wall must name the cause, offer the remedy, and still refuse the retry.
   */
  it("Shop Now > 428 consent gate > offers the Terms remedy instead of a dead end (#1398)", async () => {
    couponRedirectMocks.mintUserTrackingLink.mockImplementation(
      async ({
        onFallback,
      }: {
        onFallback?: (reason: string, detail?: unknown) => void;
      }) => {
        onFallback?.("terms_required", {
          status: 428,
          code: "TERMS_REACCEPTANCE_REQUIRED",
        });
        return null;
      },
    );
    merchantResourceState.data = {
      _id: "merchant-terms-gate",
      merchant_id: 7339,
      offer_name: "Consent Gate Merchant",
      offer_id: 339,
      tracking_link: "https://merchant.example/general-tracked",
    };
    merchantResourceState.source = "backend";
    // #1405 ported the merchant-open seam on web from react-native-web's
    // window.open to location.assign. Spying the old seam here would leave the
    // fail-closed assertion below passing vacuously — nothing calls it on web.
    const navigate = webNavigationSpy();

    renderScreen();
    fireEvent.click(
      screen.getByRole("button", { name: "Shop now at Consent Gate Merchant" }),
    );

    await screen.findByText("Accept the updated Terms");
    expect(screen.getByText(/updated Terms of Service/)).toBeTruthy();
    expect(screen.queryByText(/try again later/i)).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    // Still fail-closed: no untracked merchant bypass on a consent wall.
    // Both seams, because a consent wall must open the merchant through
    // neither the same-tab navigation nor a popup.
    expect(navigate).not.toHaveBeenCalled();
    expect(windowOpen).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Review Terms now" }));

    expect(legalPromptMocks.requestLegalAcceptancePrompt).toHaveBeenCalledTimes(
      1,
    );
    // The wall must come down BEFORE the gate presents. The overlay is zIndex
    // 100 and the notice layer is 80, and on react-native-web nothing between
    // them opens a stacking context — a surviving overlay would paint over the
    // very remedy the member just asked for.
    await waitFor(() =>
      expect(screen.queryByText("Accept the updated Terms")).toBeNull(),
    );
  });

  /*
   * #1398 — the remedy and the give-up have to be countable apart.
   *
   * #1398 was found because 18 click-outs were blocked; the whole case for this
   * wall is that the number falls. Both exits used to file
   * `cashback_activation_abandoned` with `last_stage: "mint_failed"`, so after
   * shipping, the member who took the remedy and the member who quit were the
   * same row and nothing could prove the wall converts.
   */
  it("Shop Now > 428 consent gate > the remedy tap is distinguishable from giving up (#1398)", async () => {
    await renderConsentWall();

    fireEvent.click(screen.getByRole("button", { name: "Review Terms now" }));

    const abandoned = capture.mock.calls.filter(
      (call) => call[0] === "cashback_activation_abandoned",
    );
    expect(abandoned).toHaveLength(1);
    expect(abandoned[0]?.[1]).toMatchObject({
      brand_id: "merchant-terms-gate",
      last_stage: "mint_failed_terms_review",
    });
    // The give-up stage must NOT be what the remedy files, or the two exits
    // stay indistinguishable in the funnel.
    expect(abandoned[0]?.[1]).not.toMatchObject({ last_stage: "mint_failed" });
  });

  it("Shop Now > 428 consent gate > 'Stay on GoGoCash' still files the give-up stage", async () => {
    await renderConsentWall();

    fireEvent.click(screen.getByRole("button", { name: "Stay on GoGoCash" }));

    const abandoned = capture.mock.calls.filter(
      (call) => call[0] === "cashback_activation_abandoned",
    );
    expect(abandoned).toHaveLength(1);
    expect(abandoned[0]?.[1]).toMatchObject({ last_stage: "mint_failed" });
  });

  /*
   * #1398 — the dead end, one layer down. `requestLegalAcceptancePrompt` is a
   * broadcast; if no gate is mounted it reaches nobody. Tearing the wall down
   * regardless left the member having tapped a remedy and observing NOTHING:
   * no notice, no wall, no toast. The wall must survive a request that went
   * nowhere, and the member must be told why.
   */
  it("Shop Now > 428 consent gate > keeps the wall and says so when nothing takes the request (#1398)", async () => {
    legalPromptMocks.requestLegalAcceptancePrompt.mockReturnValue(0);
    await renderConsentWall();

    fireEvent.click(screen.getByRole("button", { name: "Review Terms now" }));

    expect(
      screen.getByText(
        "We could not open the Terms right now. Please try again in a moment.",
      ),
    ).toBeTruthy();
    // The wall is the only thing on screen naming the cause — it stays.
    expect(screen.getByText("Accept the updated Terms")).toBeTruthy();
    // Nothing was abandoned: the member is still standing in front of the wall.
    expect(
      capture.mock.calls.some(
        (call) => call[0] === "cashback_activation_abandoned",
      ),
    ).toBe(false);
  });

  /** Drive Shop Now into a 428 consent wall and wait for it to render. */
  async function renderConsentWall() {
    couponRedirectMocks.mintUserTrackingLink.mockImplementation(
      async ({
        onFallback,
      }: {
        onFallback?: (reason: string, detail?: unknown) => void;
      }) => {
        onFallback?.("terms_required", {
          status: 428,
          code: "TERMS_REACCEPTANCE_REQUIRED",
        });
        return null;
      },
    );
    merchantResourceState.data = {
      _id: "merchant-terms-gate",
      merchant_id: 7339,
      offer_name: "Consent Gate Merchant",
      offer_id: 339,
      tracking_link: "https://merchant.example/general-tracked",
    };
    merchantResourceState.source = "backend";
    webNavigationSpy();

    renderScreen();
    fireEvent.click(
      screen.getByRole("button", { name: "Shop now at Consent Gate Merchant" }),
    );
    await screen.findByText("Accept the updated Terms");
  }

  describe("#1405 > salvaged click-out guards", () => {
    function deferMint() {
      let settle: (value: string | null) => void = () => {};
      couponRedirectMocks.mintUserTrackingLink.mockImplementation(
        () =>
          new Promise<string | null>((resolve) => {
            settle = resolve;
          }),
      );
      return (value: string | null) => settle(value);
    }

    it("retries a stalled redirect once, then offers try again and go back", async () => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout"],
        shouldAdvanceTime: true,
      });
      mountMerchant("Stalled Merchant", "merchant-stalled");
      const navigate = webNavigationSpy();

      renderScreen();
      clickShopNow("Stalled Merchant");
      await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));

      expect(
        screen.queryByRole("button", { name: "Stay on GoGoCash" }),
      ).toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(12_000);
      });
      await waitFor(() => expect(navigate).toHaveBeenCalledTimes(2));
      expect(
        capture.mock.calls.filter((call) => call[0] === "mint_retry_attempted"),
      ).toHaveLength(1);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(12_000);
      });

      expect(
        await screen.findByText(
          "The cashback link did not open. Try again, or go back.",
        ),
      ).toBeTruthy();
      expect(couponRedirectMocks.mintUserTrackingLink).toHaveBeenCalledTimes(2);
      await act(async () => {});
      fireEvent.click(screen.getByRole("button", { name: "Go back" }));
      expect(
        screen.queryByRole("alert", { name: "Moving to Stalled Merchant" }),
      ).toBeNull();
      expect(
        capture.mock.calls.some(
          (call) =>
            call[0] === "cashback_activation_abandoned" &&
            call[1].last_stage === "redirect_stalled",
        ),
      ).toBe(true);
      expect(
        capture.mock.calls.some(
          (call) =>
            call[0] === "mint_retry_failed" &&
            call[1].stage === "redirect_stalled" &&
            call[1].reason === "redirect_timeout",
        ),
      ).toBe(true);
    });

    it("does not mint again while the first mint is still running", async () => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout"],
        shouldAdvanceTime: true,
      });
      mountMerchant("Pending Merchant", "merchant-pending-mint");
      const settleMint = deferMint();

      renderScreen();
      clickShopNow("Pending Merchant");
      await screen.findByRole("alert", { name: "Moving to Pending Merchant" });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(12_000);
      });

      expect(
        await screen.findByRole("button", { name: "Stay on GoGoCash" }),
      ).toBeTruthy();
      expect(couponRedirectMocks.mintUserTrackingLink).toHaveBeenCalledTimes(1);
      expect(
        capture.mock.calls.some((call) => call[0] === "mint_retry_attempted"),
      ).toBe(false);
      settleMint(null);
    });

    // #5242: the stall timer used to count from the tap, so a mint
    // that settled late made a navigation that had only just started look
    // stalled: a second mint and a second location.assign over a live
    // navigation. It must count from the navigation.
    it("counts a stall from the navigation, not from the tap (#5242)", async () => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout"],
        shouldAdvanceTime: true,
      });
      mountMerchant("Late Mint Merchant", "merchant-late-mint");
      let settleFirstMint: (value: string | null) => void = () => {};
      couponRedirectMocks.mintUserTrackingLink.mockImplementationOnce(
        () =>
          new Promise<string | null>((resolve) => {
            settleFirstMint = resolve;
          }),
      );
      const navigate = webNavigationSpy();

      renderScreen();
      clickShopNow("Late Mint Merchant");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(8_000);
      });
      await act(async () => settleFirstMint(MINTED));
      await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));

      // 12.5 s after the tap, 4.5 s after the navigation: not a stall yet.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4_500);
      });
      expect(navigate).toHaveBeenCalledTimes(1);
      expect(couponRedirectMocks.mintUserTrackingLink).toHaveBeenCalledTimes(1);
      expect(
        capture.mock.calls.some((call) => call[0] === "mint_retry_attempted"),
      ).toBe(false);

      // 12.5 s after the navigation and the page is still here: one retry.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(8_000);
      });
      await waitFor(() => expect(navigate).toHaveBeenCalledTimes(2));
      expect(couponRedirectMocks.mintUserTrackingLink).toHaveBeenCalledTimes(2);
      expect(
        capture.mock.calls.filter(
          (call) =>
            call[0] === "mint_retry_attempted" &&
            call[1].stage === "redirect_stalled" &&
            call[1].reason === "redirect_timeout",
        ),
      ).toHaveLength(1);
    });

    it("never mints again on the stall timer while the page is hidden (#5242)", async () => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout"],
        shouldAdvanceTime: true,
      });
      mountMerchant("Hidden Tab Merchant", "merchant-hidden-tab");
      const navigate = webNavigationSpy();
      const visibility = vi
        .spyOn(document, "visibilityState", "get")
        .mockReturnValue("hidden");

      renderScreen();
      clickShopNow("Hidden Tab Merchant");
      await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(12_500);
      });

      expect(couponRedirectMocks.mintUserTrackingLink).toHaveBeenCalledTimes(1);
      expect(navigate).toHaveBeenCalledTimes(1);
      expect(
        capture.mock.calls.some((call) => call[0] === "mint_retry_attempted"),
      ).toBe(false);
      expect(
        screen.getByRole("button", { name: "Stay on GoGoCash" }),
      ).toBeTruthy();
      visibility.mockRestore();
    });

    // #5242 review N1: a browser can hand the merchant link to the merchant's
    // app and keep this page. Coming back must never mint or navigate again.
    it("never mints again after the tab was hidden and came back before the stall timer (#5242 review N1)", async () => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout"],
        shouldAdvanceTime: true,
      });
      mountMerchant("Returned Tab Merchant", "merchant-returned-tab");
      const navigate = webNavigationSpy();
      let shown: DocumentVisibilityState = "visible";
      const visibility = vi
        .spyOn(document, "visibilityState", "get")
        .mockImplementation(() => shown);

      renderScreen();
      clickShopNow("Returned Tab Merchant");
      await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));
      shown = "hidden";
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      shown = "visible";
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(12_500);
      });

      expect(couponRedirectMocks.mintUserTrackingLink).toHaveBeenCalledTimes(1);
      expect(navigate).toHaveBeenCalledTimes(1);
      expect(
        capture.mock.calls.some((call) => call[0] === "mint_retry_attempted"),
      ).toBe(false);
      visibility.mockRestore();
    });

    it("never mints again when the tab comes back after the stall timer and the screen re-renders (#5242 review N1)", async () => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout"],
        shouldAdvanceTime: true,
      });
      mountMerchant("Rerender Tab Merchant", "merchant-rerender-tab");
      const navigate = webNavigationSpy();
      let shown: DocumentVisibilityState = "visible";
      const visibility = vi
        .spyOn(document, "visibilityState", "get")
        .mockImplementation(() => shown);
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const tree = () =>
        createElement(
          QueryClientProvider,
          { client },
          createElement(
            ToastProvider,
            {},
            createElement(CustomerShopDetailScreen, {}),
          ),
        );

      const view = render(tree());
      clickShopNow("Rerender Tab Merchant");
      await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));
      shown = "hidden";
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(12_500);
      });
      shown = "visible";
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      act(() => {
        view.rerender(tree());
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(12_500);
      });

      expect(couponRedirectMocks.mintUserTrackingLink).toHaveBeenCalledTimes(1);
      expect(navigate).toHaveBeenCalledTimes(1);
      expect(
        capture.mock.calls.some((call) => call[0] === "mint_retry_attempted"),
      ).toBe(false);
      visibility.mockRestore();
    });

    it("a re-render does not restart the stall timer: it still fires 12 s after the navigation (#5242 review N1)", async () => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout"],
        shouldAdvanceTime: true,
      });
      mountMerchant("Steady Timer Merchant", "merchant-steady-timer");
      const navigate = webNavigationSpy();
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const tree = () =>
        createElement(
          QueryClientProvider,
          { client },
          createElement(
            ToastProvider,
            {},
            createElement(CustomerShopDetailScreen, {}),
          ),
        );

      const view = render(tree());
      clickShopNow("Steady Timer Merchant");
      await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6_000);
      });
      act(() => {
        view.rerender(tree());
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6_500);
      });

      // Visible and still here 12.5 s after the navigation: the one stall
      // retry ran on time, not 12 s after the re-render.
      expect(
        capture.mock.calls.some((call) => call[0] === "mint_retry_attempted"),
      ).toBe(true);
    });

    it("never mints again when the stall timer fires long after the navigation (#5242 review N1)", async () => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout"],
        shouldAdvanceTime: true,
      });
      mountMerchant("Late Timer Merchant", "merchant-late-timer");
      const navigate = webNavigationSpy();

      renderScreen();
      clickShopNow("Late Timer Merchant");
      await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));
      // A frozen timer runs a minute late, when the page shows again.
      const realNow = Date.now();
      const clock = vi.spyOn(Date, "now").mockReturnValue(realNow + 60_000);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(12_500);
      });
      clock.mockRestore();

      expect(couponRedirectMocks.mintUserTrackingLink).toHaveBeenCalledTimes(1);
      expect(navigate).toHaveBeenCalledTimes(1);
      expect(
        capture.mock.calls.some((call) => call[0] === "mint_retry_attempted"),
      ).toBe(false);
    });

    it("never mints again for a click-out whose route changed after the navigation (#5242)", async () => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout"],
        shouldAdvanceTime: true,
      });
      mountMerchant("Moved Route Merchant", "merchant-moved-route");
      const navigate = webNavigationSpy();
      const startedAt = `${window.location.pathname}${window.location.search}`;

      renderScreen();
      clickShopNow("Moved Route Merchant");
      await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));
      window.history.replaceState({}, "", "/shop/some-other-shop");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(12_500);
      });
      window.history.replaceState({}, "", startedAt);

      expect(couponRedirectMocks.mintUserTrackingLink).toHaveBeenCalledTimes(1);
      expect(navigate).toHaveBeenCalledTimes(1);
      expect(
        capture.mock.calls.some((call) => call[0] === "mint_retry_attempted"),
      ).toBe(false);
    });

    // #5242: "Stay on GoGoCash" while the mint is still running ends
    // the attempt. A failure that arrived later used to start the automatic
    // retry, re-open the overlay and send the member to the merchant.
    it("Stay on GoGoCash ends the attempt: a late failure does not retry (#5242)", async () => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout"],
        shouldAdvanceTime: true,
      });
      mountMerchant("Dismissed Merchant", "merchant-dismissed");
      let failMint: () => void = () => {};
      couponRedirectMocks.mintUserTrackingLink.mockImplementationOnce(
        ({ onFallback }: { onFallback?: (reason: string) => void }) =>
          new Promise<string | null>((resolve) => {
            failMint = () => {
              onFallback?.("timeout");
              resolve(null);
            };
          }),
      );
      const navigate = webNavigationSpy();

      renderScreen();
      clickShopNow("Dismissed Merchant");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(12_000);
      });
      await act(async () => {});
      fireEvent.click(screen.getByRole("button", { name: "Stay on GoGoCash" }));
      await act(async () => failMint());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });

      expect(couponRedirectMocks.mintUserTrackingLink).toHaveBeenCalledTimes(1);
      expect(navigate).not.toHaveBeenCalled();
      expect(
        screen.queryByRole("alert", { name: "Moving to Dismissed Merchant" }),
      ).toBeNull();
      expect(screen.queryByText("Cashback tracking unavailable")).toBeNull();
      expect(
        capture.mock.calls.some((call) => call[0] === "mint_retry_attempted"),
      ).toBe(false);
      // The mint's failure is still recorded, and the attempt is filed once.
      expect(
        capture.mock.calls.some(
          (call) =>
            call[0] === "affiliate_link_failed" &&
            call[1].failure_reason === "timeout",
        ),
      ).toBe(true);
      const abandoned = capture.mock.calls.filter(
        (call) => call[0] === "cashback_activation_abandoned",
      );
      expect(abandoned).toHaveLength(1);
      expect(abandoned[0]?.[1]).toMatchObject({
        last_stage: "redirect_stalled",
      });
    });

    it("Stay on GoGoCash ends the attempt: a link minted later never opens (#5242)", async () => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout"],
        shouldAdvanceTime: true,
      });
      mountMerchant("Late Link Merchant", "merchant-late-link");
      const settleMint = deferMint();
      const navigate = webNavigationSpy();

      renderScreen();
      clickShopNow("Late Link Merchant");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(12_000);
      });
      await act(async () => {});
      fireEvent.click(screen.getByRole("button", { name: "Stay on GoGoCash" }));
      await act(async () => settleMint(MINTED));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });

      expect(navigate).not.toHaveBeenCalled();
      expect(
        capture.mock.calls.some((call) => call[0] === "affiliate_link_opened"),
      ).toBe(false);
      expect(
        screen.queryByRole("alert", { name: "Moving to Late Link Merchant" }),
      ).toBeNull();
    });

    // #5242: a failure is recorded on its own attempt: a late
    // fallback from an attempt the member closed must not relabel the wall of
    // the attempt on screen now, nor tear that attempt down.
    it("a late failure from a closed attempt never steers the next attempt (#5242)", async () => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout"],
        shouldAdvanceTime: true,
      });
      mountMerchant("Relabel Merchant", "merchant-relabel");
      let failFirstMint: () => void = () => {};
      let settleSecondMint: (value: string | null) => void = () => {};
      couponRedirectMocks.mintUserTrackingLink
        .mockImplementationOnce(
          ({ onFallback }: { onFallback?: (reason: string) => void }) =>
            new Promise<string | null>((resolve) => {
              failFirstMint = () => {
                onFallback?.("timeout");
                resolve(null);
              };
            }),
        )
        .mockImplementationOnce(
          () =>
            new Promise<string | null>((resolve) => {
              settleSecondMint = resolve;
            }),
        );
      webNavigationSpy();

      renderScreen();
      clickShopNow("Relabel Merchant");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(12_000);
      });
      await act(async () => {});
      fireEvent.click(screen.getByRole("button", { name: "Stay on GoGoCash" }));
      await act(async () => {});
      clickShopNow("Relabel Merchant");
      await act(async () => failFirstMint());
      // The second mint returns no link and names no reason: the honest wall.
      await act(async () => settleSecondMint(null));

      expect(
        await screen.findByText(
          "Cashback tracking could not be activated. Stay on GoGoCash and try again later.",
        ),
      ).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
      expect(couponRedirectMocks.mintUserTrackingLink).toHaveBeenCalledTimes(2);
      expect(
        capture.mock.calls.some((call) => call[0] === "mint_retry_attempted"),
      ).toBe(false);
      expect(
        capture.mock.calls.some(
          (call) =>
            call[0] === "cashback_activation_abandoned" &&
            call[1].last_stage === "redirect_left_screen",
        ),
      ).toBe(false);
    });

    it("never navigates after the member leaves the shop screen", async () => {
      mountMerchant("Orphan Merchant", "merchant-orphan");
      const settleMint = deferMint();
      const navigate = webNavigationSpy();

      const view = renderScreen();
      clickShopNow("Orphan Merchant");
      await screen.findByRole("alert", { name: "Moving to Orphan Merchant" });
      view.unmount();
      await act(async () => settleMint(MINTED));

      expect(navigate).not.toHaveBeenCalled();
      expect(
        capture.mock.calls.some(
          (call) =>
            call[0] === "cashback_activation_abandoned" &&
            call[1].last_stage === "redirect_left_screen",
        ),
      ).toBe(true);
    });

    it("clears rather than hijacks a shop route that changes during mint", async () => {
      mountMerchant("Route Merchant", "merchant-route");
      const settleMint = deferMint();
      const navigate = webNavigationSpy();
      const startedAt = `${window.location.pathname}${window.location.search}`;

      renderScreen();
      clickShopNow("Route Merchant");
      await screen.findByRole("alert", { name: "Moving to Route Merchant" });
      window.history.replaceState({}, "", "/shop/some-other-shop");
      await act(async () => settleMint(MINTED));
      window.history.replaceState({}, "", startedAt);

      expect(navigate).not.toHaveBeenCalled();
      expect(
        screen.queryByRole("alert", { name: "Moving to Route Merchant" }),
      ).toBeNull();
    });

    it("reports an account switch that refuses the previous member's link", async () => {
      mountMerchant("Switched Merchant", "merchant-switched");
      const settleMint = deferMint();
      const navigate = webNavigationSpy();

      renderScreen();
      clickShopNow("Switched Merchant");
      await screen.findByRole("alert", { name: "Moving to Switched Merchant" });
      couponRedirectMocks.session.current = {
        access_token: "someone-elses-jwt",
        _id: "6a49f3e6ce2e0da81d6dc999",
      };
      await act(async () => settleMint(MINTED));

      expect(navigate).not.toHaveBeenCalled();
      expect(
        capture.mock.calls.some(
          (call) =>
            call[0] === "affiliate_link_failed" &&
            call[1].failure_stage === "open" &&
            call[1].failure_reason === "session_identity_changed",
        ),
      ).toBe(true);
      expect(captureHandledException).toHaveBeenCalledWith(
        expect.objectContaining({
          message: "affiliate_open_failed:session_identity_changed",
        }),
        expect.objectContaining({
          $exception_fingerprint:
            "affiliate_open_failed:session_identity_changed",
        }),
      );
    });
  });

  describe("#1405 > native foreground safety net", () => {
    function captureAppStateHandler() {
      let handler: ((next: string) => void) | null = null;
      vi.spyOn(AppState, "addEventListener").mockImplementation(((
        type: string,
        next: (state: string) => void,
      ) => {
        if (type === "change") handler = next;
        return { remove: () => {} };
      }) as never);
      return (next: string) => handler?.(next);
    }

    beforeEach(() => {
      platformState.OS = "ios";
    });

    it("clears a handed-off overlay when the app returns active", async () => {
      mountMerchant("Return Merchant", "merchant-native-return");
      const getHandler = captureAppStateHandler();
      vi.spyOn(Linking, "openURL").mockImplementation(
        () => new Promise<boolean>(() => {}),
      );

      renderScreen();
      clickShopNow("Return Merchant");
      await screen.findByRole("alert", { name: "Moving to Return Merchant" });
      act(() => getHandler("active"));

      await waitFor(() => {
        expect(
          screen.queryByRole("alert", { name: "Moving to Return Merchant" }),
        ).toBeNull();
      });
    });

    it("does not cancel a mint that has not handed off yet", async () => {
      mountMerchant("Inflight Merchant", "merchant-native-inflight");
      const getHandler = captureAppStateHandler();
      couponRedirectMocks.mintUserTrackingLink.mockImplementation(
        () => new Promise<string>(() => {}),
      );

      renderScreen();
      clickShopNow("Inflight Merchant");
      await screen.findByRole("alert", { name: "Moving to Inflight Merchant" });
      act(() => getHandler("active"));

      expect(
        screen.getByRole("alert", { name: "Moving to Inflight Merchant" }),
      ).toBeTruthy();
    });

    // #5242: openURL is still in flight, so the stall timer must
    // not start a second mint and a second open (which would also clear the
    // second attempt's single-flight flag when the first open resolves).
    it("an open still in flight shows Stay on GoGoCash and never mints again (#5242)", async () => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout"],
        shouldAdvanceTime: true,
      });
      mountMerchant("Slow Open Merchant", "merchant-native-slow-open");
      captureAppStateHandler();
      const openURL = vi
        .spyOn(Linking, "openURL")
        .mockImplementation(() => new Promise<boolean>(() => {}));

      renderScreen();
      clickShopNow("Slow Open Merchant");
      await waitFor(() => expect(openURL).toHaveBeenCalledTimes(1));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(12_500);
      });

      expect(couponRedirectMocks.mintUserTrackingLink).toHaveBeenCalledTimes(1);
      expect(openURL).toHaveBeenCalledTimes(1);
      expect(
        capture.mock.calls.some((call) => call[0] === "mint_retry_attempted"),
      ).toBe(false);
      expect(
        screen.getByRole("button", { name: "Stay on GoGoCash" }),
      ).toBeTruthy();
    });
  });

  describe("WebMCP confirm sheet (flag on)", () => {
    const groceryId = "brand-grocery-galaxy-1001";

    beforeEach(() => {
      vi.stubEnv("EXPO_PUBLIC_ENABLE_WEBMCP", "1");
      resetWebMcpSessionForTests([
        {
          id: groceryId,
          brand: "Grocery Galaxy",
          cashback: "26.5%",
          category: "others",
          href: `/shop/${groceryId}`,
        },
      ]);
    });

    afterEach(() => {
      vi.unstubAllEnvs();
      resetWebMcpSessionForTests();
    });

    it("does not show the confirm sheet until stage_activate", () => {
      renderScreen();
      expect(screen.queryByText("Confirm cashback tracking")).toBeNull();
    });

    it("given a staged match > then the sheet waits for the human and confirm mints", async () => {
      const session = getWebMcpSession();
      expect(session.matchShop({ shopId: groceryId }).ok).toBe(true);
      expect(session.stageActivate({ shopId: groceryId }).ok).toBe(true);

      renderScreen();
      expect(screen.getByText("Confirm cashback tracking")).toBeTruthy();
      expect(screen.getByText("Turn on tracking")).toBeTruthy();
      expect(couponRedirectMocks.mintUserTrackingLink).not.toHaveBeenCalled();

      fireEvent.click(screen.getByText("Turn on tracking"));

      expect(couponRedirectMocks.mintUserTrackingLink).toHaveBeenCalled();
      await waitFor(() => {
        expect(session.getSnapshot().mintedShopId).toBe(groceryId);
      });
    });

    it("given Keep browsing > then the sheet dismisses and nothing is minted", () => {
      const session = getWebMcpSession();
      session.matchShop({ shopId: groceryId });
      session.stageActivate({ shopId: groceryId });

      renderScreen();
      fireEvent.click(screen.getByText("Keep browsing"));

      expect(screen.queryByText("Confirm cashback tracking")).toBeNull();
      expect(couponRedirectMocks.mintUserTrackingLink).not.toHaveBeenCalled();
      expect(session.getSnapshot().mintedShopId).toBeNull();
    });

    // The opener this screen installs re-runs Shop Now for ITS shop, so it may
    // only fire for the shop the shopper confirmed, and only once.
    it("given another shop was confirmed and minted > then this screen's opener refuses and mints nothing", async () => {
      const otherId = "brand-other-mart-2002";
      const session = resetWebMcpSessionForTests([
        {
          id: groceryId,
          brand: "Grocery Galaxy",
          cashback: "26.5%",
          category: "others",
          href: `/shop/${groceryId}`,
        },
        {
          id: otherId,
          brand: "Other Mart",
          cashback: "3%",
          category: "others",
          href: `/shop/${otherId}`,
        },
      ]);
      renderScreen();
      expect(session.matchShop({ shopId: otherId }).ok).toBe(true);
      expect(session.stageActivate({ shopId: otherId }).ok).toBe(true);
      expect(session.confirmActivate(otherId).ok).toBe(true);
      session.markMinted(otherId);

      let result: unknown;
      await act(async () => {
        result = await executeSiteTool(session, "open_tracked_checkout");
      });

      expect(result).toMatchObject({ ok: false });
      expect(couponRedirectMocks.mintUserTrackingLink).not.toHaveBeenCalled();
    });

    it("given the shopper confirmed this shop > then open_tracked_checkout re-runs Shop Now once and a second call is refused", async () => {
      const session = getWebMcpSession();
      session.matchShop({ shopId: groceryId });
      session.stageActivate({ shopId: groceryId });
      renderScreen();

      fireEvent.click(screen.getByText("Turn on tracking"));
      await waitFor(() => {
        expect(session.getSnapshot().mintedShopId).toBe(groceryId);
      });
      expect(couponRedirectMocks.mintUserTrackingLink).toHaveBeenCalledTimes(1);

      let first: unknown;
      await act(async () => {
        first = await executeSiteTool(session, "open_tracked_checkout");
      });
      expect(first).toEqual({ ok: true, shopId: groceryId });
      expect(couponRedirectMocks.mintUserTrackingLink).toHaveBeenCalledTimes(2);

      let second: unknown;
      await act(async () => {
        second = await executeSiteTool(session, "open_tracked_checkout");
      });
      expect(second).toMatchObject({ ok: false });
      expect(couponRedirectMocks.mintUserTrackingLink).toHaveBeenCalledTimes(2);
    });
  });
});

// The shop page decides where the GoGoCash-vs-Shopback comparison lives from
// the LISTED rates: a card in the hero (plus a "Best rate now" tag on the rail)
// when we match or beat Shopback, one quiet line under the tracking steps when
// Shopback lists more. Both flags must hold for either to render.
describe("GoGoCompare placement on the shop page", () => {
  const SHOP_ID = "6a49f3e6ce2e0da81d6dc375";

  function liveCompareOffer(input: {
    ours?: string;
    shopback?: {
      platform?: "shopback" | "magpie";
      rate: number;
      caveat?: "none" | "in_app_only" | "web_excluded";
    } | null;
  }) {
    merchantResourceState.source = "backend";
    merchantResourceState.status = "ready";
    merchantResourceState.data = {
      _id: SHOP_ID,
      offer_name: "Shopee Affiliate Program",
      offer_name_display: "Shopee",
      // #3129 — our listed rate is the member rate (commission_store); the
      // partner's own commissions are never compared or shown.
      ...(input.ours ? { commission_store: input.ours } : {}),
      tracking_link: "https://tracking.example/shopee",
      ...(input.shopback
        ? {
            competitor_rate_labels: [
              {
                platform: input.shopback.platform ?? "shopback",
                net_rate_percent: input.shopback.rate,
                as_of: "2026-09-01",
                caveat: input.shopback.caveat ?? "in_app_only",
              },
            ],
          }
        : {}),
    };
  }

  /** True when `later` comes after `earlier` in document order. */
  const precedes = (earlier: Element, later: Element) =>
    (earlier.compareDocumentPosition(later) &
      Node.DOCUMENT_POSITION_FOLLOWING) !==
    0;

  const expectNothingRendered = () => {
    expect(screen.queryByText("Compare prices across apps")).toBeNull();
    expect(screen.queryByTestId("shop-detail-best-rate-tag")).toBeNull();
    expect(screen.queryByTestId("shop-compare-section")).toBeNull();
    expect(screen.queryByText("GoGoCompare")).toBeNull();
  };

  beforeEach(() => {
    // This block runs after ~80 tests that leave platform, auth and resource
    // state behind; reset the same things the main block's beforeEach does.
    platformState.OS = "web";
    vi.restoreAllMocks();
    couponRedirectMocks.auth.isAuthed = true;
    couponRedirectMocks.auth.ready = true;
    merchantResourceState.data = null;
    merchantResourceState.status = "ready";
    merchantResourceState.source = "fixtures";
    couponResourceState.data = null;
    couponResourceState.status = "empty";
    couponResourceState.source = "fixtures";
    compareState.live = true;
  });

  afterEach(() => {
    compareState.live = false;
    vi.unstubAllEnvs();
  });

  it("lose > Shopback lists more > a named GoGoCompare section, card gone from the hero", () => {
    liveCompareOffer({ ours: "0.29%", shopback: { rate: 10 } });
    renderScreen();

    expect(screen.queryByText("Compare prices across apps")).toBeNull();
    expect(screen.queryByTestId("shop-detail-best-rate-tag")).toBeNull();

    const section = screen.getByTestId("shop-compare-section");
    expect(section.textContent).toContain("GoGoCompare");
    // Both rates are the comparison, so both are visible from the start...
    expect(section.textContent).toContain("GoGoCash");
    expect(section.textContent).toContain("0.29%");
    expect(section.textContent).toContain("10%");
    const rgb = (el: Element) =>
      (getComputedStyle(el).color.match(/[\d.]+/g) ?? []).slice(0, 3).join(",");
    const hexRgb = (hex: string) =>
      [0, 2, 4]
        .map((i) => parseInt(hex.replace("#", "").slice(i, i + 2), 16))
        .join(",");
    const ourRate = screen.getByTestId("shop-compare-our-rate");
    const theirRate = screen.getByTestId("shop-compare-their-rate");
    const asOf = screen.getByTestId("shop-compare-as-of");
    expect(ourRate.textContent).toBe("0.29%");
    expect(theirRate.textContent).toBe("10%");
    // Brand CI on our rate; the competitor rate shares the as-of caption colour.
    expect(rgb(ourRate)).toBe(hexRgb(lightColors.primary));
    expect(rgb(theirRate)).toBe(rgb(asOf));
    // ...but the competitor is unnamed until the member asks.
    expect(section.textContent).toContain("Other");
    expect(section.textContent).not.toContain("Shopback");
    expect(section.textContent).toContain("as of date 1/9");
    expect(section.textContent).toContain("in-app only");
    // No call to action: the paste-and-rank page is retired.
    expect(screen.queryByRole("link", { name: /GoGoCompare/ })).toBeNull();
    expect(screen.queryByRole("link", { name: /Rank this shop/ })).toBeNull();

    // Its own section above the tracking strip and referral card.
    expect(precedes(section, screen.getByText("Cashback Tracking Period"))).toBe(
      true,
    );
    expect(precedes(section, screen.getByText("Confirm"))).toBe(true);
    expect(precedes(section, screen.getByText("10% Cashback Bonus"))).toBe(true);
    expect(precedes(screen.getByText("Cashback up to"), section)).toBe(true);
  });

  it("lose > tapping Other names the platform and keeps both rates", () => {
    liveCompareOffer({ ours: "0.29%", shopback: { rate: 10 } });
    renderScreen();

    const toggle = screen.getByTestId("shop-compare-other-toggle");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.textContent).toContain("Other");

    fireEvent.click(toggle);

    const section = screen.getByTestId("shop-compare-section");
    expect(screen.getByTestId("shop-compare-other-revealed").textContent).toBe(
      "Shopback",
    );
    expect(section.textContent).not.toContain("Other");
    // The reveal never touches the rates.
    expect(section.textContent).toContain("0.29%");
    expect(section.textContent).toContain("10%");
  });

  it("lose > the eye toggles the platform back off again", () => {
    liveCompareOffer({ ours: "0.29%", shopback: { rate: 10 } });
    renderScreen();

    const toggle = screen.getByTestId("shop-compare-other-toggle");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByTestId("shop-compare-other-revealed")).toBeTruthy();

    fireEvent.click(toggle);

    // Back to anonymous: the control survives, so this is not a one-way door.
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTestId("shop-compare-other-revealed")).toBeNull();
    expect(toggle.textContent).toContain("Other");

    const section = screen.getByTestId("shop-compare-section");
    expect(section.textContent).toContain("0.29%");
    expect(section.textContent).toContain("10%");
  });

  // react-native-web drops accessibilityHint entirely, so the tap affordance
  // has to reach a screen reader through the accessible NAME or not at all.
  it("lose > the Other control announces what the tap does", () => {
    liveCompareOffer({ ours: "0.29%", shopback: { rate: 10 } });
    renderScreen();

    const toggle = screen.getByTestId("shop-compare-other-toggle");
    expect(toggle.getAttribute("aria-label")).toBe(
      "Other · Tap to see the platform",
    );

    // Revealed, the same control has to announce the opposite action.
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-label")).toBe(
      "Shopback · Tap to hide the platform",
    );
  });

  it("win > our listed rate beats Shopback > card shows above tracking period and the rail carries the Best rate tag", () => {
    liveCompareOffer({ ours: "12%", shopback: { rate: 10 } });
    renderScreen();

    const heading = screen.getByText("Compare prices across apps");
    // The hero card names the platform outright; only the demoted section hides it.
    expect(screen.getByText("Shopback")).toBeTruthy();
    expect(screen.queryByTestId("shop-compare-other-toggle")).toBeNull();
    expect(screen.queryByRole("link", { name: /Rank this shop/ })).toBeNull();
    expect(screen.queryByTestId("shop-compare-section")).toBeNull();

    const tag = screen.getByTestId("shop-detail-best-rate-tag");
    expect(tag.textContent).toBe("Best rate now");
    // Card above tracking section, tag in the rail's tag row, both above the tracking section.
    const tracking = screen.getByText("Cashback Tracking Period");
    expect(precedes(screen.getByText("Cashback up to"), tag)).toBe(true);
    expect(precedes(tag, heading)).toBe(true);
    expect(precedes(heading, tracking)).toBe(true);
  });

  it("tie > an equal listed rate still counts as the best rate", () => {
    liveCompareOffer({ ours: "10%", shopback: { rate: 10 } });
    renderScreen();

    expect(screen.getByText("Compare prices across apps")).toBeTruthy();
    expect(screen.getByTestId("shop-detail-best-rate-tag")).toBeTruthy();
    expect(screen.queryByTestId("shop-compare-section")).toBeNull();
  });

  it("no competitor > no Shopback rate saved > nothing renders", () => {
    liveCompareOffer({ ours: "12%", shopback: null });
    renderScreen();

    expectNothingRendered();
  });

  it("magpie-only labels are not a Shopback comparison", () => {
    liveCompareOffer({ ours: "12%", shopback: { platform: "magpie", rate: 15 } });
    renderScreen();

    expectNothingRendered();
  });

  it("unknown > our headline is unreadable > never shows a competitor rate in the hero", () => {
    liveCompareOffer({ shopback: { rate: 10 } });
    renderScreen();

    expect(screen.queryByText("Compare prices across apps")).toBeNull();
    expect(screen.queryByTestId("shop-detail-best-rate-tag")).toBeNull();
    const section = screen.getByTestId("shop-compare-section");
    expect(section.textContent).toContain("Other");
    expect(section.textContent).toContain("10%");
  });

  it("caveat 'none' > the line ends after the as-of date", () => {
    liveCompareOffer({ ours: "0.29%", shopback: { rate: 10, caveat: "none" } });
    renderScreen();

    const section = screen.getByTestId("shop-compare-section");
    expect(section.textContent).toContain("as of date 1/9");
    expect(section.textContent).not.toContain("in-app only");
    expect(section.textContent).not.toContain("·  ");
  });

  it("caveat 'web_excluded' > the line carries the website-orders wording", () => {
    liveCompareOffer({
      ours: "0.29%",
      shopback: { rate: 10, caveat: "web_excluded" },
    });
    renderScreen();

    expect(
      screen.getByTestId("shop-compare-section").textContent,
    ).toContain("website orders excluded");
  });

  it("market chrome off > nothing renders in either place", () => {
    compareState.live = false;
    liveCompareOffer({ ours: "12%", shopback: { rate: 10 } });
    renderScreen();
    expectNothingRendered();
  });

  it("client flag off > nothing renders even with market chrome live", () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_COMPARE", "0");
    liveCompareOffer({ ours: "0.29%", shopback: { rate: 10 } });
    renderScreen();
    expectNothingRendered();
  });
});
