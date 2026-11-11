// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  getMembershipStats: vi.fn(),
  getMembershipTiers: vi.fn(),
  getMembershipUsers: vi.fn(),
  deleteMembershipTier: vi.fn(),
}));

vi.mock("@/lib/api/adminModulesApi", () => api);
// A head-office Super Admin: only one may add, edit or delete a tier (#5547).
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({ apiRole: "superadmin", canMutateThbList: true }),
}));

import MembershipManagement from "./MembershipManagement";

// The API accepts one status from active/cancelled/expired and no status for
// "all". The page used to send "active,paused,cancelled,expired", which the API
// answered with 400, so the member list never loaded (#2887).
const API_STATUSES = ["active", "cancelled", "expired"];

function renderScreen() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MembershipManagement />
    </QueryClientProvider>,
  );
}

function lastUsersParams() {
  const calls = api.getMembershipUsers.mock.calls;
  return calls[calls.length - 1][0];
}

beforeEach(() => {
  api.getMembershipStats.mockResolvedValue({
    totalActiveMembers: 0,
    newThisMonth: 0,
    churnRate: null,
    revenueMtd: null,
  });
  api.getMembershipTiers.mockResolvedValue([
    {
      id: "tier-plus",
      name: "GoGoPass Plus",
      description: "",
      monthlyPrice: 49,
      annualPrice: 490,
      color: "#16a34a",
      icon: "star",
      benefits: [],
      cashbackRate: 0,
      maxCashbackPerMonth: 0,
      isActive: true,
      memberCount: 0,
    },
  ]);
  api.getMembershipUsers.mockResolvedValue({
    data: [],
    page: 1,
    totalPages: 0,
    total: 0,
    limit: 10,
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("MembershipManagement member filters", () => {
  it("sends no status for All statuses", async () => {
    renderScreen();
    await waitFor(() => expect(api.getMembershipUsers).toHaveBeenCalled());
    expect(lastUsersParams()).toMatchObject({ tierId: "tier-plus" });
    expect(lastUsersParams().status).toBeUndefined();
  });

  it("offers only statuses the API accepts, and sends the one picked", async () => {
    renderScreen();
    const select = await screen.findByLabelText("Filter by status");
    const values = Array.from(
      select.querySelectorAll("option"),
      (o) => o.value,
    ).filter(Boolean);
    expect(values).toEqual(API_STATUSES);

    fireEvent.change(select, { target: { value: "expired" } });
    await waitFor(() => expect(lastUsersParams().status).toBe("expired"));
  });

  it("sends only the auto-renew flag when filtering by auto-renew", async () => {
    renderScreen();
    const filter = await screen.findByLabelText("Sort by");
    fireEvent.change(filter, { target: { value: "autorenew-no" } });
    await waitFor(() => expect(lastUsersParams().autoRenew).toBe("false"));
    expect(lastUsersParams().status).toBeUndefined();
  });
});
