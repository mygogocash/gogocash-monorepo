// @vitest-environment happy-dom
/**
 * #5535: the classic Membership page says why the server refused a tier save,
 * in the server's own words, as the delete does since #4367: above all the
 * refusal to turn Off the tier RevenueCat maps (founder, 4 Nov 2026, batch 4
 * item 8). Before, every save failure was one generic "please try again"
 * toast, which a 5xx and a network failure still get.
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
  ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_OFF_MESSAGE,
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
  "Couldn't save the membership tier. Please try again, or contact an administrator if it continues.";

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

/** Edit the tier, untick Active and press Save. */
async function turnTheTierOff() {
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  fireEvent.click(await screen.findByRole("checkbox", { name: "Active" }));
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(api.putMembershipTier).toHaveBeenCalledTimes(1));
  expect(api.putMembershipTier.mock.calls[0]?.[0]).toBe("tier-plus");
  expect(api.putMembershipTier.mock.calls[0]?.[1]).toMatchObject({
    isActive: false,
  });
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

describe("MembershipManagement tier save refusals (#5535)", () => {
  it("shows the server's words when it refuses to turn Off the tier RevenueCat maps, and keeps the form open", async () => {
    api.putMembershipTier.mockRejectedValueOnce(
      refusal(409, {
        message: ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_OFF_MESSAGE,
        code: ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_CODE,
      }),
    );
    renderScreen();
    await turnTheTierOff();

    await waitFor(() =>
      expect(toasts.error).toHaveBeenCalledWith(
        ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_OFF_MESSAGE,
      ),
    );
    expect(toasts.error).toHaveBeenCalledTimes(1);
    expect(toasts.success).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Save" })).toBeTruthy();
  });

  it("shows the server's words for any other refusal below 500", async () => {
    api.putMembershipTier.mockRejectedValueOnce(
      refusal(400, { message: "property isActive should not exist" }),
    );
    renderScreen();
    await turnTheTierOff();

    await waitFor(() =>
      expect(toasts.error).toHaveBeenCalledWith(
        "property isActive should not exist",
      ),
    );
  });

  // The API's filter answers an unexpected failure with this envelope
  // (sanitised-exception.filter.ts): its words give the admin no reason and no
  // next step, so a 5xx and a network failure keep the general words.
  it.each([
    [
      "the API's 500 envelope",
      refusal(500, {
        message: "Internal server error",
        timestamp: "2026-11-05T08:00:00.000Z",
        path: "/admin/membership/tiers/tier-plus",
      }),
    ],
    ["a 500 with no words", refusal(500, {})],
    [
      "a network failure",
      new Error(
        "Couldn't reach the server. Check your connection and try again.",
      ),
    ],
  ])("keeps the general words for %s", async (_label, rejection) => {
    api.putMembershipTier.mockRejectedValueOnce(rejection);
    renderScreen();
    await turnTheTierOff();

    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith(GENERIC));
    expect(toasts.error).toHaveBeenCalledTimes(1);
  });
});
