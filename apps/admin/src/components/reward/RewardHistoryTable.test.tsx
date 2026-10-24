// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const adminModulesApi = vi.hoisted(() => ({ getRewardHistory: vi.fn() }));
vi.mock("@/lib/api/adminModulesApi", () => adminModulesApi);

import { RewardHistoryTable } from "./RewardHistoryTable";

function renderTable() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RewardHistoryTable />
    </QueryClientProvider>,
  );
}

describe("RewardHistoryTable (#3483)", () => {
  beforeEach(() => {
    cleanup();
    vi.clearAllMocks();
    localStorage.clear();
  });
  afterEach(() => cleanup());

  it("lists the server history in the design's column order, without reading browser storage", async () => {
    adminModulesApi.getRewardHistory.mockResolvedValue({
      data: [
        {
          given_at: "2026-10-14T03:00:00.000Z",
          user_id: "507f1f77bcf86cd799439011",
          username: "arun.w",
          reward_kind: "compensation",
          amount: 50,
          currency: "THB",
          reason: "Order not tracked",
          reference: "Shopee #EXAMPLE123",
          given_by: "Admin A",
          source: "wallet_adjustment",
          source_id: "a1",
        },
        {
          given_at: "2026-09-05T00:00:00.000Z",
          user_id: "507f1f77bcf86cd799439011",
          username: null,
          reward_kind: null,
          amount: 5,
          currency: "THB",
          reason: "Birthday surprise",
          reference: null,
          given_by: null,
          source: "reward_conversion",
          source_id: "c1",
        },
      ],
      meta: { total: 2, page: 1, limit: 20, totalPages: 1 },
    });

    renderTable();

    const table = await screen.findByRole("table");
    const headers = within(table)
      .getAllByRole("columnheader")
      .map((cell) => cell.textContent);
    expect(headers).toEqual([
      "Paid date",
      "Member",
      "Type",
      "Reference",
      "Amount",
      "Given by",
      "Reason",
    ]);
    const rows = within(table).getAllByRole("row");
    expect(within(rows[1]).getByText("Compensation")).toBeInTheDocument();
    expect(within(rows[1]).getByText("Shopee #EXAMPLE123")).toBeInTheDocument();
    expect(within(rows[1]).getByText("Admin A")).toBeInTheDocument();
    expect(within(rows[2]).getByText("Not recorded")).toBeInTheDocument();
    expect(adminModulesApi.getRewardHistory).toHaveBeenCalledWith({
      page: 1,
      limit: 20,
    });
    expect(localStorage.length).toBe(0);
  });
});
