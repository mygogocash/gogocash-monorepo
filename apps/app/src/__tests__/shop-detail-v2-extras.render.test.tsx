import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * The lower v2 shop-detail sections (tips, referral, quest, related) mounted
 * through the real controller, CustomerShopDetailScreen, on a v2 phone. Same
 * module seams as shop-detail-v2.render.test.tsx, plus the clipboard, the
 * referral-bonus read and the brand-detail navigation tracker.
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
  copyToClipboard: vi.fn(),
  mintUserTrackingLink: vi.fn(),
  referralPercent: { value: undefined as number | undefined },
  registerXtraClick: vi.fn(),
  routerPush: vi.fn(),
  session: {
    current: { access_token: "backend-jwt", _id: "member-1" } as {
      access_token: string;
      _id?: string;
    } | null,
  },
  trackBrandDetailNavigation: vi.fn(),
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

vi.mock("@mobile/api/referralBonus", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/api/referralBonus")>();
  return { ...actual, useReferralBonusPercent: () => mocks.referralPercent.value };
});

const inviteState = vi.hoisted(() => ({
  override: null as null | { displayLink: string; inviteUrl: string; referralCode: string },
}));
vi.mock("@mobile/auth/useReferralInviteLink", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/auth/useReferralInviteLink")>();
  return {
    // The override is set before a render and never changes during one, so
    // the real hook's own hooks keep a stable order.
    useReferralInviteLink: () => inviteState.override ?? actual.useReferralInviteLink(),
  };
});

vi.mock("@mobile/lib/clipboard", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/lib/clipboard")>();
  return { ...actual, copyToClipboard: mocks.copyToClipboard };
});

vi.mock("@mobile/analytics/brandDetailNavigation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/analytics/brandDetailNavigation")>();
  return { ...actual, trackBrandDetailNavigation: mocks.trackBrandDetailNavigation };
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
  source: "fixtures" as "fixtures" | "backend",
}));
const exploreState = vi.hoisted(() => ({
  shops: null as unknown,
  deals: null as unknown,
}));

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
          status: "ready" as const,
        };
      }
      if (options.resourceId === "merchantCoupons") {
        return { ...base, data: null, source: "fixtures", status: "empty" as const };
      }
      if (options.resourceId === "brandPlatformShops" && exploreState.shops) {
        return { ...base, data: exploreState.shops, source: "backend", status: "ready" as const };
      }
      if (options.resourceId === "brandPlatformDeals" && exploreState.deals) {
        return { ...base, data: exploreState.deals, source: "backend", status: "ready" as const };
      }
      if (options.resourceId === "brandCatalog") {
        // Fixture directory rows (getFixtureShopDirectoryResults), as in dev.
        return { ...base, data: options.fixtureData, source: "fixtures", status: "ready" as const };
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
import { CustomerShellContext } from "@mobile/navigation/CustomerShellProvider";
import { CustomerShopDetailScreen } from "@mobile/screens/CustomerShopDetailScreen";
import { SHOP_V2_TIP_TONES } from "@mobile/screens/v2/shop/shopV2ExtrasModel";

const DEFAULT_WINDOW_WIDTH = window.innerWidth;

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

function renderShop(variant: "legacy" | "v2" = "v2") {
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
          createElement(CustomerShopDetailScreen, {}),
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
    tracking_link: "https://merchant.example/general-tracked",
    ...extra,
  };
  merchantState.source = "backend";
}

beforeEach(() => {
  platformState.OS = "web";
  vi.restoreAllMocks();
  vi.spyOn(window.location, "assign").mockImplementation(() => {});
  vi.spyOn(window, "open").mockImplementation(() => null);
  setViewportWidth(390);
  resetSessionEntrances();
  mocks.auth.isAuthed = true;
  mocks.auth.ready = true;
  mocks.session.current = { access_token: "backend-jwt", _id: "member-1" };
  mocks.copyToClipboard.mockReset();
  mocks.copyToClipboard.mockResolvedValue(true);
  mocks.mintUserTrackingLink.mockReset();
  mocks.registerXtraClick.mockReset();
  mocks.activateManualTrackingLink.mockReset();
  mocks.routerPush.mockReset();
  mocks.trackBrandDetailNavigation.mockReset();
  mocks.referralPercent.value = undefined;
  inviteState.override = null;
  merchantState.data = null;
  merchantState.source = "fixtures";
  exploreState.shops = null;
  exploreState.deals = null;
});

afterEach(() => {
  setViewportWidth(DEFAULT_WINDOW_WIDTH);
});

describe("shop detail v2 — Cashback Tips", () => {
  it("draws the legacy tips as colourful list rows, with the Excluded products chip and Live/Video chips", () => {
    mountMerchant("Tips Merchant", "merchant-tips");
    renderShop();
    const tips = screen.getByTestId("shop-detail-v2-tips");

    expect(within(tips).getByRole("heading", { name: "Cashback Tips" })).toBeTruthy();
    expect(within(tips).getByTestId("shop-detail-v2-tip-excluded-chip").textContent).toBe(
      "Excluded products",
    );
    expect(within(tips).getByText("Shop from Live")).toBeTruthy();
    expect(within(tips).getByText("Shop from Video")).toBeTruthy();
    expect(within(tips).getByText("Check terms and caps")).toBeTruthy();

    const plates = within(tips).getAllByTestId(/^shop-detail-v2-tip-plate-/);
    expect(plates.length).toBeGreaterThanOrEqual(4);
    // One status tone per meaning: tips that mean the same thing share a
    // fill, tips that mean different things do not — no borrowed service hue.
    const fillByTone = new Map<string, Set<string>>();
    for (const plate of plates) {
      const id = (plate.getAttribute("data-testid") ?? "").replace("shop-detail-v2-tip-plate-", "");
      const tone = SHOP_V2_TIP_TONES[id as keyof typeof SHOP_V2_TIP_TONES];
      expect(tone, id).toBeTruthy();
      const fills = fillByTone.get(tone) ?? new Set<string>();
      fills.add(getComputedStyle(plate).backgroundColor);
      fillByTone.set(tone, fills);
    }
    for (const [tone, fills] of fillByTone) expect(fills.size, tone).toBe(1);
    const distinct = new Set([...fillByTone.values()].map((fills) => [...fills][0]));
    expect(distinct.size).toBe(fillByTone.size);
    expect(fillByTone.get("danger")).toBeTruthy();
    // Legacy tip cards are not mounted on v2.
    expect(screen.queryByText("💡")).toBeNull();
  });
});

describe("shop detail v2 — referral card", () => {
  it("reads a number-free headline until the live percent resolves (or for good if it never does), never the fixture's 10%", () => {
    mountMerchant("Referral Merchant", "merchant-referral");
    const first = renderShop();
    const card = screen.getByTestId("shop-detail-v2-referral");
    expect(within(card).getByText("Referral bonus")).toBeTruthy();
    expect(within(card).getByText("Earn cash whenever a friend you invited shops.")).toBeTruthy();
    expect(card.textContent).not.toMatch(/\d+\s*%/);
    expect(within(card).getByRole("button", { name: "Share now" })).toBeTruthy();
    first.unmount();

    // An out-of-range value is not live either.
    mocks.referralPercent.value = 0;
    const zero = renderShop();
    expect(screen.getByTestId("shop-detail-v2-referral").textContent).not.toMatch(/\d+\s*%/);
    zero.unmount();

    mocks.referralPercent.value = 7;
    renderShop();
    const live = screen.getByTestId("shop-detail-v2-referral");
    expect(within(live).getByText("7% Cashback Bonus")).toBeTruthy();
    expect(within(live).getByText("Share & earn 7% friend cashback payout")).toBeTruthy();
    expect(within(live).queryByText(/10%/)).toBeNull();
  });

  it("Share now runs the controller's handler: copies the member's invite link, then confirms", async () => {
    mountMerchant("Share Merchant", "merchant-share");
    renderShop();
    const card = screen.getByTestId("shop-detail-v2-referral");

    fireEvent.click(within(card).getByRole("button", { name: "Share now" }));

    await waitFor(() => expect(mocks.copyToClipboard).toHaveBeenCalledTimes(1));
    expect(String(mocks.copyToClipboard.mock.calls[0][0])).toMatch(/member-1|ref|invite/i);
    expect(await screen.findByText("Copied to clipboard")).toBeTruthy();
    expect(mocks.mintUserTrackingLink).not.toHaveBeenCalled();
  });
});

describe.each(["v2", "legacy"] as const)("shop detail (%s) — referral Share now for guests and unready links", (variant) => {
  it("a guest is sent to sign in and back to this shop: nothing is copied, nothing claims Copied", async () => {
    mocks.auth.isAuthed = false;
    mocks.session.current = null;
    mountMerchant("Guest Share Merchant", "merchant-guest-share");
    renderShop(variant);

    fireEvent.click(screen.getByRole("button", { name: "Share now" }));

    expect(mocks.routerPush).toHaveBeenCalledTimes(1);
    const target = String(mocks.routerPush.mock.calls[0][0]);
    expect(target).toMatch(/^\/login/);
    expect(decodeURIComponent(target)).toContain("/shop/merchant-guest-share");
    await act(async () => {});
    expect(mocks.copyToClipboard).not.toHaveBeenCalled();
    expect(screen.queryByText("Copied to clipboard")).toBeNull();
    expect(mocks.mintUserTrackingLink).not.toHaveBeenCalled();
  });

  it("a member whose invite link is not ready yet sees the copy failure, never a demo link or Copied", async () => {
    inviteState.override = { displayLink: "", inviteUrl: "", referralCode: "" };
    mountMerchant("Unready Share Merchant", "merchant-unready-share");
    renderShop(variant);

    fireEvent.click(screen.getByRole("button", { name: "Share now" }));

    expect(await screen.findByText("Could not copy. Please try again.")).toBeTruthy();
    expect(mocks.copyToClipboard).not.toHaveBeenCalled();
    expect(screen.queryByText("Copied to clipboard")).toBeNull();
    expect(mocks.routerPush).not.toHaveBeenCalled();
  });

  it("a signed-in member without a session identity yet is not handed a link either", async () => {
    mocks.session.current = null;
    inviteState.override = {
      displayLink: "gogocash.co/?ref=PLOY42",
      inviteUrl: "https://gogocash.co/?ref=PLOY42",
      referralCode: "PLOY42",
    };
    mountMerchant("No Identity Merchant", "merchant-no-identity");
    renderShop(variant);

    fireEvent.click(screen.getByRole("button", { name: "Share now" }));

    expect(await screen.findByText("Could not copy. Please try again.")).toBeTruthy();
    expect(mocks.copyToClipboard).not.toHaveBeenCalled();
  });

  it("a member with a real link copies exactly that link, then confirms", async () => {
    inviteState.override = {
      displayLink: "gogocash.co/?ref=PLOY42",
      inviteUrl: "https://gogocash.co/?ref=PLOY42",
      referralCode: "PLOY42",
    };
    mountMerchant("Member Share Merchant", "merchant-member-share");
    renderShop(variant);

    fireEvent.click(screen.getByRole("button", { name: "Share now" }));

    await waitFor(() =>
      expect(mocks.copyToClipboard).toHaveBeenCalledWith("https://gogocash.co/?ref=PLOY42"),
    );
    expect(await screen.findByText("Copied to clipboard")).toBeTruthy();
  });
});

describe("shop detail v2 — quest banner", () => {
  it("keeps the same image link and label inside the v2 frame", () => {
    mountMerchant("Quest Merchant", "merchant-quest");
    renderShop();
    const quest = screen.getByTestId("shop-detail-v2-quest");
    expect(quest.getAttribute("aria-label")).toBe("GoGoQuest bonus banner");
    expect(screen.getAllByLabelText("GoGoQuest bonus banner")).toHaveLength(1);
    expect(quest.querySelector("img")).toBeTruthy();
  });
});

describe("shop detail v2 — related brands", () => {
  it("a single brand shows up to four kit feature cards that track source_section explore", () => {
    mountMerchant("Solo Merchant", "merchant-solo");
    renderShop();
    const related = screen.getByTestId("shop-detail-v2-related-brands");

    expect(within(related).getByRole("heading", { name: "Explore more brands" })).toBeTruthy();
    const cards = within(related).getAllByTestId(/^shop-feature-card-/);
    expect(cards.length).toBeGreaterThan(0);
    expect(cards.length).toBeLessThanOrEqual(4);
    expect(within(related).queryAllByTestId(/^shop-shelf-card-/)).toHaveLength(0);
    // Never a "0%" rate on a card.
    expect(within(related).queryByText(/^0(\.0+)?%$/)).toBeNull();

    fireEvent.click(cards[0]);
    expect(mocks.trackBrandDetailNavigation).toHaveBeenCalledWith(
      expect.objectContaining({ sourceSection: "explore" }),
    );
    const { href } = mocks.trackBrandDetailNavigation.mock.calls[0][0] as { href: string };
    expect(href).toMatch(/^\/shop\//);
  });

  it("a platform shows its Xtra shops and its deals as kit rails; a voucher code is never a rate", () => {
    exploreState.shops = {
      data: [
        { shopId: 501, shopName: "Xtra Alpha", cashbackRate: 0.015, offerId: "offer-alpha" },
        { shopId: 502, shopName: "Xtra Beta", cashbackRate: 0.02, offerId: "offer-beta" },
      ],
    };
    exploreState.deals = {
      data: [
        {
          campaignBannerId: 9,
          campaignName: "Mega Voucher",
          voucherCode: "SAVE50",
          offerId: "offer-deal",
        },
      ],
    };
    mountMerchant("Platform Merchant", "merchant-platform", { is_platform: true });
    renderShop();

    expect(screen.queryByTestId("shop-detail-v2-related-brands")).toBeNull();
    const shops = screen.getByTestId("shop-detail-v2-related-shops");
    expect(within(shops).getByRole("heading", { name: "Explore more Shops" })).toBeTruthy();
    const alpha = within(shops).getByTestId("shop-shelf-card-xtra-501");
    expect(within(alpha).getByText("Up to 1.5%")).toBeTruthy();
    expect(within(alpha).getByText("Xtra")).toBeTruthy();

    const deals = screen.getByTestId("shop-detail-v2-related-deals");
    expect(within(deals).getByRole("heading", { name: "Explore more Deals" })).toBeTruthy();
    expect(within(deals).getByText("Mega Voucher")).toBeTruthy();
    expect(within(deals).queryByText(/SAVE50/)).toBeNull();

    fireEvent.click(alpha);
    expect(mocks.trackBrandDetailNavigation).toHaveBeenCalledWith({
      href: "/shop/offer-alpha?xtra=1&xtraShopId=501",
      sourceSection: "explore",
    });
  });
});

describe("shop detail v2 — lower sections keep the page's invariants", () => {
  it("still exposes exactly one 'Shop now at {brand}' and no legacy lower components", () => {
    mountMerchant("Invariant Merchant", "merchant-invariant");
    renderShop();
    expect(screen.getAllByRole("button", { name: "Shop now at Invariant Merchant" })).toHaveLength(1);
    expect(screen.getByTestId("shop-detail-v2-tips")).toBeTruthy();
    expect(screen.getByTestId("shop-detail-v2-referral")).toBeTruthy();
    expect(screen.getByTestId("shop-detail-v2-quest")).toBeTruthy();
  });

  it("the legacy phone body keeps its legacy lower sections", () => {
    mountMerchant("Legacy Merchant", "merchant-legacy");
    renderShop("legacy");
    expect(screen.queryByTestId("shop-detail-v2-tips")).toBeNull();
    expect(screen.queryByTestId("shop-detail-v2-referral")).toBeNull();
    expect(screen.queryByTestId("shop-detail-v2-quest")).toBeNull();
    expect(screen.queryByTestId("shop-detail-v2-related")).toBeNull();
    expect(screen.getByText("10% Cashback Bonus")).toBeTruthy();
    expect(screen.getByText("Explore more brands")).toBeTruthy();
  });
});
