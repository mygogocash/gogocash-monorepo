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
  postMembershipTier: vi.fn(),
  putMembershipTier: vi.fn(),
}));
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));

vi.mock("@/lib/api/adminModulesApi", () => api);
vi.mock("react-hot-toast", () => ({ default: toast }));

import MembershipManagement from "./MembershipManagement";

const GUARD_MESSAGE =
  "This is the GoGoPass tier that paying members are on, so it can't be deleted or turned off. To stop new GoGoPass sales, ask engineering to close sales instead.";

function renderScreen() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MembershipManagement />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.stubGlobal(
    "confirm",
    vi.fn(() => true),
  );
  api.getMembershipStats.mockResolvedValue({
    totalActiveMembers: 1,
    newThisMonth: 0,
    churnRate: null,
    revenueMtd: null,
  });
  api.getMembershipTiers.mockResolvedValue([
    {
      id: "tier-gogopass",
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
      memberCount: 1,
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
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("MembershipManagement tier guard", () => {
  it("given the API refuses to delete the GoGoPass tier > then the toast says why, not a generic failure", async () => {
    api.deleteMembershipTier.mockRejectedValue({
      response: { status: 409, data: { message: GUARD_MESSAGE } },
    });
    renderScreen();

    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(GUARD_MESSAGE);
    });
  });

  it("given the API refuses a tier save > then the toast carries the API reason", async () => {
    api.putMembershipTier.mockRejectedValue({
      response: { status: 409, data: { message: GUARD_MESSAGE } },
    });
    renderScreen();

    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    fireEvent.click(await screen.findByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(GUARD_MESSAGE);
    });
  });
});
