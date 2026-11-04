import { createElement, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { RefreshControl } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Ways into "How GoGoCash works" (design C1): the FAQs page (design A and the
 * older page), the store page's tracking section (the live brand page and the
 * v2 body). Each shows only while the `how-it-works-v1` UI flag is on, and each
 * opens /how-it-works. The first-launch card has its own file.
 */
const state = vi.hoisted(() => ({
  flag: "off" as "off" | "on",
  push: vi.fn(),
  width: 393,
}));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    useWindowDimensions: () => ({ fontScale: 1, height: 852, scale: 2, width: state.width }),
  };
});

vi.mock("expo-router", () => ({
  Link: ({ children }: { children?: ReactNode }) => createElement("a", {}, children),
  useLocalSearchParams: () => ({}),
  usePathname: () => "/",
  useRouter: () => ({
    back: vi.fn(),
    canGoBack: () => true,
    navigate: state.push,
    push: state.push,
    replace: vi.fn(),
    setParams: vi.fn(),
  }),
}));

vi.mock("@mobile/analytics/uiFlags", () => ({
  getUiFlag: (_key: string, fallback: unknown) => fallback,
  useUiFlag: (key: string, fallback: unknown) => (key === "how-it-works-v1" ? state.flag : fallback),
}));

vi.mock("@mobile/components/openExternalUrl", () => ({ openExternalUrl: vi.fn() }));
vi.mock("@mobile/components/LearnCenterViewer", () => ({ LearnCenterViewer: () => null }));

import { ToastProvider } from "@mobile/components/Toast";
import { resetSessionEntrances } from "@mobile/components/v2/useSessionEntrance";
import { webShopDetailGroceryGalaxy } from "@mobile/design/webDesignParity";
import { CustomerFaqsScreen } from "@mobile/screens/CustomerFaqsScreen";
import type { ShopDetail } from "@mobile/screens/customerShopDetail/shopDetailModel";
import { BrandGuideBody } from "@mobile/screens/guide/brand/BrandGuide";
import { ShopV2HowItWorks } from "@mobile/screens/v2/shop/ShopV2HowItWorks";

const shop = webShopDetailGroceryGalaxy as unknown as ShopDetail;

function withProviders(element: ReturnType<typeof createElement>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(createElement(QueryClientProvider, { client }, createElement(ToastProvider, null, element)));
}

function renderBrand() {
  return withProviders(
    createElement(BrandGuideBody, {
      bottomInset: 0,
      cover: null,
      coupons: [],
      dock: null,
      isAuthed: false,
      onShare: vi.fn(),
      onShopNow: vi.fn(),
      onUseCoupon: vi.fn(),
      refreshControl: createElement(RefreshControl, { onRefresh: () => {}, refreshing: false }),
      shop,
      topInset: 0,
    }),
  );
}

beforeEach(() => {
  state.flag = "off";
  state.push.mockReset();
  state.width = 393;
  resetSessionEntrances();
  vi.stubEnv("EXPO_PUBLIC_DESIGN_MIX", "none");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("How GoGoCash works · FAQs entry", () => {
  it("FAQs design A > given the flag on > then the first row opens How GoGoCash works", () => {
    vi.stubEnv("EXPO_PUBLIC_DESIGN_MIX", "guideFaqs");
    state.flag = "on";
    withProviders(createElement(CustomerFaqsScreen));
    expect(screen.getByTestId("faqs-guide")).toBeTruthy();
    const row = screen.getByTestId("how-it-works-entry-faqs");
    // At the top: before the search box and the questions.
    const search = screen.getByPlaceholderText("Search questions");
    expect(row.compareDocumentPosition(search) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "How GoGoCash works" }));
    expect(state.push).toHaveBeenCalledWith("/how-it-works");
  });

  it("FAQs design A > given the flag off > then there is no row", () => {
    vi.stubEnv("EXPO_PUBLIC_DESIGN_MIX", "guideFaqs");
    withProviders(createElement(CustomerFaqsScreen));
    expect(screen.getByTestId("faqs-guide")).toBeTruthy();
    expect(screen.queryByTestId("how-it-works-entry-faqs")).toBeNull();
  });

  it("FAQs today's page > given the flag on > then the first row opens How GoGoCash works, above the first group", () => {
    state.width = 1280;
    state.flag = "on";
    withProviders(createElement(CustomerFaqsScreen));
    const row = screen.getByTestId("how-it-works-entry-faqs");
    const firstGroup = screen.getByTestId("faq-group-cashback");
    expect(row.compareDocumentPosition(firstGroup) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "How GoGoCash works" }));
    expect(state.push).toHaveBeenCalledWith("/how-it-works");
  });

  it("FAQs today's page > given the flag off > then there is no row", () => {
    state.width = 1280;
    withProviders(createElement(CustomerFaqsScreen));
    expect(screen.getByTestId("faq-group-cashback")).toBeTruthy();
    expect(screen.queryByTestId("how-it-works-entry-faqs")).toBeNull();
  });
});

describe("How GoGoCash works · store page entry", () => {
  it("brand page > given the flag on > then the tracking section links to How cashback works", () => {
    state.flag = "on";
    renderBrand();
    fireEvent.click(screen.getByRole("link", { name: "How cashback works" }));
    expect(state.push).toHaveBeenCalledWith("/how-it-works");
  });

  it("brand page > given the flag off > then there is no link", () => {
    renderBrand();
    expect(screen.getByText("Cashback Tracking Period")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "How cashback works" })).toBeNull();
  });

  it("v2 store body > given the flag on > then the tracking section's header offers How cashback works", () => {
    state.flag = "on";
    withProviders(createElement(ShopV2HowItWorks, { steps: shop.trackingPeriod }));
    fireEvent.click(screen.getByRole("button", { name: "How cashback works" }));
    expect(state.push).toHaveBeenCalledWith("/how-it-works");
  });

  it("v2 store body > given the flag off > then the header has no link", () => {
    withProviders(createElement(ShopV2HowItWorks, { steps: shop.trackingPeriod }));
    expect(screen.getByText("Cashback Tracking Period")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "How cashback works" })).toBeNull();
  });
});
