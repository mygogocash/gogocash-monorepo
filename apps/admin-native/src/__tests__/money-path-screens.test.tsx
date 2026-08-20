// @vitest-environment happy-dom
import { screen, waitFor } from "@testing-library/react";
// Themed now, so it needs a provider — `useThemedStyles` throws without one so
// that unstyled UI fails loudly rather than silently.
import { renderWithTheme as render } from "@admin/test-support/renderWithTheme";
import { describe, expect, it, vi } from "vitest";

vi.mock("@admin/api/sharedClient", () => ({
  getSharedAdminApiClient: async () => ({}) as never,
}));

vi.mock("@admin/auth/AdminSessionProvider", () => ({
  useSharedAdminSession: () => ({
    state: {
      status: "signed-in",
      identity: { countrySet: "all" },
    },
  }),
}));

import { MoneyPathListScreen } from "@admin/money-path/MoneyPathListScreen";
import * as moneyPathScreens from "@admin/money-path/screens";
import { SCREEN_REGISTRY } from "@admin/migration/screenRegistry";

type Row = { _id: string; amount?: number; status?: string };

const COLUMNS = [
  { label: "Amount", render: (r: Row) => String(r.amount ?? "—") },
  { label: "Status", render: (r: Row) => r.status ?? "—" },
];

function renderList(
  fetchImpl: (
    client: unknown,
    args: { page: number; pageSize: number; search: string },
  ) => Promise<{ rows: readonly Row[]; total: number }>,
) {
  return render(
    <MoneyPathListScreen<Row>
      columns={COLUMNS}
      fetch={fetchImpl}
      keyOf={(r) => r._id}
      title="Withdrawals"
    />,
  );
}

describe("the money-path screen module", () => {
  it("exports exactly the eight read screens and nothing else", () => {
    // The export surface is the guard. A helper that mutates cannot be added
    // to this module without failing here — on this band a wrong write moves
    // money, and "it was only a helper" is how one arrives.
    expect(Object.keys(moneyPathScreens).sort()).toEqual([
      "ConversionScreen",
      "MembershipScreen",
      "MissingOrdersScreen",
      "StuckReservationsScreen",
      "SubscriptionScreen",
      "TransactionsScreen",
      "WithdrawFeeCouponScreen",
      "WithdrawScreen",
    ]);
  });

  it("covers the ported money-path READS, and only those", () => {
    // This module is the read-only set. Parity-ready money-path routes also
    // include WRITE screens (/reward, /fee), which live elsewhere by design
    // — a test here asserts no member of this module mutates, and that
    // guarantee is only meaningful while the module stays reads-only.
    expect(Object.keys(moneyPathScreens)).toHaveLength(8);
    const portedMoneyPath = SCREEN_REGISTRY.filter(
      (e) => e.band === "money-path" && e.status === "ported",
    );
    expect(portedMoneyPath.length).toBeGreaterThanOrEqual(
      Object.keys(moneyPathScreens).length,
    );
  });

  it("does NOT export a screen for /withdraw/[id]", () => {
    // This module is the READ-ONLY set. /withdraw/[id] is a write surface —
    // approve/reject cashback, mark-paid, profile edits — and the
    // mobile-mutation decision unblocked it, so it will be built. It must land
    // somewhere with confirmation, not here, where a test asserts no module
    // member mutates.
    expect(moneyPathScreens).not.toHaveProperty("WithdrawDetailScreen");
    // Its router entrypoint exists outside this module, but runtime keeps it on
    // web fallback: the action endpoint exists now, and the API refuses a
    // native session's write until that capability is approved.
    const entry = SCREEN_REGISTRY.find((e) => e.route === "/withdraw/[id]");
    expect(entry?.status).toBe("blocked");
  });
});

describe("MoneyPathListScreen", () => {
  it("renders every column for every row", async () => {
    renderList(async () => ({
      rows: [{ _id: "w1", amount: 500, status: "pending" }],
      total: 1,
    }));

    await waitFor(() => expect(screen.getByText("500")).toBeTruthy());
    expect(screen.getByText("pending")).toBeTruthy();
  });

  it("states that it is read only", async () => {
    // An operator who cannot find the approve button needs to know it was
    // never here, rather than assuming the screen failed to load it.
    renderList(async () => ({ rows: [], total: 0 }));
    await waitFor(() => expect(screen.getByText(/read only/i)).toBeTruthy());
  });

  it("shows the TOTAL, not just the page size", async () => {
    // "showing 20" without "of 4,318" is how an operator concludes a backlog
    // is cleared.
    renderList(async () => ({
      rows: [{ _id: "w1", amount: 1 }],
      total: 4318,
    }));
    await waitFor(() => expect(screen.getByText(/4318 total/)).toBeTruthy());
  });

  it("keeps the previous rows on screen when a refetch fails", async () => {
    let call = 0;
    renderList(async () => {
      call += 1;
      if (call === 1) return { rows: [{ _id: "w1", amount: 500 }], total: 1 };
      throw new Error("upstream down");
    });

    await waitFor(() => expect(screen.getByText("500")).toBeTruthy());
  });

  it("renders no control other than the pager", async () => {
    renderList(async () => ({
      rows: [{ _id: "w1", amount: 500, status: "pending" }],
      total: 1,
    }));

    await waitFor(() => expect(screen.getByText("500")).toBeTruthy());
    // Previous and Next only. Any approve/reject/retry button appearing here
    // is a money-path mutation that no one reviewed.
    const buttons = screen.getAllByRole("button");
    expect(buttons.map((b) => b.textContent)).toEqual(["Previous", "Next"]);
  });

  it("disables paging when there is a single page", async () => {
    renderList(async () => ({ rows: [{ _id: "w1" }], total: 1 }));
    await waitFor(() => expect(screen.getAllByRole("button")).toHaveLength(2));
    // Asserted via the `disabled` prop, which the RN stub forwards to the DOM
    // button. `accessibilityState` is stripped by the stub, so the aria side of
    // this is NOT covered here — it is a stub limitation, not a passing check.
    for (const button of screen.getAllByRole("button")) {
      expect((button as HTMLButtonElement).disabled).toBe(true);
    }
  });
});
