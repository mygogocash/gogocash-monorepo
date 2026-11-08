import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

// designMix.ts reads EXPO_PUBLIC_DESIGN_MIX on use, and only in a dev build.
vi.hoisted(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "appTextRules,guideProfile";
});

// Same seams as design-guide-profile-fixes.render.test.tsx.
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("@mobile/observability/client", () => ({ resetObservabilityIdentity: vi.fn() }));
vi.mock("@mobile/lib/clipboard", () => ({ copyToClipboard: vi.fn(async () => true) }));

// Eight recommended shops: more than a phone's width holds, as on production.
const TOP = vi.hoisted(() =>
  ["Shopee", "Lazada", "Agoda", "Trip.com", "Klook Travel", "Uniqlo", "Nike", "Lotus's"].map((brand) => ({
    brand,
    cashback: "5%",
    href: `/brand/${brand}`,
    id: brand,
    label: "",
    logoUri: `https://logo.test/${brand}.png`,
    showGrabCoupon: false,
    tint: "#00AA80",
  })),
);
vi.mock("@mobile/design/guide/GuideShops", async () => {
  const actual = await vi.importActual<typeof import("@mobile/design/guide/GuideShops")>("@mobile/design/guide/GuideShops");
  return { ...actual, useGuideTopBrands: (limit: number) => TOP.slice(0, limit) };
});

import { ToastProvider } from "@mobile/components/Toast";
const { ProfileGuidePage } = await import("@mobile/screens/guide/profile/ProfileGuide");

function renderGuidePage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const identity = { amount: "0.00", currency: "THB", maskedId: "1234", name: "Member", userId: "user-1" };
  return render(
    createElement(QueryClientProvider, { client: queryClient }, createElement(ToastProvider, {}, createElement(ProfileGuidePage, { identity, items: [], onLogout: () => {} }))),
  );
}

describe("Profile guide, Recommended for you (founder report 2026-11-08: the row did not swipe on an iPhone)", () => {
  it("eight recommended shops > then all eight sit in the shared sideways scroller, each one a link, bleeding to the screen edge", () => {
    renderGuidePage();
    const row = screen.getByTestId("guide-profile-recommended");
    expect(getComputedStyle(row).overflowX).toBe("auto");
    expect(getComputedStyle(row).marginRight).toBe("-16px");
    const names = within(row)
      .getAllByRole("link")
      .map((link) => link.textContent);
    expect(names).toEqual(TOP.map((shop) => shop.brand));
  });
});
