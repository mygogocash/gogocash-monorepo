// @vitest-environment happy-dom
/**
 * #4367: the classic Membership page says why the server refused a tier
 * delete, in the server's own words: the members refusal, and OD1's refusal
 * for the tier RevenueCat maps. Before, every refusal was the same generic
 * "please try again" toast.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_CODE,
  ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_MESSAGE,
  adminV2MembershipTierInUseMessage,
} from "@gogocash/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  getMembershipStats: vi.fn(),
  getMembershipTiers: vi.fn(),
  getMembershipUsers: vi.fn(),
  deleteMembershipTier: vi.fn(),
  postMembershipTier: vi.fn(),
  putMembershipTier: vi.fn(),
}));
const toasts = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));

vi.mock("@/lib/api/adminModulesApi", () => api);
vi.mock("react-hot-toast", () => ({ default: toasts }));

import MembershipManagement from "./MembershipManagement";

const GENERIC =
  "Couldn't remove the membership tier. Please try again, or contact an administrator if it continues.";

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

/** The admin client rejects with the response: `{ status, data }`. */
function refusal(status: number, data: Record<string, unknown>) {
  return { status, data: { statusCode: status, ...data } };
}

async function deleteTheTier() {
  fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
  // TanStack Query passes the mutation context as a second argument.
  await waitFor(() =>
    expect(api.deleteMembershipTier.mock.calls[0]?.[0]).toBe("tier-plus"),
  );
}

beforeEach(() => {
  vi.stubGlobal(
    "confirm",
    vi.fn(() => true),
  );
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
  vi.unstubAllGlobals();
});

describe("MembershipManagement tier delete refusals (#4367)", () => {
  it("shows OD1's words for the tier RevenueCat maps", async () => {
    api.deleteMembershipTier.mockRejectedValueOnce(
      refusal(409, {
        message: ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_MESSAGE,
        code: ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_CODE,
      }),
    );
    renderScreen();
    await deleteTheTier();

    await waitFor(() =>
      expect(toasts.error).toHaveBeenCalledWith(
        ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_MESSAGE,
      ),
    );
    expect(toasts.success).not.toHaveBeenCalled();
  });

  it("shows the members refusal's words", async () => {
    api.deleteMembershipTier.mockRejectedValueOnce(
      refusal(409, { message: adminV2MembershipTierInUseMessage(3) }),
    );
    renderScreen();
    await deleteTheTier();

    await waitFor(() =>
      expect(toasts.error).toHaveBeenCalledWith(
        adminV2MembershipTierInUseMessage(3),
      ),
    );
    expect(toasts.success).not.toHaveBeenCalled();
  });

  it("keeps the general words when the server sends none", async () => {
    api.deleteMembershipTier.mockRejectedValueOnce(refusal(500, {}));
    renderScreen();
    await deleteTheTier();

    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith(GENERIC));
  });

  it("sends nothing when the admin cancels the question", async () => {
    vi.stubGlobal(
      "confirm",
      vi.fn(() => false),
    );
    renderScreen();
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));

    expect(api.deleteMembershipTier).not.toHaveBeenCalled();
    expect(toasts.error).not.toHaveBeenCalled();
  });
});
