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
 * The five figures above the Referral page (#2609).
 *
 * The two guarantees worth a test are the two that make the panel trustworthy:
 * an empty window must not print "0%" as though the offer had been measured and
 * failed, and the money tile must reach the ledger that itemises it — a total
 * with no way to see behind it is what the ledger was built to end.
 */

const api = vi.hoisted(() => ({ getReferralInsights: vi.fn() }));
vi.mock("@/lib/api/adminModulesApi", () => api);

import ReferralInsightsPanel from "./ReferralInsightsPanel";

const FULL = {
  range: "30d",
  currency: "THB",
  inviters: 8,
  friendsJoined: 12,
  friendsShopped: 5,
  joinToShopPercent: 41.7,
  bonusPaid: 340.5,
  bonusPaidOtherCurrencies: [] as {
    currency: string;
    count: number;
    amount: number;
  }[],
  bonusPaidCurrencyUnknown: 0,
};

const EMPTY = {
  range: "30d",
  currency: "THB",
  inviters: 0,
  friendsJoined: 0,
  friendsShopped: 0,
  joinToShopPercent: null,
  bonusPaid: 0,
  bonusPaidOtherCurrencies: [],
  bonusPaidCurrencyUnknown: 0,
};

function renderPanel() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <ReferralInsightsPanel />
    </QueryClientProvider>,
  );
}

/** The tile carrying this label, so a figure is read against its own heading. */
function tile(label: string): HTMLElement {
  const heading = screen.getByText(label);
  const found = heading.closest("a, div");
  if (!found) throw new Error(`no tile around "${label}"`);
  return found as HTMLElement;
}

beforeEach(() => {
  api.getReferralInsights.mockReset();
  api.getReferralInsights.mockResolvedValue(FULL);
});

afterEach(cleanup);

describe("ReferralInsightsPanel", () => {
  it("prints the five figures the panel exists to report", async () => {
    renderPanel();

    // Waited on the tile, not the bare figure: the range control mounts a
    // calendar, and its day numbers match plain digits.
    await waitFor(() => expect(tile("Inviters").textContent).toContain("8"));
    expect(tile("Joined friends").textContent).toContain("12");
    expect(tile("Shopped friends").textContent).toContain("5");
    expect(tile("Potential").textContent).toContain("41.7%");
    expect(tile("Paid bonus").textContent).toContain("340.5");
  });

  /*
   * "0%" says the offer was measured and nobody bought. An empty window says
   * nothing was measured. Printing the first when the second is true sends an
   * operator hunting a failure that has not happened.
   */
  it("shows a dash, not 0%, when nobody joined in the window", async () => {
    api.getReferralInsights.mockResolvedValue(EMPTY);
    renderPanel();

    await waitFor(() => expect(tile("Potential").textContent).toContain("—"));
    expect(tile("Potential").textContent).not.toContain("0%");
  });

  it("opens the payouts ledger from the money tile", async () => {
    renderPanel();

    await waitFor(() => expect(screen.getByText("Paid bonus")).toBeTruthy());
    const link = tile("Paid bonus");
    expect(link.tagName).toBe("A");
    expect(link.getAttribute("href")).toBe("/referral-payouts");
  });

  /*
   * #4361: Bonus paid is THB only. A bonus credited in another currency is a
   * line of its own in its own money, never added to the THB figure, and one
   * whose currency cannot be read is counted, never shown as THB.
   */
  it("keeps Bonus paid to THB and lists each other currency under it, never added", async () => {
    api.getReferralInsights.mockResolvedValue({
      ...FULL,
      bonusPaidOtherCurrencies: [
        { currency: "EUR", count: 1, amount: 1.5 },
        { currency: "USD", count: 2, amount: 19.34 },
      ],
    });
    renderPanel();

    await waitFor(() =>
      expect(within(tile("Paid bonus")).getByText("340.5")).toBeTruthy(),
    );
    const money = tile("Paid bonus");
    expect(within(money).getByText("Also 1.5 EUR")).toBeTruthy();
    expect(within(money).getByText("Also 19.34 USD")).toBeTruthy();
    // #4361, the owner's call on 2026-10-31: the foot, and so THB, is read
    // right after the figure; the lines in other currencies come after it.
    expect(money.textContent).toBe(
      "Paid bonus340.5THB · opens the payouts listAlso 1.5 EURAlso 19.34 USD",
    );
  });

  it("counts a paid bonus whose currency cannot be read, in no total", async () => {
    api.getReferralInsights.mockResolvedValue({
      ...FULL,
      bonusPaidCurrencyUnknown: 1,
    });
    renderPanel();

    await waitFor(() =>
      expect(
        within(tile("Paid bonus")).getByText("1 bonus in an unknown currency"),
      ).toBeTruthy(),
    );
    expect(within(tile("Paid bonus")).getByText("340.5")).toBeTruthy();
  });

  it("adds no line under Bonus paid when every paid bonus is THB", async () => {
    renderPanel();

    await waitFor(() =>
      expect(within(tile("Paid bonus")).getByText("340.5")).toBeTruthy(),
    );
    expect(tile("Paid bonus").textContent).not.toMatch(/also|unknown/i);
  });

  it("lists the other currencies A to Z as the API sends them, then the unknown count", async () => {
    api.getReferralInsights.mockResolvedValue({
      ...FULL,
      bonusPaidOtherCurrencies: [
        { currency: "CHF", count: 1, amount: 150 },
        { currency: "EUR", count: 1, amount: 1.5 },
        { currency: "USD", count: 2, amount: 19.34 },
      ],
      bonusPaidCurrencyUnknown: 3,
    });
    renderPanel();

    await waitFor(() =>
      expect(within(tile("Paid bonus")).getByText("340.5")).toBeTruthy(),
    );
    const lines = within(tile("Paid bonus"))
      .getAllByText(/^Also |in an unknown currency$/)
      .map((line) => line.textContent);
    expect(lines).toEqual([
      "Also 150 CHF",
      "Also 1.5 EUR",
      "Also 19.34 USD",
      "3 bonuses in an unknown currency",
    ]);
  });

  /*
   * 18B (#4812, R119): Bonus paid stays gross. How many of its THB bonuses the
   * clawback took back is the first line under the THB figure and its foot,
   * before any other currency; each other currency's line carries its own
   * count. A bonus whose currency cannot be read joins no count.
   */
  it("says how many THB bonuses were taken back directly under Bonus paid, which stays gross (R119)", async () => {
    api.getReferralInsights.mockResolvedValue({
      ...FULL,
      bonusPaidTakenBack: 2,
    });
    renderPanel();

    await waitFor(() =>
      expect(within(tile("Paid bonus")).getByText("2 taken back")).toBeTruthy(),
    );
    expect(tile("Paid bonus").textContent).toBe(
      "Paid bonus340.5THB · opens the payouts list2 taken back",
    );
  });

  it("puts the THB count before the other currencies, and each currency's count on its own line (R119)", async () => {
    api.getReferralInsights.mockResolvedValue({
      ...FULL,
      bonusPaidOtherCurrencies: [
        { currency: "EUR", count: 1, amount: 1.5 },
        { currency: "USD", count: 2, amount: 19.34, takenBackCount: 1 },
      ],
      bonusPaidCurrencyUnknown: 1,
      bonusPaidTakenBack: 3,
    });
    renderPanel();

    await waitFor(() =>
      expect(within(tile("Paid bonus")).getByText("3 taken back")).toBeTruthy(),
    );
    expect(tile("Paid bonus").textContent).toBe(
      "Paid bonus340.5THB · opens the payouts list3 taken backAlso 1.5 EURAlso 19.34 USD · 1 taken back1 bonus in an unknown currency",
    );
  });

  it("says a currency's count even when no THB bonus was taken back (R119)", async () => {
    api.getReferralInsights.mockResolvedValue({
      ...FULL,
      bonusPaidOtherCurrencies: [
        { currency: "USD", count: 2, amount: 19.34, takenBackCount: 2 },
      ],
    });
    renderPanel();

    await waitFor(() =>
      expect(
        within(tile("Paid bonus")).getByText("Also 19.34 USD · 2 taken back"),
      ).toBeTruthy(),
    );
    expect(tile("Paid bonus").textContent).toBe(
      "Paid bonus340.5THB · opens the payouts listAlso 19.34 USD · 2 taken back",
    );
  });

  it("adds no taken-back words when none was taken back (R119)", async () => {
    api.getReferralInsights.mockResolvedValue({
      ...FULL,
      bonusPaidOtherCurrencies: [
        { currency: "USD", count: 2, amount: 19.34, takenBackCount: 0 },
      ],
      bonusPaidTakenBack: 0,
    });
    renderPanel();

    await waitFor(() =>
      expect(within(tile("Paid bonus")).getByText("340.5")).toBeTruthy(),
    );
    expect(tile("Paid bonus").textContent).not.toMatch(/taken back/);
    expect(within(tile("Paid bonus")).getByText("Also 19.34 USD")).toBeTruthy();
  });

  it("re-reads the figures when the range changes", async () => {
    renderPanel();
    await waitFor(() =>
      expect(api.getReferralInsights).toHaveBeenCalledWith({ range: "30d" }),
    );

    await userEvent.click(screen.getByRole("button", { name: "7d" }));

    await waitFor(() =>
      expect(api.getReferralInsights).toHaveBeenCalledWith({ range: "7d" }),
    );
  });

  /*
   * The four people figures count by the friend's join date and the money
   * counts by the payout date. Unsaid, that is a panel whose total silently
   * disagrees with the ledger it links to.
   */
  it("says which date the figures are counted by", async () => {
    renderPanel();

    await waitFor(() => expect(screen.getByText("Inviters")).toBeTruthy());
    const explained = screen.getByText(/when the friend joined/i);
    expect(explained.textContent).toMatch(/paid bonus/i);
  });

  it("offers a retry when the figures cannot be read", async () => {
    api.getReferralInsights.mockRejectedValue(new Error("nope"));
    renderPanel();

    await waitFor(() =>
      expect(screen.getByText(/could not load/i)).toBeTruthy(),
    );
  });
});
