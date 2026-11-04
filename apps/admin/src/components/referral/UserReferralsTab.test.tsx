// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The Referrals tab on one member's own page.
 *
 * Same rows as the main Referrals table, minus the Inviter column — every row
 * here was invited by the member whose page this is, so repeating their name
 * down the screen would spend the widest column on the one fact that never
 * changes.
 *
 * The three figures above the table describe the WHOLE relationship, not the
 * page of it. That is asserted below because summing the page is the obvious
 * shortcut and it makes the headline move as an operator clicks through.
 */

const api = vi.hoisted(() => ({
  getUserReferralSummary: vi.fn(),
  getReferralReceipt: vi.fn(),
}));

vi.mock("@/lib/api/adminModulesApi", () => api);
// The inviter repair panel (#2608) has its own tests; here it only has to
// render without reaching a network.
vi.mock("@/lib/api/referralRepairApi", () => ({
  getAttributionRepairs: vi.fn().mockResolvedValue([]),
  previewAttributionRepair: vi.fn(),
  applyAttributionRepair: vi.fn(),
  undoAttributionRepair: vi.fn(),
}));
// The repair panel offers apply and undo by role (#2608 D17); this tab's tests
// sign in as a Super Admin so the panel renders as before.
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({ apiRole: "superadmin" }),
}));
vi.mock("react-hot-toast", () => ({
  default: { error: vi.fn(), success: vi.fn() },
}));
// #3482: https invite base so the classic tab shows the QR.
vi.mock("@/lib/appLinks", () => ({
  APP_BASE_URL: "https://app.gogocash.co",
  appLinks: {
    invite: (code: string) =>
      `https://app.gogocash.co/?ref=${encodeURIComponent(code)}`,
  },
}));
const inviteQr = vi.hoisted(() => ({
  downloadInviteQrPng: vi.fn().mockResolvedValue(true),
}));
vi.mock("@/lib/inviteQr", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/inviteQr")>();
  return {
    ...actual,
    downloadInviteQrPng: inviteQr.downloadInviteQrPng,
  };
});

import UserReferralsTab from "./UserReferralsTab";

function renderTab(userId = "u-1") {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <UserReferralsTab userId={userId} />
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

const NOK = {
  id: "u-2",
  inviterId: "u-1",
  inviterName: "Somchai",
  friendId: "u-2",
  friendName: "Nok",
  createdAt: "2026-07-01T00:00:00.000Z",
  conversions: 3,
  earned: 96,
  pending: 0,
};

function summary(over: Record<string, unknown> = {}) {
  return {
    user: { id: "u-1", username: "Somchai", referralCode: "K7M2QX" },
    invitedBy: { id: "u-9", username: "Dao" },
    totals: { friends: 4, conversions: 11, earned: 352, pending: 0 },
    data: [NOK],
    page: 1,
    totalPages: 1,
    total: 4,
    limit: 10,
    maxConversions: 10,
    ...over,
  };
}

beforeEach(() => {
  api.getUserReferralSummary.mockResolvedValue(summary());
});

afterEach(() => {
  setViewport(1280);
  cleanup();
});

describe("UserReferralsTab layout", () => {
  it("given a desktop width > then the five columns are shown in order", async () => {
    setViewport(1280);
    renderTab();
    await waitFor(() => {
      expect(screen.getAllByRole("columnheader")).toHaveLength(5);
    });
    expect(
      screen.getAllByRole("columnheader").map((th) => th.textContent),
    ).toEqual(["Friend", "Create Ac.", "Conversions", "Earn", "Actions"]);
  });

  /*
   * Every row on this page was invited by the member whose page it is. An
   * Inviter column would print their name once per row and take the width from
   * the friend, which is the column an operator is actually reading.
   */
  it("given this is one member page > then there is no Inviter column", async () => {
    setViewport(1280);
    renderTab();
    await screen.findByText("Nok");
    expect(
      screen.queryByRole("columnheader", { name: "Inviter" }),
    ).not.toBeInTheDocument();
  });

  it("given a phone width > then each friend is a card, not a table row", async () => {
    setViewport(800);
    renderTab();
    expect(await screen.findByRole("article")).toBeInTheDocument();
    expect(screen.queryByRole("columnheader")).not.toBeInTheDocument();
  });

  it("given a row > then the friend shows a user ID with a copy button", async () => {
    setViewport(1280);
    renderTab();
    expect(await screen.findByText("Nok")).toBeInTheDocument();
    expect(screen.getByText("ID: u-2")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /copy friend user id/i }),
    ).toBeInTheDocument();
  });
});

describe("UserReferralsTab totals", () => {
  /*
   * Four friends but one row on this page: the tiles must read 4. A tile summed
   * from the page would drop to 1 here, and change again on the next page.
   */
  it("given more friends than fit one page > then the tiles count them all", async () => {
    setViewport(1280);
    renderTab();
    const friends = await screen.findByRole("group", { name: /friends/i });
    expect(within(friends).getByText("4")).toBeInTheDocument();
  });

  /*
   * #3484 S2b: the bonuses still waiting for the partner are said beside the
   * earned figure, so the total is never read as the whole of what is owed.
   */
  it("given a bonus still waiting for the partner > then the earned tile says how much is pending beside it", async () => {
    setViewport(1280);
    api.getUserReferralSummary.mockResolvedValue(
      summary({
        totals: { friends: 4, conversions: 11, earned: 352, pending: 64 },
      }),
    );
    renderTab();
    const earned = await screen.findByRole("group", { name: /earned/i });
    expect(within(earned).getByText("THB · 64 pending")).toBeInTheDocument();
  });

  it("given a row waiting for the partner > then its Earn says how much is pending beside it", async () => {
    setViewport(1280);
    api.getUserReferralSummary.mockResolvedValue(
      summary({ data: [{ ...NOK, earned: 96, pending: 25.5 }] }),
    );
    renderTab();
    const row = await screen.findByRole("row", { name: /Nok/ });
    expect(within(row).getByText("THB · 25.5 pending")).toBeInTheDocument();
  });

  it("given money earned > then the earned tile shows the amount in THB", async () => {
    setViewport(1280);
    renderTab();
    const earned = await screen.findByRole("group", { name: /earned/i });
    expect(within(earned).getByText("352")).toBeInTheDocument();
    expect(within(earned).getByText("THB")).toBeInTheDocument();
  });

  /*
   * All three tiles carry a line under the figure, so the row reads as one
   * object: two with it and one without left a ragged gap where the third
   * should be. Wording is the owner's, 2026-09-13.
   */
  it("given the three tiles > then each says what its figure counts", async () => {
    setViewport(1280);
    renderTab();
    const friends = await screen.findByRole("group", { name: /friends/i });
    expect(within(friends).getByText("user(s)")).toBeInTheDocument();
    const conversions = await screen.findByRole("group", {
      name: /conversions/i,
    });
    expect(within(conversions).getByText("earning")).toBeInTheDocument();
    const earned = await screen.findByRole("group", { name: /earned/i });
    expect(within(earned).getByText("THB")).toBeInTheDocument();
  });

  it("given conversions across friends > then the conversions tile totals them", async () => {
    setViewport(1280);
    renderTab();
    const conversions = await screen.findByRole("group", {
      name: /conversions/i,
    });
    expect(within(conversions).getByText("11")).toBeInTheDocument();
  });
});

describe("UserReferralsTab header", () => {
  it("given the member was invited by someone > then it says who", async () => {
    renderTab();
    expect(await screen.findByText(/invited by/i)).toBeInTheDocument();
    expect(screen.getByText("Dao")).toBeInTheDocument();
  });

  /*
   * "Joined on their own" rather than a blank: an empty line beside a populated
   * one reads as a screen that failed to load, not as a fact about the member.
   */
  it("given nobody invited the member > then it says they joined on their own", async () => {
    api.getUserReferralSummary.mockResolvedValue(summary({ invitedBy: null }));
    renderTab();
    expect(await screen.findByText(/joined on their own/i)).toBeInTheDocument();
  });

  it("given the member has a referral code > then their invite link can be copied", async () => {
    renderTab();
    expect(
      await screen.findByRole("button", { name: /copy invite link/i }),
    ).toBeInTheDocument();
    expect(screen.getAllByText(/K7M2QX/).length).toBeGreaterThan(0);
  });

  it("given a referral code > then the code row, QR, and download show (#3482)", async () => {
    const { encodeInviteQr } = await import("@/lib/inviteQr");
    const inviteUrl = "https://app.gogocash.co/?ref=K7M2QX";
    expect((await encodeInviteQr(inviteUrl))?.text).toBe(inviteUrl);

    renderTab();
    expect(
      await screen.findByRole("button", { name: /copy invite code/i }),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("img", { name: "Invite link QR code" }),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /download qr/i }));
    expect(inviteQr.downloadInviteQrPng).toHaveBeenCalledWith(
      inviteUrl,
      "K7M2QX",
    );
  });

  /*
   * Codes are handed out lazily, so a member can genuinely have none yet. An
   * invite link built around an empty code would be a live URL that silently
   * credits nobody.
   */
  it("given no referral code yet > then no invite link is offered", async () => {
    api.getUserReferralSummary.mockResolvedValue(
      summary({ user: { id: "u-1", username: "Somchai", referralCode: "" } }),
    );
    renderTab();
    await screen.findByText("Nok");
    expect(
      screen.queryByRole("button", { name: /copy invite link/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /copy invite code/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("img", { name: "Invite link QR code" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /download qr/i }),
    ).not.toBeInTheDocument();
  });
});

describe("UserReferralsTab receipt", () => {
  it("given View on a friend > then that friend's conversions open", async () => {
    api.getReferralReceipt.mockResolvedValue({
      inviter: { id: "u-1", name: "Somchai" },
      friend: { id: "u-2", name: "Nok", createdAt: NOK.createdAt },
      maxConversions: 10,
      lines: [
        {
          conversion_id: "4419023",
          paid_at: "2026-09-09T00:00:00.000Z",
          friend_received: 214,
          percent: 15,
          bonus: 32,
        },
      ],
      totals: { conversions: 1, friendReceived: 214, earned: 32 },
    });
    setViewport(1280);
    renderTab();
    await userEvent.click(
      await screen.findByRole("button", { name: /actions/i }),
    );
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "View" }),
    );

    await waitFor(() => {
      expect(api.getReferralReceipt).toHaveBeenCalledWith("u-2");
    });
    expect(await screen.findByText("4419023")).toBeInTheDocument();
  });
});

describe("UserReferralsTab empty", () => {
  /*
   * An empty table with five headers over nothing reads as a loading failure.
   * A member who has invited nobody is the ordinary case, and should say so.
   */
  it("given the member has invited nobody > then it says so instead of an empty table", async () => {
    api.getUserReferralSummary.mockResolvedValue(
      summary({
        data: [],
        total: 0,
        totals: { friends: 0, conversions: 0, earned: 0 },
      }),
    );
    setViewport(1280);
    renderTab();
    expect(
      await screen.findByText(/has not invited anyone yet/i),
    ).toBeInTheDocument();
    expect(screen.queryByRole("columnheader")).not.toBeInTheDocument();
  });
});
