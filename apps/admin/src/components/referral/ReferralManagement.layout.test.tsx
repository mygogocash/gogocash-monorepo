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
 * The referrals table: its layout at both widths, and the four things each row
 * is there to say.
 *
 * The columns are asserted here, not just the card/table switch, because this
 * screen's whole history is of looking right while showing nothing real — it
 * rendered a status, a payout and two action buttons that no part of the system
 * ever produced (#2604). A layout-only test would pass through exactly that
 * again.
 */

const api = vi.hoisted(() => ({
  getReferrals: vi.fn(),
  getReferralReceipt: vi.fn(),
}));

vi.mock("@/lib/api/adminModulesApi", () => api);
/*
 * The Inviter reward section reads permissions, which reach next-auth's
 * useSession — and this harness mounts no SessionProvider. Stubbed to a
 * head-office superadmin so the section renders; what it renders is covered by
 * its own test, not by this one, which is about the LIST.
 */
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: () => true,
    canAny: () => true,
    canChangeGlobalSetting: true,
    ready: true,
    role: "superadmin",
    rolesLoaded: true,
  }),
}));
vi.mock("@/lib/api", () => ({
  default: {
    get: async () => ({
      reward: {
        inviter_reward_percent: 15,
        inviter_max_cap: 0,
        inviter_max_conversions: 10,
      },
    }),
    saveReferralProgramme: async () => ({}),
  },
}));
vi.mock("react-hot-toast", () => ({
  default: { error: vi.fn(), success: vi.fn() },
}));

// The real CSV builder runs; only the browser download is captured.
const csvDownload = vi.hoisted(() => ({ downloadCsv: vi.fn() }));
vi.mock("@/lib/csvExport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/csvExport")>()),
  downloadCsv: csvDownload.downloadCsv,
}));

import ReferralManagement from "./ReferralManagement";

function renderTable() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <ReferralManagement />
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

function page(rows: (typeof NOK)[] = [NOK], maxConversions = 10) {
  return {
    data: rows,
    page: 1,
    totalPages: 1,
    total: rows.length,
    limit: 10,
    maxConversions,
  };
}

beforeEach(() => {
  api.getReferrals.mockResolvedValue(page());
});

afterEach(() => {
  setViewport(1280);
  cleanup();
});

describe("ReferralManagement list layout", () => {
  it("given a phone-width container > then each referral is a card, not a table row", async () => {
    setViewport(800);
    renderTable();
    expect(await screen.findByRole("article")).toBeInTheDocument();
    expect(screen.getByText("Nok")).toBeInTheDocument();
    expect(screen.queryByRole("columnheader")).not.toBeInTheDocument();
  });

  it("given a desktop-width container > then the six columns are shown in order", async () => {
    setViewport(1280);
    renderTable();
    await waitFor(() => {
      expect(screen.getAllByRole("columnheader")).toHaveLength(6);
    });
    expect(
      screen.getAllByRole("columnheader").map((th) => th.textContent),
    ).toEqual([
      "Inviter",
      "Friend",
      "Create Ac.",
      "Conversions",
      "Earn",
      "Actions",
    ]);
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
  });

  /*
   * The id rather than the email: a member can sign up with a phone number and
   * never have an email at all, so an email column would be blank for exactly
   * the members this table exists to trace.
   */
  it("given a row > then both parties show a user ID with a copy button", async () => {
    setViewport(1280);
    renderTable();
    expect(await screen.findByText("Somchai")).toBeInTheDocument();
    expect(screen.getByText("ID: u-1")).toBeInTheDocument();
    expect(screen.getByText("ID: u-2")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /copy inviter user id/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /copy friend user id/i }),
    ).toBeInTheDocument();
  });

  it("given a row > then Create Ac. reads Done with the sign-up date", async () => {
    setViewport(1280);
    renderTable();
    const row = await screen.findByRole("row", { name: /Nok/ });
    expect(within(row).getByText("Done")).toBeInTheDocument();
    expect(within(row).getByText("1 Jul 2026")).toBeInTheDocument();
  });

  /*
   * The denominator comes from the Inviter reward section above, so an operator
   * who lowers the paying limit sees this column follow.
   */
  it("given a paying limit of 10 > then the count is shown against it", async () => {
    setViewport(1280);
    renderTable();
    const row = await screen.findByRole("row", { name: /Nok/ });
    expect(within(row).getByText("3")).toBeInTheDocument();
    expect(within(row).getByText("of 10")).toBeInTheDocument();
  });

  it("given a paying limit of 0 > then the count says there is no limit", async () => {
    api.getReferrals.mockResolvedValue(page([NOK], 0));
    setViewport(1280);
    renderTable();
    const row = await screen.findByRole("row", { name: /Nok/ });
    expect(within(row).getByText("no limit")).toBeInTheDocument();
    expect(within(row).queryByText("of 0")).not.toBeInTheDocument();
  });

  it("given money earned > then Earn shows the amount over its currency", async () => {
    setViewport(1280);
    renderTable();
    const row = await screen.findByRole("row", { name: /Nok/ });
    expect(within(row).getByText("96")).toBeInTheDocument();
    expect(within(row).getByText("THB")).toBeInTheDocument();
  });

  /*
   * #3484 S2b: a bonus still waiting for the partner is said beside the earned
   * figure, in the same cell, so the operator sees both and never reads the
   * waiting one as paid.
   */
  it("given a bonus still waiting for the partner > then Earn says how much is pending beside the earned one", async () => {
    setViewport(1280);
    api.getReferrals.mockResolvedValue(
      page([{ ...NOK, earned: 96, pending: 25.5 }]),
    );
    renderTable();
    const row = await screen.findByRole("row", { name: /Nok/ });
    expect(within(row).getByText("THB · 25.5 pending")).toBeInTheDocument();
  });

  it("given a friend who has earned nothing > then Earn is a dash, not a zero", async () => {
    api.getReferrals.mockResolvedValue(
      page([{ ...NOK, conversions: 0, earned: 0 }]),
    );
    setViewport(1280);
    renderTable();
    const row = await screen.findByRole("row", { name: /Nok/ });
    expect(within(row).getByText("—")).toBeInTheDocument();
  });

  /*
   * Approve and Reject wrote to a Point row nothing creates any more, using an
   * id that could never match one — two buttons that reported success and did
   * nothing. They must not come back.
   */
  it("given the row Actions menu > then View is the only action", async () => {
    const user = userEvent.setup();
    setViewport(800);
    renderTable();
    await user.click(await screen.findByRole("button", { name: "Actions" }));
    expect(screen.getByRole("menuitem", { name: "View" })).toBeInTheDocument();
    expect(screen.getAllByRole("menuitem")).toHaveLength(1);
    expect(
      screen.queryByRole("menuitem", { name: "Approve" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("menuitem", { name: "Reject" }),
    ).not.toBeInTheDocument();
  });

  /*
   * The FRIEND, not the inviter. The action this replaced opened on the
   * inviter, so clicking a row about one person showed you somebody else's.
   */
  it("given View is chosen > then the receipt is fetched for the friend", async () => {
    const user = userEvent.setup();
    api.getReferralReceipt.mockResolvedValue({
      inviter: { id: "u-1", name: "Somchai" },
      friend: { id: "u-2", name: "Nok", createdAt: "2026-07-01T00:00:00.000Z" },
      maxConversions: 10,
      lines: [],
      totals: { conversions: 0, friendReceived: 0, earned: 0 },
    });
    setViewport(800);
    renderTable();
    await user.click(await screen.findByRole("button", { name: "Actions" }));
    await user.click(screen.getByRole("menuitem", { name: "View" }));
    await waitFor(() => {
      expect(api.getReferralReceipt).toHaveBeenCalledWith("u-2");
    });
  });

  it("given no status filter exists > then the list is never asked for one", async () => {
    setViewport(1280);
    renderTable();
    await screen.findByText("Somchai");
    expect(api.getReferrals).toHaveBeenCalled();
    expect(api.getReferrals.mock.calls[0]?.[0]).not.toHaveProperty("status");
  });
});

describe("ReferralManagement CSV export", () => {
  it("given a display name a spreadsheet would run as a formula > then the export keeps the columns and opens it as text", async () => {
    setViewport(1280);
    api.getReferrals.mockResolvedValue(
      page([{ ...NOK, inviterName: "@SUM(1+1)", friendName: "Nok, Jr" }]),
    );
    renderTable();
    await screen.findByText("Nok, Jr");

    await userEvent.click(screen.getByRole("button", { name: "Export CSV" }));

    expect(csvDownload.downloadCsv).toHaveBeenCalledTimes(1);
    const [filename, csv] = csvDownload.downloadCsv.mock.calls[0] as [
      string,
      string,
    ];
    expect(filename).toBe("referrals.csv");
    expect(csv.split("\r\n")).toEqual([
      "inviter,inviterId,friend,friendId,createdAt,conversions,earned_THB,pending_THB",
      '\'@SUM(1+1),u-1,"Nok, Jr",u-2,2026-07-01T00:00:00.000Z,3,96,0',
    ]);
  });
});
