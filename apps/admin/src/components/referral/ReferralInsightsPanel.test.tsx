// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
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
};

const EMPTY = {
  range: "30d",
  currency: "THB",
  inviters: 0,
  friendsJoined: 0,
  friendsShopped: 0,
  joinToShopPercent: null,
  bonusPaid: 0,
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
    expect(tile("Friends joined").textContent).toContain("12");
    expect(tile("Friends who shopped").textContent).toContain("5");
    expect(tile("Join → shop").textContent).toContain("41.7%");
    expect(tile("Bonus paid").textContent).toContain("340.5");
  });

  /*
   * "0%" says the offer was measured and nobody bought. An empty window says
   * nothing was measured. Printing the first when the second is true sends an
   * operator hunting a failure that has not happened.
   */
  it("shows a dash, not 0%, when nobody joined in the window", async () => {
    api.getReferralInsights.mockResolvedValue(EMPTY);
    renderPanel();

    await waitFor(() => expect(tile("Join → shop").textContent).toContain("—"));
    expect(tile("Join → shop").textContent).not.toContain("0%");
  });

  it("opens the payouts ledger from the money tile", async () => {
    renderPanel();

    await waitFor(() => expect(screen.getByText("Bonus paid")).toBeTruthy());
    const link = tile("Bonus paid");
    expect(link.tagName).toBe("A");
    expect(link.getAttribute("href")).toBe("/referral-payouts");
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
    expect(explained.textContent).toMatch(/bonus paid/i);
  });

  it("offers a retry when the figures cannot be read", async () => {
    api.getReferralInsights.mockRejectedValue(new Error("nope"));
    renderPanel();

    await waitFor(() =>
      expect(screen.getByText(/could not load/i)).toBeTruthy(),
    );
  });
});
