// @vitest-environment happy-dom
/**
 * #4367: the classic Membership page says why the server refused a tier
 * delete, in the server's own words: the members refusal, and OD1's refusal
 * for the tier RevenueCat maps. Before, every refusal was the same generic
 * "please try again" toast, which a 5xx and a network failure still get.
 * #5547: a refusal with no words offers no retry (house rule 11); a delete is
 * said only after the tiers are read again, and focus then moves to the tiers
 * heading, as the card it was on is gone (house rules 2 and 8). Runs on the
 * app's own query client, with only the retry delay zeroed.
 */
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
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
}));
const toasts = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));

vi.mock("@/lib/api/adminModulesApi", () => api);
// A head-office Super Admin: only one may add, edit or delete a tier (#5547).
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({ apiRole: "superadmin", canMutateGlobal: true }),
}));
vi.mock("react-hot-toast", () => ({ default: toasts }));

import MembershipManagement from "./MembershipManagement";
import { makeQueryClient } from "@/lib/query/queryClient";

const GENERIC =
  "Couldn't remove the membership tier. Please try again, or contact an administrator if it continues.";
const REFUSED =
  "Not removed: the server refused it without saying why. Ask an administrator.";

function renderScreen() {
  // House rule 2: the app's own client; only the retry delay is zeroed.
  const queryClient = makeQueryClient();
  const defaults = queryClient.getDefaultOptions();
  queryClient.setDefaultOptions({
    ...defaults,
    queries: { ...defaults.queries, retryDelay: 0 },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MembershipManagement />
    </QueryClientProvider>,
  );
}

/** The admin client rejects with the response: `{ status, data }`. */
function refusal(status: number, data: unknown) {
  return {
    status,
    data:
      typeof data === "object" && data !== null
        ? { statusCode: status, ...data }
        : data,
  };
}

async function deleteTheTier() {
  const remove = await screen.findByRole("button", { name: "Delete" });
  await waitFor(() => expect(remove).not.toHaveAttribute("aria-disabled"));
  fireEvent.click(remove);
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
  // Reset, not clear: a queued answer a failed test left must not reach the
  // next test.
  vi.resetAllMocks();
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

  it("shows the server's words for any refusal below 500", async () => {
    api.deleteMembershipTier.mockRejectedValueOnce(
      refusal(404, { message: "Tier tier-plus not found" }),
    );
    renderScreen();
    await deleteTheTier();

    await waitFor(() =>
      expect(toasts.error).toHaveBeenCalledWith("Tier tier-plus not found"),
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
        timestamp: "2026-11-03T08:00:00.000Z",
        path: "/admin/membership/tiers/tier-plus",
      }),
    ],
    [
      "a 503 with words",
      refusal(503, {
        message: "Service Unavailable",
        timestamp: "2026-11-03T08:00:00.000Z",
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
    api.deleteMembershipTier.mockRejectedValueOnce(rejection);
    renderScreen();
    await deleteTheTier();

    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith(GENERIC));
    expect(toasts.error).toHaveBeenCalledTimes(1);
  });

  // House rule 11 (#5547): retrying cannot change a refusal, so one with no
  // words offers no retry; a timeout or a rate limit may pass on another try.
  it.each([
    [
      "an edge page's 403 with no words",
      refusal(403, "<html>Access denied</html>"),
      REFUSED,
    ],
    ["a 400 with no message", refusal(400, {}), REFUSED],
    ["a rate limit with no words", refusal(429, {}), GENERIC],
    ["a 408 timeout with no words", refusal(408, {}), GENERIC],
  ])("says what fits for %s (#5547)", async (_label, rejection, words) => {
    api.deleteMembershipTier.mockRejectedValueOnce(rejection);
    renderScreen();
    await deleteTheTier();

    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith(words));
  });

  it("says a delete only after the tiers are read again, then moves focus to the tiers heading (#5547)", async () => {
    let land: (tiers: unknown[]) => void = () => {};
    api.deleteMembershipTier.mockResolvedValueOnce({ deleted: true });
    renderScreen();
    await screen.findByRole("button", { name: "Delete" });
    api.getMembershipTiers.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          land = resolve;
        }),
    );
    await deleteTheTier();

    await waitFor(() =>
      expect(api.getMembershipTiers).toHaveBeenCalledTimes(2),
    );
    expect(toasts.success).not.toHaveBeenCalled();
    await act(async () => {
      land([]);
    });
    await waitFor(() =>
      expect(toasts.success).toHaveBeenCalledWith("Tier removed"),
    );
    const heading = screen.getByRole("heading", { name: "Membership tiers" });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(heading).toHaveAttribute("tabindex", "-1");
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
