import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * My Rating Score pull to refresh: the drawn page (look B) scrolls itself, so
 * its own ScrollView carries the one RefreshControl, and a pull re-reads the
 * member's rating. Today's page (wide screens, mix off) refreshes the same data
 * through the account shell.
 */
const screenSize = vi.hoisted(() => ({ width: 390 }));
const rating = vi.hoisted(() => ({ refresh: vi.fn(async () => undefined) }));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    useWindowDimensions: () => ({ fontScale: 1, height: 844, scale: 1, width: screenSize.width }),
  };
});

vi.mock("expo-router", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("expo-router");
  return {
    ...actual,
    useRouter: () => ({ back: vi.fn(), canGoBack: () => true, navigate: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  };
});

vi.mock("@mobile/rating/useUserRating", async () => {
  const { mapRatingToViewModel } = await vi.importActual<typeof import("@mobile/rating/mapRatingToViewModel")>(
    "@mobile/rating/mapRatingToViewModel",
  );
  return {
    useUserRating: () => ({
      error: null,
      refresh: rating.refresh,
      retry: vi.fn(),
      status: "ready",
      viewModel: mapRatingToViewModel(null),
    }),
  };
});

import { CustomerCreditScoreScreen } from "@mobile/screens/CustomerCreditScoreScreen";
import { getOnlyRefreshControl, pullToRefresh } from "@mobile/test-support/refreshControls";

function renderScore() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(createElement(QueryClientProvider, { client: queryClient }, createElement(CustomerCreditScoreScreen)));
}

beforeEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "guideRatingScore";
  screenSize.width = 390;
  rating.refresh.mockClear();
});

afterEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
});

describe("My Rating Score · pull to refresh", () => {
  it("drawn page > given a pull > one RefreshControl on its own scroll, and it re-reads the rating", async () => {
    const { container } = renderScore();
    expect(getOnlyRefreshControl(container).element?.contains(screen.getByTestId("score-guide-screen"))).toBe(true);
    await pullToRefresh(container);
    expect(rating.refresh).toHaveBeenCalledTimes(1);
    expect(getOnlyRefreshControl(container).refreshing).toBe(false);
  });

  it("today's page > given the mix off > a pull re-reads the rating too", async () => {
    process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
    const { container } = renderScore();
    await pullToRefresh(container);
    expect(rating.refresh).toHaveBeenCalledTimes(1);
  });
});
