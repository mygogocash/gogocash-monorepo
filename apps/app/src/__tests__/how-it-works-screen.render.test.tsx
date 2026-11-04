import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * "How GoGoCash works" (design C1, owner 2026-10-24). The page itself: the three
 * steps, real logos for the member's catalog country from the same top-brands
 * data Home uses, honest loading and empty states, the payout rails this build
 * offers, the GoGoLink line only where GoGoLink is visible, and the CTA.
 */
const state = vi.hoisted(() => ({
  back: vi.fn(),
  canGoBack: true,
  country: "TH",
  goLinkMode: "enabled" as "enabled" | "comingSoon" | "hidden",
  push: vi.fn(),
  replace: vi.fn(),
  resource: { data: null as unknown, source: "backend" as string, status: "ready" as string },
  tabs: ["promptpay", "bank", "crypto"] as string[],
}));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("expo-router", () => ({
  useLocalSearchParams: () => ({}),
  usePathname: () => "/how-it-works",
  useRouter: () => ({
    back: state.back,
    canGoBack: () => state.canGoBack,
    navigate: state.push,
    push: state.push,
    replace: state.replace,
    setParams: vi.fn(),
  }),
}));

vi.mock("@mobile/account/customerAccountResource", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/account/customerAccountResource")>();
  return {
    ...actual,
    useCustomerAccountResource: (options: { resourceId: string }) =>
      options.resourceId === "topBrand"
        ? { ...state.resource, endpoint: "/offer/top-brands", error: null, retry: vi.fn() }
        : actual.useCustomerAccountResource(options as never),
  };
});

vi.mock("@mobile/i18n/useCatalogCountry", () => ({ useCatalogCountry: () => state.country }));

vi.mock("@mobile/i18n/usePublicCountries", () => ({
  usePublicCountries: () => ({ countries: [], loading: false }),
}));

vi.mock("@mobile/navigation/appChrome", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/navigation/appChrome")>()),
  useMarketGoLinkMode: () => state.goLinkMode,
}));

vi.mock("@mobile/api/backendIntegrationScope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/api/backendIntegrationScope")>()),
  resolvePayoutMethodTabs: () => state.tabs,
}));

import { HowItWorksScreen } from "@mobile/howItWorks/HowItWorksScreen";

const BRANDS = ["Shopee", "Lazada", "Agoda", "Klook", "Nike"];

function topBrandsPayload(names: readonly string[]) {
  return {
    dataMobile: names.map((brand, index) => ({
      _id: `offer-${index}`,
      brand,
      cashback: "Up to 5%",
      countries: "TH",
      logo: `https://cdn.example.com/${brand.toLowerCase()}.png`,
      offer_id: index + 1,
    })),
  };
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(createElement(QueryClientProvider, { client }, createElement(HowItWorksScreen)));
}

beforeEach(() => {
  state.back.mockReset();
  state.push.mockReset();
  state.replace.mockReset();
  state.canGoBack = true;
  state.country = "TH";
  state.goLinkMode = "enabled";
  state.resource = { data: topBrandsPayload(BRANDS), source: "backend", status: "ready" };
  state.tabs = ["promptpay", "bank", "crypto"];
  vi.stubEnv("EXPO_PUBLIC_DESIGN_MIX", "none");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("How GoGoCash works · the page", () => {
  it("steps > given the page > then the title, the heading and the three numbered steps show in order", () => {
    renderPage();
    expect(screen.getByRole("heading", { name: "How GoGoCash works" })).toBeTruthy();
    expect(screen.getByText("Earn cashback in 3 steps")).toBeTruthy();
    const steps = ["Pick a store in GoGoCash", "Tap Shop now, then buy as usual", "Watch it land, then withdraw"];
    steps.forEach((title, index) => {
      const step = screen.getByTestId(`how-it-works-step-${index + 1}`);
      expect(within(step).getByText(String(index + 1))).toBeTruthy();
      expect(within(step).getByText(title)).toBeTruthy();
    });
  });

  it("stores > given the catalog's top brands for Thailand > then the store window shows the first four logos, each opening its store, and See all stores sits below", () => {
    renderPage();
    const window = screen.getByTestId("how-it-works-stores");
    for (const brand of BRANDS.slice(0, 4)) expect(within(window).getByRole("link", { name: brand })).toBeTruthy();
    expect(within(window).queryByRole("link", { name: "Nike" })).toBeNull();
    // The caption is the window's search bar; the old More tile is gone.
    expect(within(window).getByText("Popular in Thailand")).toBeTruthy();
    expect(screen.queryByText("More")).toBeNull();
    expect(within(window).queryByRole("link", { name: "See all stores" })).toBeNull();
    fireEvent.click(within(window).getByRole("link", { name: "Shopee" }));
    expect(state.push).toHaveBeenLastCalledWith("/shop/offer-0");
    fireEvent.click(screen.getByRole("link", { name: "See all stores" }));
    expect(state.push).toHaveBeenLastCalledWith("/brand");
  });

  it("stores > given the shopper drawing > then it is decoration a screen reader skips", () => {
    renderPage();
    expect(screen.getByTestId("how-it-works-shopper-art").getAttribute("aria-hidden")).toBe("true");
  });

  it("stores > given another market > then the caption names that country", () => {
    state.country = "VN";
    state.resource = {
      data: { dataMobile: topBrandsPayload(["Tiki"]).dataMobile.map((item) => ({ ...item, countries: "VN" })) },
      source: "backend",
      status: "ready",
    };
    renderPage();
    expect(within(screen.getByTestId("how-it-works-stores")).getByRole("link", { name: "Tiki" })).toBeTruthy();
    expect(screen.getByText("Popular in Vietnam")).toBeTruthy();
  });

  it("stores > given the catalog still loading > then a neutral skeleton shows and nothing poses as a store", () => {
    state.resource = { data: null, source: "backend", status: "loading" };
    renderPage();
    expect(screen.getByTestId("how-it-works-stores-loading")).toBeTruthy();
    expect(screen.queryByTestId("how-it-works-stores")).toBeNull();
    expect(screen.queryByRole("link", { name: "See all stores" })).toBeNull();
    expect(screen.queryByText("Popular in Thailand")).toBeNull();
  });

  it("stores > given an empty catalog > then there is no logo row, skeleton or caption", () => {
    state.resource = { data: { dataMobile: [] }, source: "backend", status: "ready" };
    renderPage();
    expect(screen.queryByTestId("how-it-works-stores")).toBeNull();
    expect(screen.queryByTestId("how-it-works-stores-loading")).toBeNull();
    expect(screen.queryByText("Popular in Thailand")).toBeNull();
    // The step still reads, and the CTA still reaches the list.
    expect(screen.getByText("Pick a store in GoGoCash")).toBeTruthy();
  });

  it("stores > given a failed catalog > then it reads as empty, not as stores", () => {
    state.resource = { data: null, source: "backend", status: "error" };
    renderPage();
    expect(screen.queryByTestId("how-it-works-stores")).toBeNull();
    expect(screen.queryByTestId("how-it-works-stores-loading")).toBeNull();
  });

  it("step two > given one click per order > then the rule line shows and a cart drawing replaces the old pills", () => {
    renderPage();
    const step = screen.getByTestId("how-it-works-step-2");
    expect(within(step).getByText("One click earns cashback on one order. For your next order, tap Shop now again.")).toBeTruthy();
    expect(within(step).getByTestId("how-it-works-cart-art").getAttribute("aria-hidden")).toBe("true");
    expect(within(step).queryByText("Shop now")).toBeNull();
    expect(within(step).queryByText("Cashback tracked")).toBeNull();
  });

  it("step three > given the brand decides > then the body names the brand and a wallet drawing replaces the status pills", () => {
    renderPage();
    const step = screen.getByTestId("how-it-works-step-3");
    expect(within(step).getByText("The brand confirms your cashback, and you follow it in GoGoCash.")).toBeTruthy();
    expect(within(step).getByTestId("how-it-works-wallet-art").getAttribute("aria-hidden")).toBe("true");
    expect(screen.queryByTestId("how-it-works-status-pills")).toBeNull();
    expect(within(step).queryByText("Pending")).toBeNull();
  });

  it("payouts > given bank and crypto rails > then the line matches the onboarding payouts card", () => {
    renderPage();
    expect(screen.getByText("Then withdraw by bank transfer, PromptPay or a crypto wallet.")).toBeTruthy();
  });

  it("payouts > given a build that hides crypto > then the line drops it", () => {
    state.tabs = ["promptpay", "bank"];
    renderPage();
    expect(screen.getByText("Then withdraw by bank transfer or PromptPay.")).toBeTruthy();
    expect(screen.queryByText(/crypto/i)).toBeNull();
  });

  it("good to know > given the brand's rules > then the seven lines show in order, ending with the brand's right to change them, and no line invents a number", () => {
    vi.stubEnv("EXPO_PUBLIC_DESIGN_MIX", "none");
    state.goLinkMode = "hidden";
    renderPage();
    const box = screen.getByTestId("how-it-works-good-to-know");
    const lines = [
      "How long confirming takes depends on each brand. Each store page shows it.",
      "Cancelled or returned orders don't earn cashback. A partial return lowers the amount.",
      "A brand can take cashback back even after confirming it. If your balance is short, it comes off your next cashback. You never pay it back.",
      "Don't click another affiliate's link or use a discount code from elsewhere before you pay.",
      'Some items earn no cashback, such as bill payments. See each store\'s "Rates and terms".',
      "For stays and tickets, the brand confirms after you stay or travel.",
      "Each brand reserves the right to change cashback rates, terms and conditions, or suspend promotions without prior notice.",
    ];
    expect(box.textContent).toBe(`Good to know${lines.join("")}`);
    expect(box.textContent).not.toMatch(/\d+\s*days?/i);
  });

  it("GoGoLink > given GoGoLink live in this market > then the paste-a-link line shows", () => {
    renderPage();
    expect(screen.getByText("Found it somewhere else? Paste the link into GoGoLink.")).toBeTruthy();
  });

  it("GoGoLink > given GoGoLink hidden or Soon > then the line is not there", () => {
    for (const mode of ["hidden", "comingSoon"] as const) {
      state.goLinkMode = mode;
      const { unmount } = renderPage();
      expect(screen.queryByText("Found it somewhere else? Paste the link into GoGoLink.")).toBeNull();
      unmount();
    }
  });

  it("GoGoLink > given the design mix showing GoGoLink as Soon on Home > then the line is not there either", () => {
    vi.stubEnv("EXPO_PUBLIC_DESIGN_MIX", "homeSoonTags");
    renderPage();
    expect(screen.queryByText("Found it somewhere else? Paste the link into GoGoLink.")).toBeNull();
  });

  it("CTA > given Find a store > then it opens the store list", () => {
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: "Find a store" }));
    expect(state.push).toHaveBeenCalledWith("/brand");
  });

  it("back > given a page behind > then it goes back; with none, it lands on Home", () => {
    const { unmount } = renderPage();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(state.back).toHaveBeenCalledTimes(1);
    unmount();
    state.canGoBack = false;
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(state.replace).toHaveBeenCalledWith("/");
  });
});
