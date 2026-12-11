import { createElement } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Search across the desktop line (1024): slice 1.4, item 19. The desktop search surface is
 * home (UX-03), so a visit that opens at desktop width goes there. A window that crosses the
 * line after the page opened (a foldable opened, a tablet turned, a browser resized) keeps
 * the page and the words typed in it.
 */
const screenSize = vi.hoisted(() => ({ width: 390 }));
const nav = vi.hoisted(() => ({ replace: vi.fn(), setParams: vi.fn() }));
const analytics = vi.hoisted(() => ({ trackSearchOpen: vi.fn(), trackSearchSubmit: vi.fn() }));

vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return { ...actual, useWindowDimensions: () => ({ fontScale: 1, height: 844, scale: 1, width: screenSize.width }) };
});

vi.mock("expo-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("expo-router")>()),
  useLocalSearchParams: () => ({}),
  usePathname: () => "/search",
  useRouter: () => ({ back: vi.fn(), canGoBack: () => true, navigate: vi.fn(), push: vi.fn(), replace: nav.replace, setParams: nav.setParams }),
}));

// Every search resolves at once with no rows, so the results-resolved signal can fire.
vi.mock("@mobile/account/useOfferSearch", () => ({
  useOfferSearch: () => ({ matches: [], status: "ready" }),
}));

vi.mock("@mobile/analytics/events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/analytics/events")>()),
  trackSearchOpen: analytics.trackSearchOpen,
  trackSearchSubmit: analytics.trackSearchSubmit,
}));

import { CustomerSearchScreen } from "@mobile/screens/CustomerSearchScreen";

/** Redraws the screen after each width change, as a fold or a rotation does. */
function drawSearch(width: number) {
  screenSize.width = width;
  const view = render(createElement(CustomerSearchScreen));
  return {
    resizeTo(next: number) {
      screenSize.width = next;
      act(() => view.rerender(createElement(CustomerSearchScreen)));
    },
  };
}

const searchBox = () => screen.getByTestId("mobile-search-input") as HTMLInputElement;

beforeEach(() => {
  globalThis.localStorage.clear();
  nav.replace.mockReset();
  nav.setParams.mockReset();
  analytics.trackSearchOpen.mockReset();
  analytics.trackSearchSubmit.mockReset();
});
afterEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
});

describe("Search across the desktop line (1024)", () => {
  it.each([
    ["today's page", "none"],
    ["the new search page", "guideSearch"],
  ])("%s > words typed at 390, then 1280 wide > no trip home, and the words stay there and back at 390", (_page, mix) => {
    process.env.EXPO_PUBLIC_DESIGN_MIX = mix;
    const page = drawSearch(390);
    fireEvent.change(searchBox(), { target: { value: "Shopee" } });

    page.resizeTo(1280);
    expect(nav.replace).not.toHaveBeenCalled();
    expect(searchBox().value).toBe("Shopee");

    page.resizeTo(390);
    expect(searchBox().value).toBe("Shopee");
    expect(nav.replace).not.toHaveBeenCalled();
    expect(nav.setParams).not.toHaveBeenCalled();
    expect(analytics.trackSearchOpen).toHaveBeenCalledTimes(1);
  });

  it("the page crossed to 1280 > new words still send the results-resolved signal", () => {
    const page = drawSearch(390);
    page.resizeTo(1280);
    fireEvent.change(searchBox(), { target: { value: "Lazada" } });

    expect(analytics.trackSearchSubmit).toHaveBeenCalledWith(
      null,
      expect.objectContaining({ queryLength: 6, source: "mobile_search" }),
    );
  });

  it("a visit that opens at 1280 > still goes home (UX-03), and draws and counts no page even if the window narrows before it leaves", () => {
    const page = drawSearch(1280);

    expect(nav.replace).toHaveBeenCalledWith("/");
    expect(screen.queryByTestId("mobile-search-input")).toBeNull();

    page.resizeTo(390);
    expect(screen.queryByTestId("mobile-search-input")).toBeNull();
    expect(analytics.trackSearchOpen).not.toHaveBeenCalled();
  });
});
