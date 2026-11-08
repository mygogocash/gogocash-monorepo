// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { ADMIN_V2_OUT_OF_SCOPE_MESSAGE } from "@gogocash/contracts";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { formatDateTimeParts } from "../format";

import MemberReferralsPage from "./MemberReferralsPage";
import { memberLinks } from "./memberLinks";

import { GENERIC_ERROR_MESSAGE } from "@/lib/getApiErrorMessage";
import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import {
  PHONE_WIDTH,
  stubViewportWidth,
} from "@/redesign/testing/narrowViewport";
import { stackedCard } from "@/redesign/testing/stackedCards";
import type { ReferralReceipt } from "@/types/adminModules";

const h = vi.hoisted(() => ({
  getUserReferralSummary: vi.fn(),
  getReferralReceipt: vi.fn(),
  getAttributionRepairs: vi.fn(),
  previewAttributionRepair: vi.fn(),
  applyAttributionRepair: vi.fn(),
  undoAttributionRepair: vi.fn(),
  apiRole: "superadmin" as string | undefined,
}));

vi.mock("@/lib/api/adminModulesApi", () => ({
  getUserReferralSummary: h.getUserReferralSummary,
  getReferralReceipt: h.getReferralReceipt,
}));
vi.mock("@/lib/api/referralRepairApi", () => ({
  getAttributionRepairs: h.getAttributionRepairs,
  previewAttributionRepair: h.previewAttributionRepair,
  applyAttributionRepair: h.applyAttributionRepair,
  undoAttributionRepair: h.undoAttributionRepair,
}));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({ apiRole: h.apiRole }),
}));
// #3482: https invite base so the QR and download appear in these tests.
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

const SUMMARY = {
  user: { id: "u1", username: "somchai.p", referralCode: "K7M2QX" },
  invitedBy: null,
  totals: { friends: 3, conversions: 5, earned: 120 },
  data: [
    {
      id: "670a8b13c2d94e5f6a7b8c90",
      inviterId: "u1",
      inviterName: "somchai.p",
      friendId: "670a8b13c2d94e5f6a7b8c90",
      friendName: "Nicha Wongsa",
      createdAt: "2026-09-12T03:00:00.000Z",
      conversions: 2,
      earned: 40,
    },
  ],
  page: 1,
  limit: 5,
  total: 1,
  totalPages: 1,
  maxConversions: 5,
};

beforeEach(() => {
  h.apiRole = "superadmin";
  h.getUserReferralSummary.mockResolvedValue(SUMMARY);
  h.getReferralReceipt.mockReturnValue(new Promise(() => {}));
  h.getAttributionRepairs.mockResolvedValue([
    {
      id: "r1",
      seq: 1,
      action: "set",
      friend_id: "u1",
      from_inviter: null,
      to_inviter: "66e9a0b1c2d3e4f5a6b7c8d9",
      actor_label: "nok.s",
      reason: "Ticket 4410 · wrong code given by support",
      occurred_at: "2026-09-20T09:40:00.000Z",
      reverts: null,
      hash_ok: true,
      undone: true,
    },
  ]);
  h.previewAttributionRepair.mockResolvedValue({
    friend: { id: "u1", username: "somchai.p" },
    current_inviter: null,
    proposed_inviter: {
      id: "66e9a0b1c2d3e4f5a6b7c8d9",
      username: "Mali Thongdee",
    },
    credited: { count: 0, total: 0 },
    allowed: true,
    blocked: null,
    effects: {
      pays_now: 0,
      future_paying_conversions: 5,
      summary: ["Nothing is paid now."],
    },
  });
  h.applyAttributionRepair.mockResolvedValue({ status: "applied" });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

/**
 * The page, and with `topBar` the frame's search box beside it, which sits
 * outside the page as the top bar does (Cmd/Ctrl+K moves focus to it).
 */
function renderPage({ topBar = false }: { topBar?: boolean } = {}) {
  return render(
    <QueryClientProvider client={makeTestQueryClient()}>
      {topBar ? <input type="search" aria-label="Search the admin" /> : null}
      <MemberReferralsPage
        userId="u1"
        heading="Somchai Jaidee"
        chip={{ initials: "SJ", text: "Somchai Jaidee · somchai.p" }}
        links={memberLinks("u1", null, true)}
      />
    </QueryClientProvider>,
  );
}

describe("MemberReferralsPage as board 8A draws it (owner, 25 Oct 2026)", () => {
  it("invite > the code, the inviter, and the three figures", async () => {
    renderPage();
    expect(
      screen.getByRole("heading", { level: 1, name: "Referrals" }),
    ).toBeTruthy();
    expect(await screen.findByText("K7M2QX")).toBeTruthy();
    expect(screen.getByText("Nobody · joined on their own")).toBeTruthy();
    expect(screen.getByText("120.00 THB")).toBeTruthy();
    expect(screen.getByText("3 friends")).toBeTruthy();
  });

  it("invite > below 768px each card row's tool column is 44px, the copy button's phone size, so it stays inside its card (#5789 review r1, L1)", async () => {
    renderPage();
    expect(await screen.findByText("K7M2QX")).toBeTruthy();
    for (const name of ["Copy invite link", "Copy invite code"]) {
      const row = screen.getByRole("button", { name })
        .parentElement as HTMLElement;
      expect(row.className.split(/\s+/)).toEqual(
        expect.arrayContaining([
          "grid-cols-[120px_minmax(0,1fr)_28px]",
          "max-md:grid-cols-[120px_minmax(0,1fr)_44px]",
        ]),
      );
    }
    // The QR row's download sits in the same column and is lifted the same.
    expect(
      (
        await screen.findByRole("button", { name: "Download QR code" })
      ).className.split(/\s+/),
    ).toEqual(
      expect.arrayContaining(["h-7", "max-md:min-h-11", "max-md:min-w-11"]),
    );
  });

  it("invite > QR of the Copy link, download names the PNG (#3482)", async () => {
    const { encodeInviteQr, inviteQrEncodedText } =
      await import("@/lib/inviteQr");
    const inviteUrl = "https://app.gogocash.co/?ref=K7M2QX";
    expect(inviteQrEncodedText(inviteUrl)).toBe(inviteUrl);
    const matrix = await encodeInviteQr(inviteUrl);
    expect(matrix?.text).toBe(inviteUrl);

    renderPage();
    expect(
      await screen.findByRole("img", { name: "Invite link QR code" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Download QR code" }));
    expect(inviteQr.downloadInviteQrPng).toHaveBeenCalledWith(
      inviteUrl,
      "K7M2QX",
    );
  });

  it("invite > no code means no QR and no download (#3482)", async () => {
    h.getUserReferralSummary.mockResolvedValue({
      ...SUMMARY,
      user: { ...SUMMARY.user, referralCode: "" },
    });
    renderPage();
    expect(
      await screen.findByText("Nobody · joined on their own"),
    ).toBeTruthy();
    expect(
      screen.queryByRole("img", { name: "Invite link QR code" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Download QR code" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Copy invite code" }),
    ).toBeNull();
  });

  it("pending > money waiting for the partner shows beside Earned and on the friend's row (#3484, #4356)", async () => {
    h.getUserReferralSummary.mockResolvedValue({
      ...SUMMARY,
      totals: { ...SUMMARY.totals, pending: 30 },
      data: [{ ...SUMMARY.data[0], pending: 12.5 }],
    });
    renderPage();
    expect(await screen.findByText("30.00 THB pending")).toBeTruthy();
    expect(screen.getByText("THB · 12.50 pending")).toBeTruthy();
  });

  it("pending > nothing waiting, no pending words", async () => {
    renderPage();
    expect(await screen.findByText("120.00 THB")).toBeTruthy();
    expect(screen.queryByText(/THB · .+ pending$/)).toBeNull();
    expect(screen.queryByText(/ THB pending$/)).toBeNull();
  });

  it("friends > the table, View opens the receipt, search asks the server", async () => {
    renderPage();
    const table = await screen.findByRole("table", { name: "Invited friends" });
    expect(within(table).getByText("Nicha Wongsa")).toBeTruthy();
    expect(within(table).getByText("of 5")).toBeTruthy();
    fireEvent.click(within(table).getByRole("button", { name: "View" }));
    expect(h.getReferralReceipt).toHaveBeenCalledWith(
      "670a8b13c2d94e5f6a7b8c90",
    );
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "nicha" },
    });
    await waitFor(() =>
      expect(h.getUserReferralSummary).toHaveBeenLastCalledWith("u1", {
        page: 1,
        limit: 25,
        search: "nicha",
      }),
    );
  });

  it("friends > a friend is the username over the ID; with none, the ID alone with Copy user ID, never a dash (D3)", async () => {
    const BARE = "670a8b13c2d94e5f6a7b8c91";
    h.getUserReferralSummary.mockResolvedValue({
      ...SUMMARY,
      data: [
        SUMMARY.data[0],
        { ...SUMMARY.data[0], id: BARE, friendId: BARE, friendName: "  " },
      ],
      total: 2,
    });
    renderPage();
    const table = await screen.findByRole("table", { name: "Invited friends" });
    const [named, bare] = within(table)
      .getAllByRole("row")
      .slice(1)
      .map((row) => within(row).getAllByRole("cell")[0]!);
    expect(within(named!).getByText("Nicha Wongsa")).toBeTruthy();
    expect(
      within(named!).getByRole("button", {
        name: "Copy user ID of Nicha Wongsa",
      }),
    ).toBeTruthy();
    expect(bare!.textContent).toBe(BARE);
    expect(
      within(bare!).getByRole("button", { name: "Copy user ID" }),
    ).toBeTruthy();
  });

  it("friends > Conversions asks the server for that band (#4067)", async () => {
    renderPage();
    await screen.findByRole("table", { name: "Invited friends" });
    const filters = screen.getByRole("search", {
      name: "Search invited friends",
    });
    const select = within(filters).getByLabelText(
      "Conversions",
    ) as HTMLSelectElement;
    expect(select.disabled).toBe(false);
    fireEvent.change(select, { target: { value: "Reached the limit" } });
    await waitFor(() =>
      expect(h.getUserReferralSummary).toHaveBeenLastCalledWith("u1", {
        page: 1,
        limit: 25,
        conversions: "at_limit",
      }),
    );
  });

  it("friends > Joined asks for friends from that Bangkok day (#4067)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // 12:00 on 27/10/2026 in Bangkok.
    vi.setSystemTime(new Date("2026-10-27T05:00:00.000Z"));
    try {
      renderPage();
      await screen.findByRole("table", { name: "Invited friends" });
      const filters = screen.getByRole("search", {
        name: "Search invited friends",
      });
      fireEvent.change(within(filters).getByLabelText("Joined"), {
        target: { value: "Last 30 days" },
      });
      await waitFor(() =>
        expect(h.getUserReferralSummary).toHaveBeenLastCalledWith("u1", {
          page: 1,
          limit: 25,
          joined_from: "2026-09-28",
        }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("friends > a filter with no match says so, not that nobody was invited (#4067)", async () => {
    h.getUserReferralSummary.mockImplementation(
      async (_id: string, params?: { conversions?: string }) =>
        params?.conversions ? { ...SUMMARY, data: [], total: 0 } : SUMMARY,
    );
    renderPage();
    await screen.findByRole("table", { name: "Invited friends" });
    const filters = screen.getByRole("search", {
      name: "Search invited friends",
    });
    fireEvent.change(within(filters).getByLabelText("Conversions"), {
      target: { value: "No conversions" },
    });
    expect(
      await screen.findByText("No friends match the search or filters."),
    ).toBeTruthy();
    expect(
      screen.queryByText("This member has not invited anyone yet."),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Clear filters" })).toBeTruthy();
  });

  // One filter at a time: each one makes the list filtered, so the words say
  // so and Clear filters is offered (#5812 review r2, M1).
  it.each([
    ["Joined", "Joined", "Last 30 days"],
    ["the search", null, "nobody"],
  ] as const)(
    "friends > only %s with no match says so, and offers Clear filters",
    async (_label, label, value) => {
      h.getUserReferralSummary.mockImplementation(
        async (
          _id: string,
          params?: { search?: string; joined_from?: string },
        ) =>
          params?.search || params?.joined_from
            ? { ...SUMMARY, data: [], total: 0 }
            : SUMMARY,
      );
      renderPage();
      await screen.findByRole("table", { name: "Invited friends" });
      const filters = screen.getByRole("search", {
        name: "Search invited friends",
      });
      fireEvent.change(
        label
          ? within(filters).getByLabelText(label)
          : within(filters).getByRole("searchbox"),
        { target: { value } },
      );
      expect(
        await screen.findByText("No friends match the search or filters."),
      ).toBeTruthy();
      expect(
        screen.queryByText("This member has not invited anyone yet."),
      ).toBeNull();
      expect(
        screen.getByRole("button", { name: "Clear filters" }),
      ).toBeTruthy();
    },
  );

  it("friends > Clear filters puts the search, Conversions and Joined back, and no read after it carries a filter (#5812 review M3)", async () => {
    h.getUserReferralSummary.mockImplementation(
      async (
        _id: string,
        params?: {
          search?: string;
          conversions?: string;
          joined_from?: string;
        },
      ) =>
        params?.search || params?.conversions || params?.joined_from
          ? { ...SUMMARY, data: [], total: 0 }
          : SUMMARY,
    );
    renderPage();
    await screen.findByRole("table", { name: "Invited friends" });
    const unfiltered = h.getUserReferralSummary.mock.calls.at(-1);
    const filters = screen.getByRole("search", {
      name: "Search invited friends",
    });
    const search = within(filters).getByRole("searchbox");
    fireEvent.change(within(filters).getByLabelText("Conversions"), {
      target: { value: "No conversions" },
    });
    fireEvent.change(within(filters).getByLabelText("Joined"), {
      target: { value: "Last 30 days" },
    });
    fireEvent.change(search, { target: { value: "nobody" } });
    await waitFor(() =>
      expect(h.getUserReferralSummary).toHaveBeenLastCalledWith(
        "u1",
        expect.objectContaining({
          search: "nobody",
          conversions: "none",
        }),
      ),
    );
    const clear = await screen.findByRole("button", { name: "Clear filters" });
    const readsBefore = h.getUserReferralSummary.mock.calls.length;
    clear.focus();
    fireEvent.click(clear);
    expect(search).toHaveValue("");
    expect(within(filters).getByLabelText("Conversions")).toHaveValue("");
    expect(within(filters).getByLabelText("Joined")).toHaveValue("");
    const table = await screen.findByRole("table", { name: "Invited friends" });
    expect(within(table).getByText("Nicha Wongsa")).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 400));
    for (const call of h.getUserReferralSummary.mock.calls.slice(readsBefore)) {
      expect(call).toEqual(unfiltered);
    }
    expect(unfiltered).toEqual(["u1", { page: 1, limit: 25 }]);
    expect(document.activeElement).not.toBe(document.body);
  });

  it("friends > Next and Show move focus to the Invited friends heading while the next read swaps the table, never the page body (#5812 review r2, L2)", async () => {
    h.getUserReferralSummary.mockResolvedValue({ ...SUMMARY, total: 80 });
    renderPage();
    await screen.findByRole("table", { name: "Invited friends" });
    const heading = screen.getByRole("heading", { name: "Invited friends" });
    const pager = () =>
      screen.getByRole("navigation", { name: "Invited friends pages" });
    const next = within(pager()).getByRole("button", { name: "Next" });
    next.focus();
    fireEvent.click(next);
    await waitFor(() =>
      expect(h.getUserReferralSummary).toHaveBeenLastCalledWith("u1", {
        page: 2,
        limit: 25,
      }),
    );
    expect(document.activeElement).toBe(heading);
    await screen.findByRole("table", { name: "Invited friends" });
    const show = within(pager()).getByLabelText("Show");
    show.focus();
    fireEvent.change(show, { target: { value: "50" } });
    await waitFor(() =>
      expect(h.getUserReferralSummary).toHaveBeenLastCalledWith("u1", {
        page: 1,
        limit: 50,
      }),
    );
    expect(document.activeElement).toBe(heading);
  });

  it("repair > preview first, then a reason, then Apply", async () => {
    renderPage();
    const apply = screen.getByRole("button", { name: "Apply repair" });
    expect((apply as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Inviter ID or code"), {
      target: { value: "M8XK2P" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    expect(
      await screen.findByText("Mali Thongdee · 66e9a0b1c2d3e4f5a6b7c8d9"),
    ).toBeTruthy();
    expect(h.previewAttributionRepair).toHaveBeenCalledWith("u1", "M8XK2P");
    expect((apply as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Reason (required)"), {
      target: { value: "Ticket 4821 · member showed the invite" },
    });
    expect((apply as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(apply);
    await waitFor(() =>
      expect(h.applyAttributionRepair).toHaveBeenCalledWith("u1", {
        inviter: "M8XK2P",
        reason: "Ticket 4821 · member showed the invite",
      }),
    );
  });

  it("repair history > each repair with its status", async () => {
    renderPage();
    const table = await screen.findByRole("table", { name: "Repair history" });
    expect(within(table).getByText("Undone")).toBeTruthy();
    expect(screen.getByText("1 repair")).toBeTruthy();
    // Already undone: nothing left to take back.
    expect(within(table).queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("repair history > names the inviter, as board 8A draws it (#4067)", async () => {
    h.getAttributionRepairs.mockResolvedValue([
      {
        id: "r1",
        seq: 1,
        action: "set",
        friend_id: "u1",
        from_inviter: null,
        to_inviter: "66e9a0b1c2d3e4f5a6b7c8d9",
        to_inviter_name: "Suda Rattana",
        actor_label: "nok.s",
        reason: "Ticket 4410 · wrong code given by support",
        occurred_at: "2026-09-20T09:40:00.000Z",
        reverts: null,
        hash_ok: true,
        undone: true,
      },
    ]);
    renderPage();
    const table = await screen.findByRole("table", { name: "Repair history" });
    expect(within(table).getByText("Nobody → Suda Rattana")).toBeTruthy();
  });

  it("repair history > Undo a repair in place, with a reason", async () => {
    h.getAttributionRepairs.mockResolvedValue([
      {
        id: "r1",
        seq: 1,
        action: "set",
        friend_id: "u1",
        from_inviter: null,
        to_inviter: "66e9a0b1c2d3e4f5a6b7c8d9",
        actor_label: "nok.s",
        reason: "Ticket 4410 · wrong code given by support",
        occurred_at: "2026-09-20T09:40:00.000Z",
        reverts: null,
        hash_ok: true,
        undone: false,
      },
    ]);
    h.undoAttributionRepair.mockResolvedValue({ status: "undone" });
    renderPage();
    const table = await screen.findByRole("table", { name: "Repair history" });
    fireEvent.click(within(table).getByRole("button", { name: "Undo" }));
    const confirm = screen.getByRole("button", { name: "Undo repair" });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Undo reason (required)"), {
      target: { value: "Code belonged to another member" },
    });
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(h.undoAttributionRepair).toHaveBeenCalledWith(
        "r1",
        "Code belonged to another member",
      ),
    );
  });

  // 31 RED: main renders Apply for every role
  it("repair > an Admin can preview but is not offered Apply, and is told who can (#2608 D17)", async () => {
    h.apiRole = "admin";
    renderPage();
    expect(screen.queryByRole("button", { name: "Apply repair" })).toBeNull();
    expect(screen.queryByLabelText("Reason (required)")).toBeNull();
    expect(
      screen.getByText("Only a Super Admin can apply or undo a repair."),
    ).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Inviter ID or code"), {
      target: { value: "M8XK2P" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    expect(
      await screen.findByText("Mali Thongdee · 66e9a0b1c2d3e4f5a6b7c8d9"),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Apply repair" })).toBeNull();
    expect(h.applyAttributionRepair).not.toHaveBeenCalled();
  });

  // 32 RED: main shows Undo
  it("repair history > an Admin sees a repair in place but no Undo (#2608 D17)", async () => {
    h.apiRole = "admin";
    h.getAttributionRepairs.mockResolvedValue([
      {
        id: "r1",
        seq: 1,
        action: "set",
        friend_id: "u1",
        from_inviter: null,
        to_inviter: "66e9a0b1c2d3e4f5a6b7c8d9",
        actor_label: "nok.s",
        reason: "Ticket 4410 · wrong code given by support",
        occurred_at: "2026-09-20T09:40:00.000Z",
        reverts: null,
        hash_ok: true,
        undone: false,
      },
    ]);
    renderPage();
    const table = await screen.findByRole("table", { name: "Repair history" });
    expect(within(table).getByText("In place")).toBeTruthy();
    expect(within(table).queryByRole("button", { name: "Undo" })).toBeNull();
  });
});

/** The receipt behind Nicha Wongsa's row: two paid bonuses, newest first. */
const RECEIPT: ReferralReceipt = {
  inviter: { id: "u1", name: "somchai.p" },
  friend: {
    id: "670a8b13c2d94e5f6a7b8c90",
    name: "Nicha Wongsa",
    createdAt: "2026-09-12T03:00:00.000Z",
  },
  maxConversions: 5,
  lines: [
    {
      conversion_id: "4419023",
      state: "paid",
      paid_at: "2026-10-08T02:00:00.000Z",
      friend_received: 160,
      percent: 15,
      bonus: 24,
    },
    {
      conversion_id: "4417292",
      state: "paid",
      paid_at: "2026-09-27T02:00:00.000Z",
      friend_received: 107,
      percent: 15,
      bonus: 16,
    },
  ],
  totals: { slots: 2, conversions: 2, friendReceived: 267, earned: 40 },
};

/**
 * Presses View on the friend's row and returns the pop-up it opens, found by
 * its role alone, so a missing name fails only the test that asks for it.
 */
async function openReceipt(user: ReturnType<typeof userEvent.setup>) {
  const table = await screen.findByRole("table", { name: "Invited friends" });
  const view = within(table).getByRole("button", { name: "View" });
  await user.click(view);
  const dialog = await screen.findByRole("dialog");
  return { view, dialog };
}

/** The receipt has drawn its lines, not "Loading…". */
async function receiptShown(dialog: HTMLElement) {
  expect(await within(dialog).findByText("Inviter earned")).toBeTruthy();
}

describe("MemberReferralsPage: the referral receipt is drawn in the kit Dialog (#5457)", () => {
  it("View opens a modal named Referral receipt, in the kit's shell over a dimmed page, not a native dialog", async () => {
    const user = userEvent.setup();
    renderPage();
    const { dialog } = await openReceipt(user);
    expect(screen.getByRole("dialog", { name: "Referral receipt" })).toBe(
      dialog,
    );
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(document.querySelector("dialog")).toBeNull();
    // The kit's scrim dims the whole window, drawn at the body, in the scrim
    // token that stays dark in dark mode (#5705).
    const scrim = dialog.parentElement as HTMLElement;
    expect(scrim.parentElement).toBe(document.body);
    expect(scrim.classList.contains("bg-ggc-scrim/55")).toBe(true);
  });

  it("the receipt's table drops the window-height scroll bound inside the pop-up, so the pop-up's own scroll is the only one (#5707 review round 2, L1)", async () => {
    h.getReferralReceipt.mockResolvedValue(RECEIPT);
    const user = userEvent.setup();
    renderPage();
    const { dialog } = await openReceipt(user);
    await receiptShown(dialog);
    const table = within(dialog).getByRole("table", {
      name: "Conversions behind this referral",
    });
    const region = table.parentElement as HTMLElement;
    expect(region.closest("[data-scroll-host]")).toBe(dialog);
    expect(region.className.split(/\s+/)).toContain(
      "[[data-scroll-host]_&]:max-h-none",
    );
  });

  it("each state of the receipt is drawn inside the pop-up: Loading…, the lines, and a friend with no paying purchase yet", async () => {
    const user = userEvent.setup();
    renderPage();
    const { dialog } = await openReceipt(user);
    expect(within(dialog).getByText("Loading…")).toBeTruthy();
    cleanup();

    h.getReferralReceipt.mockResolvedValue(RECEIPT);
    renderPage();
    const loaded = await openReceipt(user);
    await receiptShown(loaded.dialog);
    expect(within(loaded.dialog).getByText("Nicha Wongsa")).toBeTruthy();
    expect(
      within(loaded.dialog).getAllByRole("button", {
        name: "Copy conversion ID",
      }),
    ).toHaveLength(2);
    cleanup();

    h.getReferralReceipt.mockResolvedValue({
      ...RECEIPT,
      lines: [],
      totals: { slots: 0, conversions: 0, friendReceived: 0, earned: 0 },
    });
    renderPage();
    const empty = await openReceipt(user);
    expect(
      await within(empty.dialog).findByText(
        "This friend has not made a purchase that paid the inviter yet.",
      ),
    ).toBeTruthy();
    expect(
      within(empty.dialog).queryByRole("button", {
        name: "Copy conversion ID",
      }),
    ).toBeNull();
  });

  it("a read that failed is announced inside the pop-up; Try again shows Loading… while it reads, a second failure is a new alert, and a read that works draws the receipt, with focus kept in the pop-up", async () => {
    const user = userEvent.setup();
    let failAgain: (error: Error) => void = () => {};
    h.getReferralReceipt
      .mockRejectedValueOnce(new Error("Network Error"))
      .mockReturnValueOnce(
        new Promise<ReferralReceipt>((_resolve, reject) => {
          failAgain = reject;
        }),
      )
      .mockResolvedValue(RECEIPT);
    renderPage();
    const { dialog } = await openReceipt(user);
    const first = await within(dialog).findByRole("alert");
    expect(first).toHaveTextContent(
      "Could not load this referral's conversions.",
    );

    await user.click(within(dialog).getByRole("button", { name: "Try again" }));
    expect(within(dialog).getByText("Loading…")).toBeTruthy();
    expect(within(dialog).queryByRole("alert")).toBeNull();
    // Try again has gone with the error; focus waits on the pop-up, never the page.
    expect(dialog).toHaveFocus();

    failAgain(new Error("Network Error"));
    const second = await within(dialog).findByRole("alert");
    // Drawn anew, so a screen reader hears the second failure too.
    expect(second).not.toBe(first);

    await user.click(within(dialog).getByRole("button", { name: "Try again" }));
    await receiptShown(dialog);
    expect(h.getReferralReceipt).toHaveBeenCalledTimes(3);
    expect(h.getReferralReceipt).toHaveBeenLastCalledWith(
      "670a8b13c2d94e5f6a7b8c90",
    );
    expect(within(dialog).queryByRole("alert")).toBeNull();
    expect(dialog).toHaveFocus();
  });

  it("the pop-up is the kit's 760px width, so the receipt's six columns fit", async () => {
    const user = userEvent.setup();
    renderPage();
    const { dialog } = await openReceipt(user);
    expect(dialog.classList.contains("max-w-[760px]")).toBe(true);
  });

  it("focus moves in on open: onto the pop-up while the receipt loads", async () => {
    const user = userEvent.setup();
    renderPage();
    const { dialog } = await openReceipt(user);
    expect(within(dialog).getByText("Loading…")).toBeTruthy();
    expect(dialog).toHaveFocus();
  });

  it("focus moves in on open: on a first open it stays on the pop-up when the receipt lands, so nothing moves under the reader", async () => {
    const user = userEvent.setup();
    let land: (receipt: ReferralReceipt) => void = () => {};
    h.getReferralReceipt.mockReturnValue(
      new Promise<ReferralReceipt>((resolve) => {
        land = resolve;
      }),
    );
    renderPage();
    const { dialog } = await openReceipt(user);
    expect(dialog).toHaveFocus();
    land(RECEIPT);
    await receiptShown(dialog);
    expect(dialog).toHaveFocus();
  });

  it("focus moves in on open: onto the receipt's first control when the app's client already holds it (a reopen), never the close icon", async () => {
    const user = userEvent.setup();
    h.getReferralReceipt.mockResolvedValue(RECEIPT);
    renderPage();
    const first = await openReceipt(user);
    await receiptShown(first.dialog);
    // Opened again, the app's client still holds the receipt, so it draws at once.
    await user.click(
      within(first.dialog).getByRole("button", { name: /^Close/ }),
    );
    const { dialog } = await openReceipt(user);
    expect(
      within(dialog).getByRole("button", { name: "Copy friend user ID" }),
    ).toHaveFocus();
  });

  it("Tab and Shift+Tab wrap inside the pop-up, from its last copy button to its close icon and back", async () => {
    const user = userEvent.setup();
    h.getReferralReceipt.mockResolvedValue(RECEIPT);
    renderPage();
    const { dialog } = await openReceipt(user);
    await receiptShown(dialog);
    const buttons = within(dialog).getAllByRole("button");
    const first = buttons[0]!;
    const last = buttons[buttons.length - 1]!;
    last.focus();
    await user.tab();
    expect(first).toHaveFocus();
    await user.tab({ shift: true });
    expect(last).toHaveFocus();
    expect(first).toHaveAccessibleName("Close referral receipt");
    expect(last).toHaveAccessibleName("Copy conversion ID");
  });

  it("Escape closes the pop-up and gives focus back to View", async () => {
    const user = userEvent.setup();
    renderPage();
    const { view } = await openReceipt(user);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(view).toHaveFocus();
  });

  it("when View has left the page by the time the pop-up closes (a search typed just before it), focus goes to the Invited friends heading, never the search box or the page body (#5478)", async () => {
    const user = userEvent.setup();
    let answer: (summary: typeof SUMMARY) => void = () => {};
    h.getUserReferralSummary.mockImplementation(
      (_id: string, params: { search?: string }) =>
        params.search
          ? new Promise((resolve) => {
              answer = resolve;
            })
          : Promise.resolve(SUMMARY),
    );
    renderPage();
    const table = await screen.findByRole("table", { name: "Invited friends" });
    const view = within(table).getByRole("button", { name: "View" });
    const search = screen.getByRole("searchbox", {
      name: "Search invited friends",
    });
    fireEvent.change(search, { target: { value: "nic" } });
    await user.click(view);
    await screen.findByRole("dialog", { name: "Referral receipt" });
    // The search lands 300 ms after the typing, with the receipt open: the
    // friends read goes out again and the table makes way for "Loading…".
    await waitFor(() => expect(view.isConnected).toBe(false), {
      timeout: 2000,
    });
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      screen.getByRole("heading", { level: 2, name: "Invited friends" }),
    ).toHaveFocus();
    expect(search).not.toHaveFocus();
    answer(SUMMARY);
  });

  it("the close icon closes the pop-up and gives focus back to View", async () => {
    const user = userEvent.setup();
    h.getReferralReceipt.mockResolvedValue(RECEIPT);
    renderPage();
    const { view, dialog } = await openReceipt(user);
    await receiptShown(dialog);
    await user.click(
      within(dialog).getByRole("button", { name: "Close referral receipt" }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(view).toHaveFocus();
  });

  it("a press on the dimmed page is held: the pop-up stays open and keeps focus", async () => {
    const user = userEvent.setup();
    renderPage();
    const { dialog } = await openReceipt(user);
    const scrim = dialog.parentElement as HTMLElement;
    // fireEvent returns false when a handler called preventDefault, which
    // stops the browser moving focus to the page body.
    expect(fireEvent.mouseDown(scrim)).toBe(false);
    fireEvent.click(scrim);
    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(dialog).toHaveFocus();
  });

  it("a focus move behind the pop-up (Cmd/Ctrl+K to the top bar's search, a script) comes back to the control that had it", async () => {
    const user = userEvent.setup();
    h.getReferralReceipt.mockResolvedValue(RECEIPT);
    renderPage({ topBar: true });
    const { dialog } = await openReceipt(user);
    await receiptShown(dialog);
    const copy = within(dialog).getByRole("button", {
      name: "Copy friend user ID",
    });
    copy.focus();
    screen.getByRole("searchbox", { name: "Search the admin" }).focus();
    expect(copy).toHaveFocus();
  });
});

describe("MemberReferralsPage: the referral receipt is drawn with kit parts (#5468)", () => {
  it("money matches the friend's Earn column: two decimals, cut, never rounded up, nor in the viewer's locale", async () => {
    const user = userEvent.setup();
    h.getUserReferralSummary.mockResolvedValue({
      ...SUMMARY,
      data: [{ ...SUMMARY.data[0], earned: 107.2449 }],
    });
    h.getReferralReceipt.mockResolvedValue({
      ...RECEIPT,
      lines: [{ ...RECEIPT.lines[0], bonus: 107.2449 }],
      totals: { ...RECEIPT.totals, earned: 107.2449 },
    });
    renderPage();
    const table = await screen.findByRole("table", { name: "Invited friends" });
    expect(await within(table).findByText("107.24")).toBeTruthy();
    const { dialog } = await openReceipt(user);
    await receiptShown(dialog);
    // The line, the Inviter earned card and the foot: always "107.24", never
    // "107.245" (toLocaleString's 3 places) or "107,245" (de-DE).
    expect(within(dialog).getAllByText("107.24").length).toBeGreaterThanOrEqual(
      2,
    );
    expect(within(dialog).getByText("Inviter earned 107.24 THB")).toBeTruthy();
    expect(within(dialog).queryByText(/107[.,]245/)).toBeNull();
    // A whole amount prints its two decimals, as the Earn column does.
    expect(within(dialog).getByText("Friend received 267.00 THB")).toBeTruthy();
  });

  it("headings run h2 (the pop-up's title) then h3 (inviter and friend), with no level skipped", async () => {
    const user = userEvent.setup();
    h.getReferralReceipt.mockResolvedValue(RECEIPT);
    renderPage();
    const { dialog } = await openReceipt(user);
    await receiptShown(dialog);
    expect(
      within(dialog).getByRole("heading", {
        level: 2,
        name: "Referral receipt",
      }),
    ).toBeTruthy();
    const names = within(dialog).getByRole("heading", { level: 3 });
    expect(names).toHaveTextContent("somchai.p");
    expect(names).toHaveTextContent("Nicha Wongsa");
    expect(within(dialog).queryByRole("heading", { level: 4 })).toBeNull();
  });

  it("copy buttons are the kit's: each announces Copied itself, and no classic toast is used", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    h.getReferralReceipt.mockResolvedValue({
      ...RECEIPT,
      lines: [{ ...RECEIPT.lines[0], takenBack: "open" }, RECEIPT.lines[1]],
    });
    renderPage();
    const { dialog } = await openReceipt(user);
    await receiptShown(dialog);
    await user.click(
      within(dialog).getByRole("button", { name: "Copy friend user ID" }),
    );
    expect(writeText).toHaveBeenCalledWith("670a8b13c2d94e5f6a7b8c90");
    expect(await within(dialog).findByText("Copied")).toBeTruthy();
    // 18B (#4812, R119): a paid bonus taken back keeps its approved words.
    expect(within(dialog).getByText("Paid, taken back")).toBeTruthy();
  });

  it("the page no longer imports the classic ReferralReceiptPanel; its classic users keep it", () => {
    const source = readFileSync(
      resolve(
        dirname(fileURLToPath(import.meta.url)),
        "MemberReferralsPage.tsx",
      ),
      "utf8",
    );
    expect(source).not.toContain("ReferralReceiptPanel");
    expect(source).toContain("MemberReferralReceipt");
  });
});

describe("MemberReferralsPage: where focus goes when the receipt closes (#5478)", () => {
  it("opened with nothing focused (Safari does not focus a clicked button), a mouse close gives focus to the friend's View, never the search box", async () => {
    h.getReferralReceipt.mockResolvedValue(RECEIPT);
    renderPage();
    const table = await screen.findByRole("table", { name: "Invited friends" });
    const view = within(table).getByRole("button", { name: "View" });
    (document.activeElement as HTMLElement | null)?.blur();
    fireEvent.click(view);
    const dialog = await screen.findByRole("dialog", {
      name: "Referral receipt",
    });
    await receiptShown(dialog);
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Close referral receipt" }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(view).toHaveFocus();
    expect(
      screen.getByRole("searchbox", { name: "Search invited friends" }),
    ).not.toHaveFocus();
  });
});

/*
 * #5363: a refusal (403) in the server's words, with no Try again, as page 46
 * draws it. The errors come in the shapes the page really gets them.
 */

/**
 * What the admin client rejects with when the server answers: the response
 * itself, with its status on top (`lib/axios/client.ts`), not an axios error.
 */
function clientAnswer(status: number, data: unknown) {
  return { status, data };
}

/**
 * The API's error body on the wire (sanitised-exception.filter.ts): the
 * status, one message, when and where, and no `error` key.
 */
function apiBody(statusCode: number, message: string) {
  return {
    statusCode,
    message,
    timestamp: "2026-11-06T05:00:00.000Z",
    path: "/admin/referrals/user/u1",
  };
}

function axiosError(status: number, message: string) {
  return Object.assign(new Error(`Request failed with status code ${status}`), {
    response: { status, data: { statusCode: status, message } },
  });
}

/** What the admin client throws when no answer comes back at all. */
const NO_ANSWER =
  "Couldn't reach the server. Check your connection and try again.";

/** The app's plain no-permission line (`friendlyStatusMessage(403)`). */
const NO_PERMISSION =
  "You don't have permission to do that. Ask an administrator if you need access.";

/** The Invited friends block: its heading, filters and whatever the read drew. */
function friendsBlock(): HTMLElement {
  const block = screen
    .getByRole("heading", { level: 2, name: "Invited friends" })
    .closest("section");
  if (!block) throw new Error("no Invited friends block");
  return block as HTMLElement;
}

describe("MemberReferralsPage: a refused friends read shows the server's words, with no Try again (#5363)", () => {
  it.each([
    [
      "the admin client's answer",
      clientAnswer(403, apiBody(403, ADMIN_V2_OUT_OF_SCOPE_MESSAGE)),
    ],
    ["a raw axios error", axiosError(403, ADMIN_V2_OUT_OF_SCOPE_MESSAGE)],
  ])(
    "a 403 as %s: the server's words in one announced line, no Try again, no Could not load and no friends",
    async (_shape, error) => {
      h.getUserReferralSummary.mockRejectedValue(error);
      renderPage();
      const block = friendsBlock();
      const alert = await within(block).findByRole("alert");
      expect(alert.textContent).toBe(ADMIN_V2_OUT_OF_SCOPE_MESSAGE);
      expect(
        within(block).queryByRole("button", { name: "Try again" }),
      ).toBeNull();
      expect(
        screen.queryByText("Could not load this member's referrals."),
      ).toBeNull();
      expect(
        screen.queryByRole("table", { name: "Invited friends" }),
      ).toBeNull();
    },
  );

  it("a 403 with no words of its own reads the plain no-permission line, with no Try again", async () => {
    h.getUserReferralSummary.mockRejectedValue(clientAnswer(403, ""));
    renderPage();
    const block = friendsBlock();
    expect((await within(block).findByRole("alert")).textContent).toBe(
      NO_PERMISSION,
    );
    expect(
      within(block).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });

  // Only a refusal loses Try again: each of these can read differently next
  // time (the app keeps its retries for 429).
  it.each([
    [
      "a 500 in the API's own words",
      clientAnswer(500, apiBody(500, "Internal server error")),
    ],
    ["a 504 from the edge (a timeout)", clientAnswer(504, "")],
    ["no answer at all (a blocked request)", new Error(NO_ANSWER)],
    [
      "a 400 in the API's own words",
      clientAnswer(400, apiBody(400, "joined_from must be a date")),
    ],
    [
      "a 404 in the API's own words",
      clientAnswer(404, apiBody(404, "User u1 not found")),
    ],
    ["a 429 with no words", clientAnswer(429, "")],
  ])(
    "%s keeps Could not load and Try again, which reads again",
    async (_what, error) => {
      h.getUserReferralSummary.mockRejectedValueOnce(error);
      const user = userEvent.setup();
      renderPage();
      const block = friendsBlock();
      expect(
        await within(block).findByText(
          "Could not load this member's referrals.",
        ),
      ).toBeTruthy();
      await user.click(
        within(block).getByRole("button", { name: "Try again" }),
      );
      expect(
        await screen.findByRole("table", { name: "Invited friends" }),
      ).toBeTruthy();
      expect(h.getUserReferralSummary).toHaveBeenCalledTimes(2);
    },
  );

  it("a Try again that comes back refused moves focus to the server's words, never the page body", async () => {
    h.getUserReferralSummary
      .mockRejectedValueOnce(
        clientAnswer(500, apiBody(500, "Internal server error")),
      )
      .mockRejectedValueOnce(
        clientAnswer(403, apiBody(403, ADMIN_V2_OUT_OF_SCOPE_MESSAGE)),
      );
    const user = userEvent.setup();
    renderPage();
    const block = friendsBlock();
    await user.click(
      await within(block).findByRole("button", { name: "Try again" }),
    );
    const alert = await within(block).findByRole("alert");
    expect(alert.textContent).toBe(ADMIN_V2_OUT_OF_SCOPE_MESSAGE);
    // A browser focuses a line only when it carries tabindex (happy-dom
    // focuses any element, so the attribute is pinned too).
    expect(alert).toHaveAttribute("tabindex", "-1");
    expect(document.activeElement).toBe(alert);
  });

  it("a refusal after a Try again leaves focus the admin has moved since where it is", async () => {
    let refuse: (error: unknown) => void = () => {};
    h.getUserReferralSummary
      .mockRejectedValueOnce(
        clientAnswer(500, apiBody(500, "Internal server error")),
      )
      .mockReturnValueOnce(
        new Promise((_resolve, reject) => {
          refuse = reject;
        }),
      );
    const user = userEvent.setup();
    renderPage();
    const block = friendsBlock();
    await user.click(
      await within(block).findByRole("button", { name: "Try again" }),
    );
    // The admin moves on to the friends search before the read answers.
    const search = within(block).getByRole("searchbox");
    search.focus();
    refuse(clientAnswer(403, apiBody(403, ADMIN_V2_OUT_OF_SCOPE_MESSAGE)));
    expect((await within(block).findByRole("alert")).textContent).toBe(
      ADMIN_V2_OUT_OF_SCOPE_MESSAGE,
    );
    expect(document.activeElement).toBe(search);
  });

  it("a refusal on the first read takes no focus: nothing was pressed", async () => {
    h.getUserReferralSummary.mockRejectedValue(
      clientAnswer(403, apiBody(403, ADMIN_V2_OUT_OF_SCOPE_MESSAGE)),
    );
    renderPage();
    expect((await within(friendsBlock()).findByRole("alert")).textContent).toBe(
      ADMIN_V2_OUT_OF_SCOPE_MESSAGE,
    );
    expect(document.activeElement).toBe(document.body);
  });
});

describe("MemberReferralsPage: the receipt's own errors are in the server's words (#5363)", () => {
  it.each([
    [
      "the admin client's answer",
      clientAnswer(403, apiBody(403, ADMIN_V2_OUT_OF_SCOPE_MESSAGE)),
      ADMIN_V2_OUT_OF_SCOPE_MESSAGE,
    ],
    [
      "a raw axios error",
      axiosError(403, ADMIN_V2_OUT_OF_SCOPE_MESSAGE),
      ADMIN_V2_OUT_OF_SCOPE_MESSAGE,
    ],
    ["a 403 with no words", clientAnswer(403, ""), NO_PERMISSION],
  ])(
    "a refused receipt as %s: its words announced in the pop-up, with no Try again and no Could not load",
    async (_shape, error, words) => {
      h.getReferralReceipt.mockRejectedValue(error);
      const user = userEvent.setup();
      renderPage();
      const { dialog } = await openReceipt(user);
      expect((await within(dialog).findByRole("alert")).textContent).toBe(
        words,
      );
      expect(
        within(dialog).queryByRole("button", { name: "Try again" }),
      ).toBeNull();
      expect(within(dialog).queryByText(/Could not load/)).toBeNull();
      // Focus stays in the pop-up, on the pop-up itself.
      expect(dialog.contains(document.activeElement)).toBe(true);
    },
  );

  it.each([
    [
      "a 500 in the API's own words",
      clientAnswer(500, apiBody(500, "Internal server error")),
      "Internal server error",
    ],
    [
      "a 504 from the edge (a timeout)",
      clientAnswer(504, ""),
      GENERIC_ERROR_MESSAGE,
    ],
    ["no answer at all (a blocked request)", new Error(NO_ANSWER), NO_ANSWER],
    [
      "a 404 in the API's own words",
      clientAnswer(
        404,
        apiBody(404, "User 670a8b13c2d94e5f6a7b8c90 not found"),
      ),
      "User 670a8b13c2d94e5f6a7b8c90 not found",
    ],
  ])(
    "a receipt that failed with %s: Could not load, the server's words, and Try again, which reads again",
    async (_what, error, words) => {
      h.getReferralReceipt
        .mockRejectedValueOnce(error)
        .mockResolvedValue(RECEIPT);
      const user = userEvent.setup();
      renderPage();
      const { dialog } = await openReceipt(user);
      const alert = await within(dialog).findByRole("alert");
      expect(
        within(alert).getByText("Could not load this referral's conversions."),
      ).toBeTruthy();
      expect(within(alert).getByText(words)).toBeTruthy();
      await user.click(
        within(dialog).getByRole("button", { name: "Try again" }),
      );
      await receiptShown(dialog);
      expect(h.getReferralReceipt).toHaveBeenCalledTimes(2);
    },
  );
});

describe("MemberReferralsPage below 768px (#5707 S12)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** "Repair <change>, <date> <time>" in the viewer's zone, as the kit shows it. */
  const repairTitle = (change: string, at: string) => {
    const when = formatDateTimeParts(at);
    return `Repair ${change}, ${when.date} ${when.time}`;
  };

  const LIVE_REPAIR = {
    id: "r1",
    seq: 1,
    action: "set",
    friend_id: "u1",
    from_inviter: null,
    to_inviter: "66e9a0b1c2d3e4f5a6b7c8d9",
    to_inviter_name: "Suda Rattana",
    actor_label: "nok.s",
    reason: "Ticket 4410 · wrong code given by support",
    occurred_at: "2026-09-20T09:40:00.000Z",
    reverts: null,
    hash_ok: true,
    undone: false,
  };

  it("friends > a card per friend; View in its action group opens the receipt, as on the table", async () => {
    stubViewportWidth(PHONE_WIDTH);
    renderPage();
    const list = await screen.findByRole("list", { name: "Invited friends" });
    expect(screen.queryByRole("table", { name: "Invited friends" })).toBeNull();
    const card = stackedCard(list, "Friend Nicha Wongsa");
    expect(card.fact("conversions").textContent).toContain("of 5");
    fireEvent.click(
      within(card.actions()).getByRole("button", { name: "View" }),
    );
    expect(h.getReferralReceipt).toHaveBeenCalledWith(
      "670a8b13c2d94e5f6a7b8c90",
    );
  });

  it("repair history > a card headed by the change and when, with Undone in its head and no Undo", async () => {
    stubViewportWidth(PHONE_WIDTH);
    renderPage();
    const list = await screen.findByRole("list", { name: "Repair history" });
    expect(screen.queryByRole("table", { name: "Repair history" })).toBeNull();
    expect(within(list).getAllByRole("listitem")).toHaveLength(1);
    const card = stackedCard(
      list,
      repairTitle(
        "Nobody → 66e9a0b1c2d3e4f5a6b7c8d9",
        "2026-09-20T09:40:00.000Z",
      ),
    );
    expect(card.status().textContent).toContain("Undone");
    expect(within(list).queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("repair history > Undo sits in the card's action group; its reason field takes focus, and Cancel puts focus back on Undo", async () => {
    stubViewportWidth(PHONE_WIDTH);
    h.getAttributionRepairs.mockResolvedValue([LIVE_REPAIR]);
    renderPage();
    const list = await screen.findByRole("list", { name: "Repair history" });
    const card = stackedCard(
      list,
      repairTitle("Nobody → Suda Rattana", LIVE_REPAIR.occurred_at),
    );
    expect(card.status().textContent).toContain("In place");
    const undo = within(card.actions()).getByRole("button", { name: "Undo" });
    undo.focus();
    fireEvent.click(undo);
    expect(document.activeElement).toBe(
      screen.getByLabelText("Undo reason (required)"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByLabelText("Undo reason (required)")).toBeNull();
    expect(document.activeElement).toBe(undo);
  });

  it("repair history > once an undo lands, focus is on the history's heading, never the page", async () => {
    stubViewportWidth(PHONE_WIDTH);
    h.getAttributionRepairs.mockResolvedValue([LIVE_REPAIR]);
    h.undoAttributionRepair.mockResolvedValue({ status: "undone" });
    renderPage();
    const list = await screen.findByRole("list", { name: "Repair history" });
    fireEvent.click(
      within(
        stackedCard(
          list,
          repairTitle("Nobody → Suda Rattana", LIVE_REPAIR.occurred_at),
        ).actions(),
      ).getByRole("button", { name: "Undo" }),
    );
    fireEvent.change(screen.getByLabelText("Undo reason (required)"), {
      target: { value: "Code belonged to another member" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Undo repair" }));
    await waitFor(() =>
      expect(screen.queryByLabelText("Undo reason (required)")).toBeNull(),
    );
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "Repair history" }),
    );
  });

  it("the receipt > a card per conversion, an h4 under the receipt's h3, with its state in the head and a copy button", async () => {
    stubViewportWidth(PHONE_WIDTH);
    h.getReferralReceipt.mockResolvedValue(RECEIPT);
    const user = userEvent.setup();
    renderPage();
    const friends = await screen.findByRole("list", {
      name: "Invited friends",
    });
    await user.click(
      within(stackedCard(friends, "Friend Nicha Wongsa").actions()).getByRole(
        "button",
        { name: "View" },
      ),
    );
    const dialog = await screen.findByRole("dialog");
    await receiptShown(dialog);
    const list = within(dialog).getByRole("list", {
      name: "Conversions behind this referral",
    });
    expect(
      within(dialog).queryByRole("table", {
        name: "Conversions behind this referral",
      }),
    ).toBeNull();
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    for (const id of ["4419023", "4417292"]) {
      const card = stackedCard(list, `Conversion ${id}`);
      expect(card.heading.tagName).toBe("H4");
      expect(card.status().textContent).toContain("Paid");
    }
    expect(
      within(list).getAllByRole("button", { name: "Copy conversion ID" }),
    ).toHaveLength(2);
  });

  it("keeps the friends table from 768px", async () => {
    stubViewportWidth(768);
    renderPage();
    expect(
      await screen.findByRole("table", { name: "Invited friends" }),
    ).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Invited friends" })).toBeNull();
  });
});
