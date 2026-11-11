// @vitest-environment happy-dom
/**
 * #4367: the classic Membership page says why the server refused a tier
 * delete, in the server's own words: the members refusal, and OD1's refusal
 * for the tier RevenueCat maps. Before, every refusal was the same generic
 * "please try again" toast.
 * #5547:
 * - a refusal with no words offers no retry (house rule 11);
 * - a delete is said only after the tiers are read again, and focus then moves to the tiers heading, as the card it was on is gone (house rules 2 and 8);
 * - a delete with no clear answer may have removed the tier: the page says so, reads the tiers again and moves focus to the heading (house rule 9);
 * - every tier write stays off while a delete runs, its re-read included (house rule 3).
 * Runs on the app's own query client, with only the retry delay zeroed.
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
  usePermissions: () => ({ apiRole: "superadmin", canMutateThbList: true }),
}));
vi.mock("react-hot-toast", () => ({ default: toasts }));

import MembershipManagement from "./MembershipManagement";
import { makeQueryClient } from "@/lib/query/queryClient";

const GENERIC =
  "Couldn't remove the membership tier. Please try again, or contact an administrator if it continues.";
const REFUSED =
  "Not removed: the server refused it without saying why. Ask an administrator.";
const UNCONFIRMED =
  "We could not confirm the delete, so the tier may have been removed. The list is read again: check it before you delete the tier again.";

/** A promise the test settles by hand. */
function pending<T>() {
  let settle: {
    resolve: (value: T) => void;
    reject: (error: unknown) => void;
  } = { resolve: () => {}, reject: () => {} };
  const promise = new Promise<T>((resolve, reject) => {
    settle = { resolve, reject };
  });
  return { promise, ...settle };
}

function tierHeading(): HTMLElement {
  return screen.getByRole("heading", { name: "Membership tiers" });
}

/** Add, Edit and Delete are all off (aria-disabled), or all on. */
function expectWrites(off: boolean) {
  for (const name of ["+ Add tier", "Edit", "Delete"]) {
    const button = screen.getByRole("button", { name });
    if (off) expect(button, name).toHaveAttribute("aria-disabled", "true");
    else expect(button, name).not.toHaveAttribute("aria-disabled");
  }
}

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
  // A browser focuses the button it clicks (#5547, house rule 8).
  remove.focus();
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
  // (sanitised-exception.filter.ts). A 5xx, an edge page or no answer may
  // have removed the tier (#5547, house rule 9).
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
    ["an edge page's 502", refusal(502, "<html>Bad gateway</html>")],
    ["a 500 with no words", refusal(500, {})],
    [
      "a network failure",
      new Error(
        "Couldn't reach the server. Check your connection and try again.",
      ),
    ],
  ])(
    "says %s may have removed the tier, reads the tiers again, and moves focus to the tiers heading (#5547)",
    async (_label, rejection) => {
      api.deleteMembershipTier.mockRejectedValueOnce(rejection);
      renderScreen();
      await deleteTheTier();

      await waitFor(() =>
        expect(toasts.error).toHaveBeenCalledWith(UNCONFIRMED),
      );
      expect(toasts.error).toHaveBeenCalledTimes(1);
      expect(toasts.success).not.toHaveBeenCalled();
      await waitFor(() =>
        expect(api.getMembershipTiers).toHaveBeenCalledTimes(2),
      );
      await waitFor(() => expect(document.activeElement).toBe(tierHeading()));
    },
  );

  it("after a delete's 502, keeps Add, Edit and Delete off until the held read lands, and ignores a press (#5547)", async () => {
    api.deleteMembershipTier.mockRejectedValueOnce(refusal(502, {}));
    renderScreen();
    await screen.findByRole("button", { name: "Delete" });
    const reread = pending<unknown[]>();
    api.getMembershipTiers.mockImplementationOnce(() => reread.promise);
    await deleteTheTier();

    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith(UNCONFIRMED));
    await waitFor(() =>
      expect(api.getMembershipTiers).toHaveBeenCalledTimes(2),
    );
    await waitFor(() => expectWrites(true));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("button", { name: "+ Add tier" }));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(api.deleteMembershipTier).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();

    // The read lands without the tier: it was removed after all.
    await act(async () => {
      reread.resolve([]);
    });
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Delete" })).toBeNull(),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "+ Add tier" }),
      ).not.toHaveAttribute("aria-disabled"),
    );
    expect(document.activeElement).toBe(tierHeading());
  });

  // House rule 3 (#5547): the delete holds the one write lock while its
  // request runs, so nothing is added, edited or deleted twice meanwhile.
  it("keeps Add, Edit and Delete off while a delete runs, and a second press sends nothing (#5547)", async () => {
    const answer = pending<unknown>();
    api.deleteMembershipTier.mockImplementationOnce(() => answer.promise);
    renderScreen();
    await deleteTheTier();

    await waitFor(() => expectWrites(true));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("button", { name: "+ Add tier" }));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(api.deleteMembershipTier).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();

    // Refused, so the tier stays, and writes come back once it settles.
    await act(async () => {
      answer.reject(
        refusal(409, { message: adminV2MembershipTierInUseMessage(3) }),
      );
    });
    await waitFor(() => expectWrites(false));
    expect(api.getMembershipTiers).toHaveBeenCalledTimes(1);
  });

  // House rule 8 (#5547): an answer that comes after the admin moved on
  // leaves focus where the admin put it.
  it.each([
    ["a 502", false, UNCONFIRMED],
    ["a success", true, "Tier removed"],
  ])(
    "keeps focus in the members search when a slow delete answers with %s (#5547)",
    async (_label, landed, words) => {
      const answer = pending<unknown>();
      api.deleteMembershipTier.mockImplementationOnce(() => answer.promise);
      renderScreen();
      await deleteTheTier();
      // The admin moves on and types in the members search meanwhile.
      const search = screen.getByPlaceholderText("Search name or email…");
      search.focus();
      fireEvent.change(search, { target: { value: "som" } });

      await act(async () => {
        if (landed) answer.resolve({ deleted: true });
        else answer.reject(refusal(502, {}));
      });
      const said = landed ? toasts.success : toasts.error;
      await waitFor(() => expect(said).toHaveBeenCalledWith(words));
      await waitFor(() => expectWrites(false));
      await act(async () => {});
      expect(document.activeElement).toBe(search);
    },
  );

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
