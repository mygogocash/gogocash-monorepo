// @vitest-environment happy-dom
/**
 * #5535: the classic Membership page says why the server refused a tier save,
 * in the server's own words, as the delete does since #4367: above all the
 * refusal to turn Off the tier RevenueCat maps (founder, 4 Nov 2026, batch 4
 * item 8). #5547: a save with no clear answer (a 5xx or no answer) may have
 * saved, so the page says so, closes the pop-up, reads the tiers again, and
 * keeps Add a tier off until that read lands (house rule 9).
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
}));
const tierApi = vi.hoisted(() => ({
  createTier: vi.fn(),
  updateTier: vi.fn(),
}));
const toasts = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));

vi.mock("@/lib/api/adminModulesApi", () => api);
vi.mock("@/redesign/membership/membershipApi", () => tierApi);
// A head-office Super Admin: only one may add, edit or delete a tier (#5547).
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({ apiRole: "superadmin", canMutateGlobal: true }),
}));
vi.mock("react-hot-toast", () => ({ default: toasts }));

import MembershipManagement from "./MembershipManagement";

const UNCONFIRMED =
  "We could not confirm the save, so it may have been saved. The list is read again: check the tier before you save it again.";

const TIERS = [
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
];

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
  await waitFor(() => expect(tierApi.updateTier).toHaveBeenCalledTimes(1));
  expect(tierApi.updateTier.mock.calls[0]?.[0]).toBe("tier-plus");
  expect(tierApi.updateTier.mock.calls[0]?.[1]).toMatchObject({
    is_active: false,
  });
}

beforeEach(() => {
  api.getMembershipStats.mockResolvedValue({
    totalActiveMembers: 0,
    newThisMonth: 0,
    churnRate: null,
    revenueMtd: null,
  });
  api.getMembershipTiers.mockResolvedValue(TIERS);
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
    tierApi.updateTier.mockRejectedValueOnce(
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
    // A refusal saved nothing: the tiers are not read again.
    expect(api.getMembershipTiers).toHaveBeenCalledTimes(1);
  });

  it("shows the server's words for any other refusal below 500", async () => {
    tierApi.updateTier.mockRejectedValueOnce(
      refusal(400, { message: "price must not be less than 0" }),
    );
    renderScreen();
    await turnTheTierOff();

    await waitFor(() =>
      expect(toasts.error).toHaveBeenCalledWith(
        "price must not be less than 0",
      ),
    );
  });

  // The API's filter answers an unexpected failure with this envelope
  // (sanitised-exception.filter.ts): it may have saved, so the page says so
  // and reads the tiers again (#5547, house rule 9).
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
  ])(
    "says %s may have saved, closes the pop-up and reads the tiers again (#5547)",
    async (_label, rejection) => {
      tierApi.updateTier.mockRejectedValueOnce(rejection);
      renderScreen();
      await turnTheTierOff();

      await waitFor(() =>
        expect(toasts.error).toHaveBeenCalledWith(UNCONFIRMED),
      );
      expect(toasts.error).toHaveBeenCalledTimes(1);
      expect(toasts.success).not.toHaveBeenCalled();
      expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
      await waitFor(() =>
        expect(api.getMembershipTiers).toHaveBeenCalledTimes(2),
      );
    },
  );

  it("keeps Add a tier off until the tiers read again after a save that may have landed (#5547)", async () => {
    renderScreen();
    const add = await screen.findByRole("button", { name: "+ Add tier" });
    await waitFor(() => expect(add).toBeEnabled());
    let land: (tiers: typeof TIERS) => void = () => {};
    api.getMembershipTiers.mockImplementationOnce(
      () =>
        new Promise<typeof TIERS>((resolve) => {
          land = resolve;
        }),
    );
    tierApi.updateTier.mockRejectedValueOnce(refusal(502, {}));
    await turnTheTierOff();

    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith(UNCONFIRMED));
    await waitFor(() => expect(add).toBeDisabled());
    land(TIERS);
    await waitFor(() => expect(add).toBeEnabled());
  });
});
