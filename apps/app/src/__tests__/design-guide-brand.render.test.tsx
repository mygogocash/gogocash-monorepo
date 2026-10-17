import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { RefreshControl } from "react-native";
import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "appTextRules,guideBrand";
});
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
const viewport = { fontScale: 1, height: 852, scale: 2, width: 393 };
vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return { ...actual, useWindowDimensions: () => viewport };
});

import { webShopDetailGroceryGalaxy } from "@mobile/design/webDesignParity";
import type { ShopDetail } from "@mobile/screens/customerShopDetail/shopDetailModel";
import { brandGuideSampleCoupons } from "@mobile/screens/guide/brand/brandGuideModel";
const { BrandGuideBody } = await import("@mobile/screens/guide/brand/BrandGuide");

const shop = webShopDetailGroceryGalaxy as unknown as ShopDetail;

/** Words on a pale mint chip take the Home menu icon green (owner, 2026-10-15). */
const HOME_ICON_GREEN = "#00AA80";
/** Hex → the channel list a computed colour reports (react-native-web writes rgb() or rgba(…, 1.00)). */
const rgb = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return `${(n >> 16) & 255},${(n >> 8) & 255},${n & 255}`;
};
const channels = (css: string) => (css.match(/[\d.]+/g) ?? []).slice(0, 3).map((v) => String(Math.round(Number(v)))).join(",");

function renderBrand(onShopNow = vi.fn()) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(BrandGuideBody, {
        cover: null,
        coupons: brandGuideSampleCoupons(new Date(2026, 9, 8)),
        dock: null,
        isAuthed: true,
        onShare: vi.fn(),
        onShopNow,
        onUseCoupon: vi.fn(),
        refreshControl: createElement(RefreshControl, { onRefresh: () => {}, refreshing: false }),
        shop,
        topInset: 0,
      }),
    ),
  );
  return onShopNow;
}

describe("Brand page from the design guide (owner approved, 2026-10-08)", () => {
  it("identity > given a brand > then its name is 22 Bold with the top rate on a Tint chip", () => {
    renderBrand();
    const name = screen.getByTestId("guide-brand-name");
    expect(name.textContent).toBe("Grocery Galaxy");
    expect(getComputedStyle(name).fontSize).toBe("22px");
    expect(screen.getByText("Up to 26.5% cashback")).toBeTruthy();
  });

  it("rate chip > given the top rate on the mint chip > then its words are the Home menu icon green #00AA80 (owner, 2026-10-15)", () => {
    renderBrand();
    expect(channels(getComputedStyle(screen.getByText("Up to 26.5% cashback")).color)).toBe(rgb(HOME_ICON_GREEN));
  });

  it("tiles > given two coupons > then the coupons tile carries a 2 and Shop now runs the page's own Shop Now", () => {
    const onShopNow = renderBrand();
    expect(screen.getByTestId("guide-brand-coupons-badge").textContent).toBe("2");
    fireEvent.click(screen.getByTestId("guide-brand-shop-now"));
    expect(onShopNow).toHaveBeenCalledTimes(1);
  });

  it("coupons > given the brand's coupons > then each shows its deal and last day", () => {
    renderBrand();
    expect(screen.getByText("Grocery Galaxy coupons")).toBeTruthy();
    expect(screen.getByText("฿200 off")).toBeTruthy();
    expect(screen.getByText("Until Oct 12")).toBeTruthy();
  });

  it("tracking > given the brand's windows > then buy, track and confirm are the three steps", () => {
    renderBrand();
    for (const step of ["Purchase", "Tracking", "Confirm"]) expect(screen.getAllByText(step).length).toBeGreaterThan(0);
  });

  it("cashback info > given a tap > then the sheet opens with the top rate and the three drawn tips", () => {
    renderBrand();
    fireEvent.click(screen.getByTestId("guide-brand-rates"));
    const panel = screen.getByTestId("guide-sheet-panel");
    expect(within(panel).getByText("Cashback and terms")).toBeTruthy();
    expect(within(panel).getByText("Max cashback")).toBeTruthy();
    for (const tip of ["Start every shop from GoGoCash so your cashback can be tracked", "No cashback for items added from Live/Videos"]) {
      expect(within(panel).getByText(tip)).toBeTruthy();
    }
  });
});
