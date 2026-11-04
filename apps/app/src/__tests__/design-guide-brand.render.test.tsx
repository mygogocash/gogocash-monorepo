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

import { getToastBottomClearance, webShopDetailGroceryGalaxy } from "@mobile/design/webDesignParity";
import type { ShopDetail } from "@mobile/screens/customerShopDetail/shopDetailModel";
import { brandGuideSampleCoupons } from "@mobile/screens/guide/brand/brandGuideModel";
const { BrandGuideBody } = await import("@mobile/screens/guide/brand/BrandGuide");
type BrandGuideBodyProps = import("@mobile/screens/guide/brand/BrandGuide").BrandGuideBodyProps;

const shop = webShopDetailGroceryGalaxy as unknown as ShopDetail;

/** Words on a pale mint chip take the Home menu icon green (owner, 2026-10-15). */
const HOME_ICON_GREEN = "#00AA80";
/** Hex → the channel list a computed colour reports (react-native-web writes rgb() or rgba(…, 1.00)). */
const rgb = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return `${(n >> 16) & 255},${(n >> 8) & 255},${n & 255}`;
};
const channels = (css: string) => (css.match(/[\d.]+/g) ?? []).slice(0, 3).map((v) => String(Math.round(Number(v)))).join(",");

function renderBrand(onShopNow = vi.fn(), overrides: Partial<BrandGuideBodyProps> = {}) {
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
        bottomInset: 0,
        ...overrides,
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
    // The chip under the name, then the Shop now bar (option A, owner 2026-10-18).
    expect(screen.getAllByText("Up to 26.5% cashback")).toHaveLength(2);
  });

  it("rate chip > given the top rate on the mint chip > then its words are the Home menu icon green #00AA80 (owner, 2026-10-15)", () => {
    renderBrand();
    const [chip] = screen.getAllByText("Up to 26.5% cashback");
    expect(channels(getComputedStyle(chip!).color)).toBe(rgb(HOME_ICON_GREEN));
  });

  it("option A > given two coupons > then two outline buttons say Rates and terms and 2 coupons, and the sticky bar's Shop now runs the page's own Shop Now (owner, 2026-10-18)", () => {
    const onShopNow = renderBrand();
    expect(screen.getByRole("button", { name: "Rates and terms" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "2 coupons" })).toBeTruthy();
    const bar = screen.getByTestId("guide-brand-shop-bar");
    expect(within(bar).getByText("Up to 26.5% cashback")).toBeTruthy();
    expect(within(bar).getByText("Every order starts from this page")).toBeTruthy();
    fireEvent.click(within(bar).getByRole("button", { name: "Shop now" }));
    expect(onShopNow).toHaveBeenCalledTimes(1);
  });

  it("option A > given the bar over the tab bar > then it stands above the toast's clearance, so the nav never covers it", () => {
    renderBrand(vi.fn(), { dock: createElement("nav", { "aria-label": "Tabs" }) });
    expect(getComputedStyle(screen.getByTestId("guide-brand-shop-bar")).bottom).toBe(`${getToastBottomClearance(0)}px`);
  });

  it("coupons > given the brand's coupons > then each shows its deal and last day", () => {
    renderBrand();
    expect(screen.getByText("Grocery Galaxy coupons")).toBeTruthy();
    expect(screen.getByText("฿200 off")).toBeTruthy();
    expect(screen.getByText("Until Oct 12")).toBeTruthy();
  });

  it("tracking > given the brand's windows > then buy, track and the brand's own confirm are the steps, and the brand is named as the one who decides", () => {
    renderBrand();
    for (const step of ["Purchase", "Tracking", "Grocery Galaxy confirms"]) expect(screen.getAllByText(step).length).toBeGreaterThan(0);
    expect(screen.queryByText("Confirm")).toBeNull();
    expect(screen.getByText("Grocery Galaxy confirms or rejects your cashback")).toBeTruthy();
  });

  it("legal > given any brand > then the page carries the brand's right to change its rates and terms without notice", () => {
    renderBrand();
    expect(
      screen.getByText("Grocery Galaxy reserves the right to change cashback rates, terms and conditions, or suspend promotions without prior notice."),
    ).toBeTruthy();
  });

  it("cashback info > given a tap > then the sheet opens with the top rate, the brand's own waits, and the tips split before you pay and after you order", () => {
    renderBrand();
    fireEvent.click(screen.getByTestId("guide-brand-rates"));
    const panel = screen.getByTestId("guide-sheet-panel");
    expect(within(panel).getByText("Cashback and terms")).toBeTruthy();
    expect(within(panel).getByText("Max cashback")).toBeTruthy();
    expect(within(panel).getByText("Grocery Galaxy confirms")).toBeTruthy();
    expect(within(panel).getByText("Grocery Galaxy confirms or rejects your cashback")).toBeTruthy();
    const tips = within(panel).getByTestId("guide-brand-sheet-tips");
    expect(tips.textContent?.replace(/•/g, "")).toBe(
      [
        "Good to know",
        "Before you pay",
        "Always start from GoGoCash. One click earns cashback on one order.",
        "Don't use ad blockers or click another affiliate's link",
        "A discount code from elsewhere may mean no cashback",
        "No cashback: items from Live/Videos, bill and credit card payments",
        "After you order",
        "Cancelled or returned orders don't earn cashback. A partial return lowers the amount.",
        "Grocery Galaxy can take cashback back even after confirming it",
        "You can withdraw once Grocery Galaxy finishes processing the payment",
      ].join(""),
    );
    expect(
      within(panel).getByText("Grocery Galaxy reserves the right to change cashback rates, terms and conditions, or suspend promotions without prior notice."),
    ).toBeTruthy();
    expect(within(panel).queryByText(/Final approval remains subject/)).toBeNull();
  });
});
