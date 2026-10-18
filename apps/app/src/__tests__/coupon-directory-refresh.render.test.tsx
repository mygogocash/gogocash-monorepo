import { createElement, type ReactNode } from "react";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * /coupons (Home's Promos tile) lists every live coupon. Its page scroll carries
 * the one RefreshControl, and a pull re-reads the coupon list.
 */
const coupons = vi.hoisted(() => ({ retry: vi.fn(async () => undefined) }));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native")>();
  return {
    ...actual,
    useWindowDimensions: () => ({ fontScale: 1, height: 844, scale: 1, width: 390 }),
  };
});

vi.mock("expo-router", () => ({
  Link: ({ children }: { children?: ReactNode }) => createElement("a", {}, children),
  useLocalSearchParams: () => ({}),
  usePathname: () => "/coupons",
  useRouter: () => ({ back: vi.fn(), canGoBack: () => true, navigate: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}));

vi.mock("@mobile/account/customerAccountResource", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/account/customerAccountResource")>();
  return {
    ...actual,
    useCustomerAccountResource: () => ({
      data: [],
      endpoint: "/coupon/public",
      error: null,
      retry: coupons.retry,
      source: "backend",
      status: "ready",
    }),
  };
});

import { CustomerCouponDirectoryScreen } from "@mobile/screens/discovery/CustomerCouponDirectoryScreen";
import { getOnlyRefreshControl, pullToRefresh } from "@mobile/test-support/refreshControls";

beforeEach(() => {
  coupons.retry.mockClear();
});

describe("/coupons pull to refresh", () => {
  it("given a pull > one RefreshControl on the page scroll, and the coupon list is read again", async () => {
    const { container } = render(createElement(CustomerCouponDirectoryScreen));
    expect(getOnlyRefreshControl(container).element?.contains(screen.getByTestId("coupon-directory-scroll"))).toBe(true);
    await pullToRefresh(container);
    expect(coupons.retry).toHaveBeenCalledTimes(1);
    expect(getOnlyRefreshControl(container).refreshing).toBe(false);
  });
});
