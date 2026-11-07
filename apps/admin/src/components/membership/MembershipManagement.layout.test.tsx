// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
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
vi.mock("react-hot-toast", () => ({
  default: { error: vi.fn(), success: vi.fn() },
}));

import MembershipManagement from "./MembershipManagement";

function renderTable() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MembershipManagement />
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
  api.getMembershipStats.mockResolvedValue({
    totalActiveMembers: 1,
    newThisMonth: 0,
    churnRate: null,
    revenueMtd: null,
  });
  api.getMembershipTiers.mockResolvedValue([
    {
      id: "tier-plus",
      name: "GoGoPass Plus",
      description: "",
      monthlyPrice: 199,
      annualPrice: 0,
      color: "#16a34a",
      icon: "star",
      benefits: [],
      cashbackRate: 5,
      maxCashbackPerMonth: 0,
      isActive: true,
      memberCount: 1,
    },
  ]);
  api.getMembershipUsers.mockResolvedValue({
    data: [
      {
        userId: "u-1",
        userName: "Somchai",
        email: "somchai@example.com",
        tierId: "tier-plus",
        tierName: "GoGoPass Plus",
        startDate: "2026-01-01T00:00:00.000Z",
        expiryDate: "2026-12-31T00:00:00.000Z",
        autoRenew: true,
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

describe("MembershipManagement list layout", () => {
  it("given a phone-width container > then each member is a card, not a table row", async () => {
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
