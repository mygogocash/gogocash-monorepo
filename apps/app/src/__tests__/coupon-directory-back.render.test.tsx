import { createElement, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * /coupons is a stack page with no tab bar of its own, opened from Home's Promos
 * tile and "Deals and coupons". Before this it had no back control at all and
 * its "Coupons" heading sat under the status bar, so on a phone the only way out
 * was the iOS edge swipe.
 */

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

const viewport = { width: 390 };
vi.mock("react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native")>();
  return {
    ...actual,
    useWindowDimensions: () => ({ fontScale: 1, height: 844, scale: 1, width: viewport.width }),
  };
});

const router = {
  back: vi.fn(),
  canGoBack: vi.fn(() => true),
  navigate: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
};
vi.mock("expo-router", () => ({
  Link: ({ children }: { children?: ReactNode }) => createElement("a", {}, children),
  useLocalSearchParams: () => ({}),
  usePathname: () => "/coupons",
  useRouter: () => router,
}));

import { CustomerCouponDirectoryScreen } from "@mobile/screens/discovery/CustomerCouponDirectoryScreen";

function renderCoupons() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    createElement(QueryClientProvider, { client: queryClient }, createElement(CustomerCouponDirectoryScreen)),
  );
}

beforeEach(() => {
  viewport.width = 390;
  router.back.mockReset();
  router.navigate.mockReset();
  router.canGoBack.mockReset().mockReturnValue(true);
});

describe("/coupons back control", () => {
  it("given a phone > the page has a back control named for the page, and its title once", () => {
    renderCoupons();
    expect(screen.getByRole("button", { name: "Back: Coupons" })).toBeTruthy();
    expect(screen.getAllByText("Coupons")).toHaveLength(1);
  });

  it("given a page to return to > Back goes back to it", () => {
    renderCoupons();
    fireEvent.click(screen.getByRole("button", { name: "Back: Coupons" }));
    expect(router.back).toHaveBeenCalledTimes(1);
    expect(router.navigate).not.toHaveBeenCalled();
  });

  it("given a deep link with nothing behind it > Back lands on Home instead of doing nothing", () => {
    router.canGoBack.mockReturnValue(false);
    renderCoupons();
    fireEvent.click(screen.getByRole("button", { name: "Back: Coupons" }));
    expect(router.back).not.toHaveBeenCalled();
    expect(router.navigate).toHaveBeenCalledWith("/");
  });

  it("given a desktop width > no phone back row (the desktop header navigates), and the list keeps its heading", () => {
    viewport.width = 1280;
    renderCoupons();
    expect(screen.queryByRole("button", { name: "Back: Coupons" })).toBeNull();
    expect(screen.getAllByText("Coupons")).toHaveLength(1);
  });
});
