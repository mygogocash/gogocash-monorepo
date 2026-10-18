import { createElement, forwardRef } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { RefreshControl } from "react-native";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Preview bug sweep (2026-10-09), brand page from the design guide. A coupon
 * card does what the team's v2 coupon ticket (ShopV2CouponTicket) does for the
 * same coupon: a visible code copies, a link coupon goes to the screen's
 * hand-off, and a coupon that can be neither is not a working button.
 */
const state = vi.hoisted(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "appTextRules,guideBrand";
  return {
    copy: vi.fn(async (_text: string) => true),
    haptic: vi.fn(),
  };
});
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("@mobile/lib/clipboard", () => ({ copyToClipboard: state.copy }));
vi.mock("@mobile/lib/hapticMoment", () => ({ playHaptic: state.haptic }));

// Same seams as design-guide-brand.render.test.tsx, plus the touch-area probe
// from design-guide-kit-fixes.render.test.tsx: react-native-web drops
// `hitSlop`, so the probe writes the touch area a control asks for onto it.
const viewport = { fontScale: 1, height: 852, scale: 2, width: 393 };
vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  const Pressable = forwardRef<unknown, Record<string, unknown>>(function SlopProbe(props, ref) {
    return createElement(actual.Pressable as never, { ...props, dataSet: { hitSlop: JSON.stringify(props.hitSlop ?? null) }, ref });
  });
  return { ...actual, Pressable, useWindowDimensions: () => viewport };
});

import type { ShopCoupon } from "@mobile/api/shopCouponTypes";
import { ToastProvider } from "@mobile/components/Toast";
import { webShopDetailGroceryGalaxy } from "@mobile/design/webDesignParity";
import type { ShopDetail } from "@mobile/screens/customerShopDetail/shopDetailModel";
import { guideSampleCoupon } from "@mobile/screens/guide/brand/brandGuideModel";
const { BrandGuideBody } = await import("@mobile/screens/guide/brand/BrandGuide");

const shop = webShopDetailGroceryGalaxy as unknown as ShopDetail;

// One coupon per action of resolveShopV2CouponAction, each with its own headline.
const codeCoupon: ShopCoupon = { ...guideSampleCoupon("c:copy", "Code deal", 200, "cash", "2026-10-12"), code: "GOGO200", codeEnabled: true, linkAvailable: false };
const linkCoupon: ShopCoupon = { ...guideSampleCoupon("c:use", "Link deal", 8, "percent", "2026-10-20"), codeEnabled: false, linkAvailable: true };
const codeMissingCoupon: ShopCoupon = { ...guideSampleCoupon("c:no-code", "Code missing", 15, "percent", "2026-10-20"), code: null, codeEnabled: true, linkAvailable: true };
const linkMissingCoupon: ShopCoupon = { ...guideSampleCoupon("c:no-link", "Link missing", 50, "cash", "2026-10-20"), codeEnabled: false, linkAvailable: false };

function renderBrand(coupons: readonly ShopCoupon[]) {
  const onUseCoupon = vi.fn();
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(
        ToastProvider,
        null,
        createElement(BrandGuideBody, {
          cover: null,
          coupons,
          dock: null,
          isAuthed: true,
          onShare: vi.fn(),
          onShopNow: vi.fn(),
          onUseCoupon,
          refreshControl: createElement(RefreshControl, { onRefresh: () => {}, refreshing: false }),
          shop,
          topInset: 0,
          bottomInset: 0,
        }),
      ),
    ),
  );
  return onUseCoupon;
}

/** The drawn coupon card that carries this headline. */
const cardOf = (headline: string) => {
  const card = screen.getByText(headline).closest<HTMLElement>('[role="button"]');
  if (!card) throw new Error(`no coupon card for ${headline}`);
  return card;
};

/** The touch area each side gets beyond the drawn box (a number means every side). */
const slopOf = (el: HTMLElement) => {
  const raw = JSON.parse(el.getAttribute("data-hit-slop") ?? "null") as number | Partial<Record<"bottom" | "left" | "right" | "top", number>> | null;
  const all = typeof raw === "number" ? raw : 0;
  const sides = typeof raw === "object" && raw ? raw : {};
  return { bottom: sides.bottom ?? all, left: sides.left ?? all, right: sides.right ?? all, top: sides.top ?? all };
};

beforeEach(() => {
  state.copy.mockReset();
  state.copy.mockImplementation(async () => true);
  state.haptic.mockReset();
});

describe("design guide brand fixes (preview bug sweep, 2026-10-09)", () => {
  it("coupon card > given a coupon with a code > then a tap copies the code and confirms it, without starting the shop hand-off", async () => {
    const onUseCoupon = renderBrand([codeCoupon]);
    fireEvent.click(cardOf("฿200 off"));
    await waitFor(() => expect(state.copy).toHaveBeenCalledWith("GOGO200"));
    expect(await screen.findByText("Copied to clipboard")).toBeTruthy();
    expect(state.haptic).toHaveBeenCalledWith("valueCopied");
    expect(onUseCoupon).not.toHaveBeenCalled();
  });

  it("coupon card > given the code cannot reach the clipboard > then it says the copy failed and claims nothing", async () => {
    state.copy.mockImplementation(async () => false);
    renderBrand([codeCoupon]);
    fireEvent.click(cardOf("฿200 off"));
    expect(await screen.findByText("Could not copy. Please try again.")).toBeTruthy();
    expect(screen.queryByText("Copied to clipboard")).toBeNull();
    expect(state.haptic).not.toHaveBeenCalled();
  });

  it("coupon card > given a link coupon > then a tap hands the coupon to the screen", () => {
    const onUseCoupon = renderBrand([linkCoupon]);
    fireEvent.click(cardOf("8% off"));
    expect(onUseCoupon).toHaveBeenCalledWith(linkCoupon);
    expect(state.copy).not.toHaveBeenCalled();
  });

  it("coupon card > given an enabled code with no value > then the card is not a working button and never falls back to the link", () => {
    const onUseCoupon = renderBrand([codeMissingCoupon]);
    const card = cardOf("15% off");
    fireEvent.click(card);
    expect(card.getAttribute("aria-disabled")).toBe("true");
    expect(onUseCoupon).not.toHaveBeenCalled();
    expect(state.copy).not.toHaveBeenCalled();
  });

  it("coupon card > given a code-less coupon whose link is unavailable > then the card is not a working button", () => {
    const onUseCoupon = renderBrand([linkMissingCoupon]);
    const card = cardOf("฿50 off");
    fireEvent.click(card);
    expect(card.getAttribute("aria-disabled")).toBe("true");
    expect(onUseCoupon).not.toHaveBeenCalled();
  });

  it("category chip > given the drawn 28-high chip > then it still answers a 44 touch, without reaching sideways into the rate chip", () => {
    renderBrand([]);
    const chip = screen.getByText(shop.category).closest<HTMLElement>('[role="link"]');
    if (!chip) throw new Error("no category chip");
    const slop = slopOf(chip);
    expect(28 + slop.top + slop.bottom).toBeGreaterThanOrEqual(44);
    expect(slop.left + slop.right).toBe(0);
  });
});
