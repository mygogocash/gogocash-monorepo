// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import UserActiveBenefits from "./UserActiveBenefits";

const api = vi.hoisted(() => ({
  getCreditScoreDetail: vi.fn(),
  getMembershipTiers: vi.fn(),
  getMembershipUsers: vi.fn(),
  getSubscriptionPlans: vi.fn(),
  getSubscriptions: vi.fn(),
  putMembershipUserAction: vi.fn(),
  putSubscriptionAction: vi.fn(),
}));

vi.mock("@/lib/api/adminModulesApi", () => api);
vi.mock("react-hot-toast", () => ({
  default: { success: vi.fn(), error: vi.fn() },
}));
// The scoring panels have their own tests; this file covers the billing rows.
vi.mock("@/components/credit-score/UserScoringPanel", () => ({
  default: () => null,
}));
vi.mock("@/components/credit-score/ScoringConfigQuickView", () => ({
  default: () => null,
}));

beforeEach(() => {
  api.getMembershipUsers.mockResolvedValue({
    data: [
      {
        userId: "u1",
        userName: "Somchai",
        email: "s@example.com",
        tierId: "t-plus",
        tierName: "GoGoPass Plus",
        startDate: "2026-10-01",
        expiryDate: "2026-10-31",
        autoRenew: true,
        status: "active",
      },
    ],
  });
  api.getMembershipTiers.mockResolvedValue([
    {
      id: "t-plus",
      name: "GoGoPass Plus",
      monthlyPrice: 49,
      cashbackRate: 2,
      maxCashbackPerMonth: 500,
      isActive: true,
    },
  ]);
  api.getSubscriptions.mockResolvedValue({
    data: [
      {
        id: "s1",
        userId: "u1",
        userName: "somchai.p",
        planId: "p1",
        planName: "Monthly",
        billingCycle: "monthly",
        amount: 49,
        currency: "THB",
        startDate: "2026-10-01",
        nextBillingDate: "2026-11-01",
        pausedAt: null,
        cancelledAt: null,
        status: "active",
      },
    ],
  });
  api.getSubscriptionPlans.mockResolvedValue([
    {
      id: "p1",
      name: "Monthly",
      description: "Billed every month",
      price: 49,
      currency: "THB",
      billingCycle: "monthly",
      features: [],
      trialDays: 30,
      status: "active",
      subscriberCount: 1,
    },
  ]);
  api.getCreditScoreDetail.mockResolvedValue({
    userId: "u1",
    currentScore: 712,
    tier: "gold",
    lastUpdated: new Date(2026, 9, 10).toISOString(),
    history: [],
    factors: [],
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Benefits tab on the withdraw detail (legacy page)", () => {
  it("billing history > no invented rows: the empty line shows under the real cards", async () => {
    render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <UserActiveBenefits withdrawUserId="u1" username="somchai.p" />
      </QueryClientProvider>,
    );
    // Wait for both cards to load, so the page has all the data it would have
    // used to build made-up rows.
    await screen.findAllByText("GoGoPass Plus");
    await screen.findAllByText("Monthly");
    // By the member's ID: the API's search matches only email and username.
    expect(api.getSubscriptions).toHaveBeenCalledWith({
      page: 1,
      limit: 20,
      userId: "u1",
    });
    expect(screen.getByText("No billing history.")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByText("Credit card")).toBeNull();
    expect(screen.queryByText("Paid")).toBeNull();
  });

  it("subscription card > no grace period and no auto-renew: the API stores neither (#5286)", async () => {
    render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <UserActiveBenefits withdrawUserId="u1" username="somchai.p" />
      </QueryClientProvider>,
    );
    const card = (await screen.findByText("30 days")).closest(
      ".rounded-2xl",
    ) as HTMLElement;
    expect(within(card).getByText("Trial")).toBeTruthy();
    expect(within(card).queryByText("Grace period")).toBeNull();
    expect(within(card).queryByText(/auto-renew/i)).toBeNull();
  });

  it("subscription card > an older active subscription shows over a newer cancelled one (#5514)", async () => {
    const active = (await api.getSubscriptions()).data[0];
    api.getSubscriptions.mockResolvedValue({
      data: [
        { ...active, id: "s-newer", status: "cancelled" },
        { ...active, id: "s-older", status: "active" },
      ],
    });
    render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <UserActiveBenefits withdrawUserId="u1" username="somchai.p" />
      </QueryClientProvider>,
    );
    const card = (await screen.findByText("30 days")).closest(
      ".rounded-2xl",
    ) as HTMLElement;
    expect(within(card).getByText("active")).toBeTruthy();
    expect(within(card).queryByText("cancelled")).toBeNull();
  });
});
