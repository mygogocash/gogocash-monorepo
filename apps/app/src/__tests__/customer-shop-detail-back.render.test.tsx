import { createElement, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Owner, 2026-10-03: "please add back button in the top left to let user tap to
// go back to previous page". This supersedes #1090 (founder review 2026-07-28),
// which had removed the floating back circle from the cover and left the OS
// gesture and the bottom nav as the only exits.
//
// This suite pins the legacy (non-v2) shop page, which still renders for every
// market on the legacy shell. The v2 page is pinned in
// shop-detail-v2.render.test.tsx.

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

// Fixtures mode: the merchant resource resolves "ready" synchronously, so the
// page (hero included) mounts without extra resource mocks.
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

beforeEach(() => {
  backMock.mockReset();
  replaceMock.mockReset();
  canGoBackMock.mockReset();
  canGoBackMock.mockReturnValue(true);
  setViewportWidth(390);
});

afterEach(() => {
  setViewportWidth(DEFAULT_WINDOW_WIDTH);
});

describe("CustomerShopDetailScreen back control (render) — owner 2026-10-03, supersedes #1090", () => {
  it("stages a Back button on the phone hero", () => {
    renderScreen();
    const back = screen.getByTestId("shop-detail-back");
    expect(screen.getByRole("button", { name: "Back" })).toBe(back);
    // It sits on the cover it used to be removed from, and the hero is intact.
    expect(screen.getByTestId("shop-detail-brand-name")).toBeTruthy();
  });

  it("given history to pop > goes back to the previous page", () => {
    renderScreen();
    fireEvent.click(screen.getByTestId("shop-detail-back"));
    expect(backMock).toHaveBeenCalledTimes(1);
    expect(replaceMock).not.toHaveBeenCalled();
  });

  it("given no history (deep link, refresh, cold start) > falls back to Home instead of doing nothing", () => {
    canGoBackMock.mockReturnValue(false);
    renderScreen();
    fireEvent.click(screen.getByTestId("shop-detail-back"));
    expect(backMock).not.toHaveBeenCalled();
    expect(replaceMock).toHaveBeenCalledWith("/");
  });

  it("never calls router.back or router.replace on mount", () => {
    renderScreen();
    expect(backMock).not.toHaveBeenCalled();
    expect(replaceMock).not.toHaveBeenCalled();
  });

  it("keeps desktop unchanged: browser back and the desktop header are its exits", () => {
    setViewportWidth(1280);
    renderScreen();
    expect(screen.getByTestId("shop-detail-brand-name")).toBeTruthy();
    expect(screen.queryByTestId("shop-detail-back")).toBeNull();
  });
});
