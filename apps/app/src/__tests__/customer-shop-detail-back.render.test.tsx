import { createElement, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

// #1090 REVERSAL. Founder 2026-07-13 (competitor reference screenshots) asked for
// a floating back button on the mobile hero cover; founder review of the #1090
// reference design on 2026-07-28 removed it — the reference stages no back
// affordance on this screen at all. Web has browser back, native has the OS
// gesture plus the bottom nav.
//
// This suite is kept, inverted, so the button cannot creep back in unnoticed: a
// future change that re-adds it has to argue with this file rather than silently
// pass a suite that no longer asserts anything.

// Same seam mock as customer-shop-detail.render.test.tsx — device locale is
// not under test and expo-localization touches the native `expo` global.
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

const backMock = vi.fn();
const replaceMock = vi.fn();
const canGoBackMock = vi.fn(() => true);

// Per-file override of the render-suite expo-router alias stub so the back
// handler's router calls are observable (pattern from customer-search.render).
vi.mock("expo-router", () => ({
  Link: ({ children }: { children?: ReactNode }) => createElement("a", {}, children),
  useLocalSearchParams: () => ({}),
  usePathname: () => "/shop/demo",
  useRouter: () => ({
    back: backMock,
    canGoBack: canGoBackMock,
    push: vi.fn(),
    replace: replaceMock,
  }),
}));

import { ToastProvider } from "@mobile/components/Toast";
import { CustomerShopDetailScreen } from "@mobile/screens/CustomerShopDetailScreen";

// Fixtures mode: the merchant resource resolves "ready" synchronously, so the
// mobile page (hero included) mounts without extra resource mocks.
function renderScreen() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(ToastProvider, {}, createElement(CustomerShopDetailScreen, {})),
    ),
  );
}

describe("CustomerShopDetailScreen back control (render) — #1090", () => {
  it("stages NO back control on the mobile hero", () => {
    renderScreen();
    expect(screen.queryByLabelText("Back")).toBeNull();
  });

  it("still mounts the hero it used to overlay", () => {
    renderScreen();
    // The cover art and the summary card are what the removed circle sat on; if
    // the hero itself regressed, the absence above would be meaningless.
    expect(screen.getByTestId("shop-detail-brand-name")).toBeTruthy();
  });

  it("never calls router.back or router.replace on mount", () => {
    backMock.mockClear();
    replaceMock.mockClear();
    renderScreen();
    expect(backMock).not.toHaveBeenCalled();
    expect(replaceMock).not.toHaveBeenCalled();
  });
});
