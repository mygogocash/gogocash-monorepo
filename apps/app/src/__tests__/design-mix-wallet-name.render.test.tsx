import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

// designMix.ts reads EXPO_PUBLIC_DESIGN_MIX on use, and only in a dev build.
vi.hoisted(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "appTextRules";
});

// Same seam as customer-wallet.render.test.tsx.
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

import { ToastProvider } from "@mobile/components/Toast";
import { CustomerWalletScreen } from "@mobile/screens/CustomerWalletScreen";

describe("wallet card in the local design mix: lighter text (owner, 2026-10-07)", () => {
  it("member name > given the app text rules > then it is Regular, not Bold", async () => {
    // Owner's example: "Mock User" on the wallet card should read Regular.
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390, writable: true });
    act(() => window.dispatchEvent(new Event("resize")));
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(ToastProvider, null, createElement(CustomerWalletScreen)),
      ),
    );
    const name = await screen.findByTestId("wallet-hero-name");
    expect(getComputedStyle(name).fontWeight).toBe("400");
  });
});
