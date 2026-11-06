// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  getSubscriptionStats: vi.fn(),
  getSubscriptionPlans: vi.fn(),
  getSubscriptions: vi.fn(),
  deleteSubscriptionPlan: vi.fn(),
  postSubscriptionPlan: vi.fn(),
  putSubscriptionPlan: vi.fn(),
}));

vi.mock("@/lib/api/adminModulesApi", () => api);
// #5287: a Super Admin whose markets include Thailand, who may change plans.
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({ apiRole: "superadmin", canMutateThbList: true }),
}));
vi.mock("react-hot-toast", () => ({
  default: { error: vi.fn(), success: vi.fn() },
}));

import SubscriptionManagement from "./SubscriptionManagement";

function renderTable() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <SubscriptionManagement />
    </QueryClientProvider>,
  );
}

function setViewport(widthPx: number) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: widthPx,
  });
}

beforeEach(() => {
  api.getSubscriptionStats.mockResolvedValue({
    totalSubscriptions: 1,
    activeSubscriptions: 1,
    cancelledSubscriptions: 0,
    activePlanValue: 0,
  });
  api.getSubscriptionPlans.mockResolvedValue([
    {
      id: "plan-1",
      name: "Monthly",
      description: "Billed every month",
      price: 149,
      currency: "THB",
      billingCycle: "monthly",
      features: [],
      trialDays: 0,
      status: "active",
      subscriberCount: 1,
    },
  ]);
  api.getSubscriptions.mockResolvedValue({
    data: [
      {
        id: "sub-1",
        userId: "u-1",
        userName: "Somchai",
        planId: "plan-1",
        planName: "Monthly",
        billingCycle: "monthly",
        amount: 149,
        currency: "THB",
        startDate: "2026-01-01T00:00:00.000Z",
        nextBillingDate: "2026-02-01T00:00:00.000Z",
        pausedAt: null,
        cancelledAt: null,
        status: "active",
      },
    ],
    page: 1,
    totalPages: 1,
    total: 1,
    limit: 10,
  });
});

afterEach(() => {
  setViewport(1280);
  cleanup();
});

describe("SubscriptionManagement list layout", () => {
  it("given a phone-width container > then each subscription is a card, not a table row", async () => {
    setViewport(800);
    renderTable();
    expect(await screen.findByRole("article")).toBeInTheDocument();
    expect(screen.getByText("Somchai")).toBeInTheDocument();
    expect(screen.queryByRole("columnheader")).not.toBeInTheDocument();
  });

  it("given a desktop-width container > then the table is still shown", async () => {
    setViewport(1280);
    renderTable();
    await waitFor(() => {
      expect(
        screen.getByRole("columnheader", { name: "User" }),
      ).toBeInTheDocument();
    });
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
  });
});
