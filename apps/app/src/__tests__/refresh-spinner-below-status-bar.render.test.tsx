import { createElement } from "react";
import { Text } from "react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

/*
 * Guide pages draw from the very top of the screen, so their scrollers start
 * under the status bar. Pulled, the iOS spinner sat beside the clock and the
 * Dynamic Island (seen on My favorites). Every phone pull-to-refresh now puts
 * its spinner one status bar lower.
 */
const inset = vi.hoisted(() => ({ top: 59 }));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return { ...actual, useWindowDimensions: () => ({ fontScale: 1, height: 844, scale: 1, width: 390 }) };
});
vi.mock("react-native-safe-area-context", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native-safe-area-context")>();
  return { ...actual, useSafeAreaInsets: () => ({ bottom: 0, left: 0, right: 0, top: inset.top }) };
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
    useUserRating: () => ({ error: null, refresh: vi.fn(), retry: vi.fn(), status: "ready", viewModel: mapRatingToViewModel(null) }),
  };
});

import { AccountPageShell } from "@mobile/components/AccountPageShell";
import { CustomerCreditScoreScreen } from "@mobile/screens/CustomerCreditScoreScreen";
import { getOnlyRefreshControl } from "@mobile/test-support/refreshControls";

function withClient(node: ReturnType<typeof createElement>) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return createElement(QueryClientProvider, { client: queryClient }, node);
}

afterEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
});

describe("pull to refresh · spinner below the status bar", () => {
  it("account shell (My favorites, Wallet, Profile…) > given a 59pt Dynamic Island > the spinner sits 59 down", () => {
    const { container } = render(
      withClient(createElement(AccountPageShell, { activeRouteId: "favorite", children: createElement(Text, null, "Saved"), onRefresh: vi.fn(), title: "My favorites" })),
    );
    expect(getOnlyRefreshControl(container).progressViewOffset).toBe(59);
  });

  it("a guide page with its own scroller (My Rating Score) > given a 59pt Dynamic Island > the spinner sits 59 down", () => {
    process.env.EXPO_PUBLIC_DESIGN_MIX = "guideRatingScore";
    const { container } = render(withClient(createElement(CustomerCreditScoreScreen)));
    expect(getOnlyRefreshControl(container).progressViewOffset).toBe(59);
  });
});
