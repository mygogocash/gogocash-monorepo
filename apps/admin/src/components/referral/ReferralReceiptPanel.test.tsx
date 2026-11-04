// @vitest-environment happy-dom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ReferralReceipt } from "@/types/adminModules";

vi.mock("react-hot-toast", () => ({
  default: { error: vi.fn(), success: vi.fn() },
}));

import ReferralReceiptPanel from "./ReferralReceiptPanel";

/**
 * The panel exists to answer one question — why does the table say this friend
 * earned that much — so the assertions are about the arithmetic being legible,
 * not about the layout. A total that disagrees with its own lines would send an
 * operator hunting a fault in the payout engine that was really here.
 */

const RECEIPT: ReferralReceipt = {
  inviter: { id: "u-1", name: "napat_w" },
  friend: {
    id: "u-2",
    name: "ploy_srisai",
    createdAt: "2026-09-09T00:00:00.000Z",
  },
  maxConversions: 10,
  lines: [
    {
      conversion_id: "4419023",
      state: "paid",
      paid_at: "2026-09-08T02:00:00.000Z",
      friend_received: 280,
      percent: 15,
      bonus: 42,
    },
    {
      conversion_id: "4371640",
      state: "paid",
      paid_at: "2026-08-27T02:00:00.000Z",
      friend_received: 76,
      percent: 15,
      bonus: 11,
    },
  ],
  totals: { slots: 2, conversions: 2, friendReceived: 356, earned: 53 },
};

function renderPanel(over: Partial<ReferralReceipt> = {}) {
  return render(<ReferralReceiptPanel receipt={{ ...RECEIPT, ...over }} />);
}

afterEach(cleanup);

describe("ReferralReceiptPanel", () => {
  it("given a receipt > then the six columns are shown in order", () => {
    renderPanel();
    expect(
      screen.getAllByRole("columnheader").map((th) => th.textContent),
    ).toEqual([
      "Conversion ID",
      "Friend received",
      "Bonus %",
      "Bonus",
      "Status",
      "Paid",
    ]);
  });

  /*
   * #3484 S2b: a line whose bonus is still waiting for the partner has no paid
   * date, and it says it is waiting. Its money is not in the totals either.
   */
  /*
   * #3484 S2b (M2): the tile counts the friend's slots, as the row above it does. The
   * paid count stays in the footer, beside the paid money.
   */
  it("given waiting and voided lines > then the Conversions tile counts the slots, not the paid bonuses", () => {
    renderPanel({
      totals: { conversions: 1, slots: 3, friendReceived: 280, earned: 42 },
    });
    const tile = screen.getByText("Conversions").closest("div") as HTMLElement;
    expect(within(tile).getByText("3")).toBeInTheDocument();
    expect(within(tile).getByText("of 10")).toBeInTheDocument();
  });

  it("given a line waiting for the partner > then it says so and has no paid date", () => {
    renderPanel({
      lines: [
        {
          conversion_id: "4500001",
          state: "pending",
          paid_at: null,
          friend_received: 120,
          percent: 15,
          bonus: 18,
        },
      ],
      totals: { slots: 1, conversions: 0, friendReceived: 0, earned: 0 },
    });
    const row = screen.getByText("4500001").closest("tr") as HTMLElement;
    expect(within(row).getByText("Waiting for partner")).toBeInTheDocument();
    expect(within(row).getByText("—")).toBeInTheDocument();
  });

  /*
   * 18B (#4812, R119): a paid line the clawback took back stays paid and in the
   * totals (founder, R119). Its Status says so; the money and the footer stay
   * as the API sent them.
   */
  it("given paid lines taken back > then each Status says so and the money stays whole (R119)", () => {
    renderPanel({
      lines: [
        { ...RECEIPT.lines[0], takenBack: "open" },
        { ...RECEIPT.lines[1], takenBack: "final" },
      ],
    });
    const open = within(
      screen.getByRole("row", { name: /4419023/ }),
    ).getAllByRole("cell");
    const final = within(
      screen.getByRole("row", { name: /4371640/ }),
    ).getAllByRole("cell");

    expect([open[4].textContent, final[4].textContent]).toEqual([
      "Paid, taken back",
      "Paid, taken back (final)",
    ]);
    expect(open[3].textContent).toContain("42");
    expect(final[3].textContent).toContain("11");
    const foot = screen.getByText("2 conversions").closest("tr");
    expect(within(foot!).getByText("356")).toBeInTheDocument();
    expect(within(foot!).getByText("53")).toBeInTheDocument();
  });

  it("given a line > then the conversion ID can be copied", () => {
    renderPanel();
    expect(screen.getByText("4419023")).toBeInTheDocument();
    expect(
      screen.getAllByRole("button", { name: /copy conversion id/i }),
    ).toHaveLength(2);
  });

  it("given a line > then the rate sits in its own column, apart from the money", () => {
    renderPanel();
    const row = screen.getByRole("row", { name: /4419023/ });
    // Conversion ID · Friend received · Bonus % · Bonus · Status · Paid — the
    // order the owner set on 2026-09-13, with the date as the stamp on the end.
    const cells = within(row).getAllByRole("cell");
    expect(cells[2].textContent).toBe("15%");
    expect(cells[3].textContent).toContain("42");
    expect(cells[4].textContent).toBe("Paid");
    expect(cells[5].textContent).toBe("8 Sept 2026");
  });

  it("given money > then every amount carries its currency", () => {
    renderPanel();
    // Two lines and the footer each print the friend's cashback and the bonus,
    // and the three header tiles print two more.
    expect(screen.getAllByText("THB").length).toBeGreaterThanOrEqual(6);
  });

  it("given the footer > then it repeats the totals the table row shows", () => {
    renderPanel();
    const foot = screen.getByText("2 conversions").closest("tr");
    expect(foot).not.toBeNull();
    expect(within(foot!).getByText("356")).toBeInTheDocument();
    expect(within(foot!).getByText("53")).toBeInTheDocument();
  });

  /*
   * 76 at 15% is 11.4 and pays 11. Without the note, lines that each lost a
   * fraction read as an arithmetic error on a screen about money.
   */
  it("given a bonus that lost a fraction > then the rounding is stated", () => {
    renderPanel();
    expect(screen.getByText(/rounded down, never up/i)).toBeInTheDocument();
  });

  it("given nothing was rounded > then the note is not shown", () => {
    renderPanel({
      lines: [RECEIPT.lines[0]],
      totals: { slots: 1, conversions: 1, friendReceived: 280, earned: 42 },
    });
    expect(screen.queryByText(/rounded down, never up/i)).toBeNull();
  });

  /*
   * A payout written before the friend's cashback was recorded has no figure to
   * show. A dash, never a zero — "0" reads as a friend who received nothing.
   */
  it("given a payout with no cashback recorded > then it shows a dash, not a zero", () => {
    renderPanel({
      lines: [{ ...RECEIPT.lines[0], friend_received: null }],
      totals: { slots: 1, conversions: 1, friendReceived: 0, earned: 42 },
    });
    const row = screen.getByRole("row", { name: /4419023/ });
    expect(within(row).getByText("—")).toBeInTheDocument();
  });

  it("given no conversions have paid > then it says so instead of showing an empty table", () => {
    renderPanel({
      lines: [],
      totals: { slots: 0, conversions: 0, friendReceived: 0, earned: 0 },
    });
    expect(screen.queryByRole("table")).toBeNull();
    expect(
      screen.getByText(/has not made a purchase that paid the inviter yet/i),
    ).toBeInTheDocument();
  });

  it("given a paying limit > then the count is shown against it", () => {
    renderPanel();
    expect(screen.getByText("of 10")).toBeInTheDocument();
  });

  it("given no paying limit > then it says so rather than printing of 0", () => {
    renderPanel({ maxConversions: 0 });
    expect(screen.getByText("no limit")).toBeInTheDocument();
    expect(screen.queryByText("of 0")).toBeNull();
  });

  it("given the header > then both names and the friend ID are shown", () => {
    renderPanel();
    expect(screen.getByText("napat_w")).toBeInTheDocument();
    expect(screen.getByText("ploy_srisai")).toBeInTheDocument();
    expect(screen.getByText("Friend ID: u-2")).toBeInTheDocument();
    // en-GB abbreviates September to "Sept", not "Sep".
    expect(screen.getByText("Joined 9 Sept 2026")).toBeInTheDocument();
  });
});
