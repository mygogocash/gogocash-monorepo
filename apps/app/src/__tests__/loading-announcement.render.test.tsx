import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

/*
 * #1868 — two loading windows shimmered without saying anything.
 *
 * Skeleton.tsx hides every placeholder from assistive tech ON PURPOSE
 * (Skeleton.tsx:20-21,:31-41, pinned by skeleton.render.test.tsx:45-51): a
 * screen reader walking eight decorative grey blocks is worse than silence.
 * The announcement therefore belongs on the WRAPPER, exactly as
 * CustomerRouteState.tsx:169-178 already does it — role="progressbar" plus one
 * human label, with the placeholders staying hidden underneath.
 *
 * These are render tests rather than source-string ones because the thing that
 * matters is the accessibility TREE the two states produce, not the markup that
 * produced it.
 */

// Device locale is not under test — mock the native seam (same pattern as the
// other quest render tests) so happy-dom doesn't trip on the expo native global.
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

// bus.ts reads expo-constants for super-properties when quest telemetry mounts.
vi.mock("expo-constants", () => ({
  default: {
    expoConfig: {
      version: "1.0.0-test",
      ios: { buildNumber: "1" },
      android: { versionCode: 1 },
    },
  },
}));

vi.mock("@mobile/api/questTaskAnalytics", () => ({
  recordQuestTaskActivity: vi.fn(async () => false),
}));

// Both CustomerQuestScreen AND AccountPageShell read useWindowDimensions to
// decide the mobile/desktop branch. Mock that ONE react-native export and keep
// everything else pointed at react-native-web.
const viewport = { width: 375, height: 812, scale: 2, fontScale: 1 };
vi.mock("react-native", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("react-native");
  return { ...actual, useWindowDimensions: () => viewport };
});

// The Tasks panels need the task hooks; this suite is about the MY RANK card,
// so stub the task resource to empty-but-ready so the screen mounts.
vi.mock("@mobile/quest/questTaskResource", () => ({
  mergeQuestTaskCatalogProgress: (rows: unknown[]) => rows,
  useQuestTaskCatalog: () => ({
    error: null,
    questId: "507f1f77bcf86cd799439011",
    retry: vi.fn(),
    rows: [],
    status: "ready",
  }),
  useQuestTaskRows: () => ({
    error: null,
    retry: vi.fn(),
    rows: [],
    status: "ready",
  }),
}));

vi.mock("@mobile/quest/questRankResource", () => ({
  useQuestWindow: () => ({
    status: "ready",
    window: {
      startPath: "2026-07-01",
      endPath: "2026-07-31",
      scoring: null,
    },
  }),
  useQuestLeaderboard: () => ({
    lastSuccessfulAt: Date.now(),
    refreshing: false,
    retry: vi.fn(async () => undefined),
    rows: [],
    status: "loading",
    updateDelayed: false,
    usesFixture: false,
  }),
  useMyQuestRank: () => ({
    data: {
      rankValue: "12th",
      pointsValue: "1,250",
      spendingValue: "950",
      specialTasksValue: "300",
    },
    lastSuccessfulAt: Date.now(),
    refreshing: false,
    retry: vi.fn(async () => undefined),
    scoring: null,
    status: "loading",
    updateDelayed: false,
  }),
}));

import { ShopCouponDeals } from "@mobile/components/shop/ShopCouponDeals";
import { CustomerQuestScreen } from "@mobile/screens/CustomerQuestScreen";

describe("ShopCouponDeals loading window (#1868)", () => {
  it("announces the shimmer instead of showing a silent block", () => {
    render(
      createElement(ShopCouponDeals, {
        brandId: "brand-1",
        brandName: "Traveloka",
        coupons: [],
        emptySubtitle: "No deals yet",
        emptyTitle: "Nothing here",
        onRetry: vi.fn(),
        onUseCoupon: vi.fn(),
        status: "loading",
        title: "Deals",
      }),
    );

    expect(
      // Composed from the section's own title, so it stays in step with it.
      screen.getByRole("progressbar", { name: /Loading….*Deals/ }),
    ).toBeTruthy();
  });

  it("keeps the placeholders themselves hidden from assistive tech", () => {
    render(
      createElement(ShopCouponDeals, {
        brandId: "brand-1",
        brandName: "Traveloka",
        coupons: [],
        emptySubtitle: "No deals yet",
        emptyTitle: "Nothing here",
        onRetry: vi.fn(),
        onUseCoupon: vi.fn(),
        status: "loading",
        title: "Deals",
      }),
    );

    // One announcement, not one per grey block.
    const wrapper = screen.getByTestId("shop-coupon-loading");
    expect(wrapper.querySelectorAll('[aria-hidden="true"]').length).toBeGreaterThan(0);
    expect(screen.getAllByRole("progressbar")).toHaveLength(1);
  });

  it("says nothing once the deals have arrived", () => {
    render(
      createElement(ShopCouponDeals, {
        brandId: "brand-1",
        brandName: "Traveloka",
        coupons: [],
        emptySubtitle: "No deals yet",
        emptyTitle: "Nothing here",
        onRetry: vi.fn(),
        onUseCoupon: vi.fn(),
        status: "empty",
        title: "Deals",
      }),
    );

    expect(screen.queryByRole("progressbar")).toBeNull();
  });
});

describe("Quest My Rank loading window (#1868)", () => {
  function renderQuest() {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    return render(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(CustomerQuestScreen, {}),
      ),
    );
  }

  it("announces the rank and points shimmers while the card waits", () => {
    renderQuest();
    fireEvent.click(screen.getByText(/Leaderboard/));

    // Both halves of the My Rank card shimmer independently, so both need a
    // label — the rank and the points total are different facts. Each label is
    // composed from that half's own heading, so they cannot drift apart.
    expect(
      screen.getByRole("progressbar", { name: /Loading….*My Rank/ }),
    ).toBeTruthy();
    expect(
      screen.getByRole("progressbar", { name: /Loading….*My Total Points/ }),
    ).toBeTruthy();
  });

  it("leaves the placeholders hidden underneath the announcement", () => {
    renderQuest();
    fireEvent.click(screen.getByText(/Leaderboard/));

    expect(
      screen.getByTestId("quest-my-rank-loading").getAttribute("aria-hidden"),
    ).toBe("true");
    expect(
      screen.getByTestId("quest-my-points-loading").getAttribute("aria-hidden"),
    ).toBe("true");
  });
});
