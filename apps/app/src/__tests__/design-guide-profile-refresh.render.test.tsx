import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

// designMix.ts reads EXPO_PUBLIC_DESIGN_MIX on use, and only in a dev build.
vi.hoisted(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "appTextRules,guideProfile";
});

/*
 * Profile pull to refresh: the drawn page sits in the account shell (one
 * RefreshControl), and a pull re-reads what the page shows — the member's
 * profile AND the money on its card, which comes from the wallet read.
 */
const resources = vi.hoisted(() => ({ profile: vi.fn(async () => undefined), wallet: vi.fn(async () => undefined) }));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("@mobile/observability/client", () => ({ resetObservabilityIdentity: vi.fn() }));
vi.mock("@mobile/lib/clipboard", () => ({ copyToClipboard: vi.fn(async () => true) }));
vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return { ...actual, useWindowDimensions: () => ({ fontScale: 1, height: 812, scale: 2, width: 375 }) };
});
vi.mock("@mobile/account/customerAccountResource", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/account/customerAccountResource")>();
  return {
    ...actual,
    useCustomerAccountResource: (options: Parameters<typeof actual.useCustomerAccountResource>[0]) => {
      const real = actual.useCustomerAccountResource(options);
      if (options.resourceId === "profile") return { ...real, retry: resources.profile };
      if (options.resourceId === "wallet") return { ...real, retry: resources.wallet };
      return real;
    },
  };
});

import { ToastProvider } from "@mobile/components/Toast";
import { getOnlyRefreshControl, pullToRefresh } from "@mobile/test-support/refreshControls";
const { CustomerProfileScreen } = await import("@mobile/screens/CustomerProfileScreen");

function renderProfile() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    createElement(QueryClientProvider, { client: queryClient }, createElement(ToastProvider, {}, createElement(CustomerProfileScreen))),
  );
}

describe("Profile · pull to refresh", () => {
  it("given a pull > one RefreshControl, and both the profile and the card's money are read again", async () => {
    const { container } = renderProfile();
    await screen.findByTestId("guide-money-card");
    await pullToRefresh(container);
    expect(resources.profile).toHaveBeenCalledTimes(1);
    expect(resources.wallet).toHaveBeenCalledTimes(1);
    expect(getOnlyRefreshControl(container).refreshing).toBe(false);
  });
});
