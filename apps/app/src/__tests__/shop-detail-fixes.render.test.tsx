import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Shop detail defects fixed alongside FE-040b (both variants share the
 * controller): the referral "Share now" claimed "Copied" while copying nothing,
 * and category-policy terms ignored the member's language.
 *
 * Harness copied from shop-detail-v2.render.test.tsx — the v2 (Gojek-pattern) shop detail body re-runs the critical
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
  routerPush: vi.fn(),
  session: {
    current: { access_token: "backend-jwt" } as { access_token: string; _id?: string } | null,
  },
}));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("expo-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("expo-router")>();
  const router = { ...actual.router, push: mocks.routerPush };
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


const shareState = vi.hoisted(() => ({ copied: [] as string[], ok: true, locale: "en" as "en" | "th" | "vi" }));
vi.mock("@mobile/lib/clipboard", () => ({
  copyToClipboard: async (value: string) => {
    shareState.copied.push(value);
    return shareState.ok;
  },
}));
vi.mock("@mobile/auth/useReferralInviteLink", () => ({
  useReferralInviteLink: () => ({
    displayLink: "gogocash.co/?ref=PLOY42",
    inviteUrl: "https://gogocash.co/?ref=PLOY42",
    referralCode: "PLOY42",
  }),
}));
vi.mock("@mobile/i18n/LocaleProvider", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/i18n/LocaleProvider")>();
  const value = () => ({
    locale: shareState.locale,
    region: "TH",
    regionSource: "default",
    setLocale: () => {},
    setRegion: () => {},
  });
  return { ...actual, useLocale: value, useRegion: value };
});

const analyticsSpy = vi.hoisted(() => ({ opened: vi.fn() }));
vi.mock("@mobile/analytics/events", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/analytics/events")>();
  return {
    ...actual,
    trackAffiliateLinkOpened: (...args: Parameters<typeof actual.trackAffiliateLinkOpened>) => {
      analyticsSpy.opened(...args);
      return actual.trackAffiliateLinkOpened(...args);
    },
  };
});

import { ToastProvider } from "@mobile/components/Toast";
import { resetSessionEntrances } from "@mobile/components/v2/useSessionEntrance";
import { CustomerShellContext } from "@mobile/navigation/CustomerShellProvider";
import { CustomerShopDetailScreen } from "@mobile/screens/CustomerShopDetailScreen";

const DEFAULT_WINDOW_WIDTH = window.innerWidth;

function setViewportWidth(width: number) {
  Object.defineProperty(document.documentElement, "clientWidth", { configurable: true, value: width });
  act(() => window.dispatchEvent(new Event("resize")));
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width, writable: true });
}

function renderShop(variant: "legacy" | "v2" = "v2") {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(
        ToastProvider,
        {},
        createElement(CustomerShellContext.Provider, { value: variant }, createElement(CustomerShopDetailScreen, {})),
      ),
    ),
  );
}

function mountMerchant(extra: Record<string, unknown> = {}) {
  merchantState.data = {
    _id: "66e1b0a1c0de000000000001",
    merchant_id: 7339,
    offer_name: "Siam Mall Online",
    offer_id: 339,
    commissions: [{ Commission: "4%" }],
    tracking_link: "https://merchant.example/general-tracked",
    ...extra,
  };
  merchantState.source = "backend";
}

beforeEach(() => {
  platformState.OS = "web";
  setViewportWidth(390);
  resetSessionEntrances();
  shareState.copied.length = 0;
  shareState.ok = true;
  shareState.locale = "en";
  policyState.data = null;
  mocks.auth.isAuthed = true;
  mocks.auth.ready = true;
});

afterEach(() => {
  setViewportWidth(DEFAULT_WINDOW_WIDTH);
});

describe.each(["v2", "legacy"] as const)("shop detail (%s) referral Share now", (variant) => {
  it("copies the member's own invite link, then confirms", async () => {
    mountMerchant();
    renderShop(variant);
    fireEvent.click(screen.getByRole("button", { name: /Share now/ }));
    await waitFor(() => expect(shareState.copied).toEqual(["https://gogocash.co/?ref=PLOY42"]));
    expect(await screen.findByText("Copied to clipboard")).toBeTruthy();
  });

  it("says so when the copy fails and never claims Copied", async () => {
    shareState.ok = false;
    mountMerchant();
    renderShop(variant);
    fireEvent.click(screen.getByRole("button", { name: /Share now/ }));
    expect(await screen.findByText("Could not copy. Please try again.")).toBeTruthy();
    expect(screen.queryByText("Copied to clipboard")).toBeNull();
  });
});

describe("shop detail category terms language", () => {
  it("given a Thai member > then category-policy terms render in Thai, not English", async () => {
    shareState.locale = "th";
    policyState.data = {
      terms: { translations: { en: "English rule one\nEnglish rule two", th: "กฎข้อหนึ่ง\nกฎข้อสอง" } },
    };
    mountMerchant();
    renderShop("v2");
    expect(await screen.findByText(/กฎข้อหนึ่ง/)).toBeTruthy();
    expect(screen.queryByText(/English rule one/)).toBeNull();
  });
});

describe("shop detail coupon click-out resumed after login", () => {
  // #3130 — the coupon no longer carries a partner URL, so there is no
  // destination host to report; the resumed click-out is a general member mint.
  it("resumes the coupon as a general member mint and reports affiliate_link_opened without a partner destination", async () => {
    vi.spyOn(window.location, "assign").mockImplementation(() => {});
    mocks.mintUserTrackingLink.mockResolvedValue("https://attributed.example/coupon-link");
    mocks.auth.isAuthed = false;
    mocks.session.current = null;
    mountMerchant();
    couponState.data = [
      {
        _id: "coupon-link-only",
        name: "Link-only deal",
        code_enabled: false,
        link_available: true,
        start_date: "2026-07-01",
        end_date: "2099-07-31",
      },
    ];
    couponState.status = "ready";
    couponState.source = "backend";

    const guest = renderShop("v2");
    fireEvent.click(screen.getByRole("button", { name: "Get code now! Link-only deal" }));
    expect(mocks.mintUserTrackingLink).not.toHaveBeenCalled();
    guest.unmount();

    mocks.auth.isAuthed = true;
    mocks.session.current = { access_token: "backend-jwt" };
    renderShop("v2");

    await waitFor(() => expect(analyticsSpy.opened).toHaveBeenCalledTimes(1));
    expect(mocks.mintUserTrackingLink).toHaveBeenCalledWith(
      expect.objectContaining({ deeplink: "" }),
    );
    expect(analyticsSpy.opened.mock.calls[0][1]).not.toHaveProperty("destinationUrl");
  });
});
