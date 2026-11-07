// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * #5287 (founder, 6 Nov 2026): the subscription plans are one THB list for
 * every market, so only a Super Admin whose markets include Thailand changes
 * them, as the API's `assertCanMutateThbList` takes it. The classic page
 * (shown while the `subscription` design piece is off) follows the same rule
 * as the redesigned page and the classic Membership page: anyone else sees
 * the plans with no Create, Edit or Delete.
 */

const api = vi.hoisted(() => ({
  getSubscriptionStats: vi.fn(),
  getSubscriptionPlans: vi.fn(),
  getSubscriptions: vi.fn(),
  deleteSubscriptionPlan: vi.fn(),
  postSubscriptionPlan: vi.fn(),
  putSubscriptionPlan: vi.fn(),
}));
const permissions = vi.hoisted(() => ({
  current: { apiRole: "superadmin", canMutateThbList: true } as {
    apiRole: string;
    canMutateThbList: boolean;
  },
}));

vi.mock("@/lib/api/adminModulesApi", () => api);
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => permissions.current,
}));
vi.mock("react-hot-toast", () => ({
  default: { error: vi.fn(), success: vi.fn() },
}));

import SubscriptionManagement from "./SubscriptionManagement";

const OUTSIDE_THAILAND =
  "Only admins whose markets include Thailand can change plans: one THB plan list serves every country.";

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <SubscriptionManagement />
    </QueryClientProvider>,
  );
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
    data: [],
    total: 0,
    page: 1,
    limit: 10,
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("SubscriptionManagement plan write gate (#5287)", () => {
  it("given a Super Admin whose markets include Thailand > then Create plan, Edit and Delete show", async () => {
    permissions.current = { apiRole: "superadmin", canMutateThbList: true };
    renderPage();

    expect((await screen.findAllByText("Monthly")).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "+ Create plan" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Edit" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Delete" })).toBeTruthy();
    expect(screen.queryByText(OUTSIDE_THAILAND)).toBeNull();
  });

  it("given a Super Admin whose markets leave out Thailand > then no plan control shows and the page says why", async () => {
    permissions.current = { apiRole: "superadmin", canMutateThbList: false };
    renderPage();

    expect((await screen.findAllByText("Monthly")).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "+ Create plan" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
    expect(screen.getByText(OUTSIDE_THAILAND)).toBeTruthy();
  });

  it("given an admin who is not a Super Admin > then no plan control shows", async () => {
    permissions.current = { apiRole: "support", canMutateThbList: true };
    renderPage();

    expect((await screen.findAllByText("Monthly")).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "+ Create plan" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
  });
});
