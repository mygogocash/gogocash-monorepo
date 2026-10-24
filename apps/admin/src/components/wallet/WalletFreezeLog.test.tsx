// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const adminModulesApi = vi.hoisted(() => ({
  getWalletFreezeLog: vi.fn(),
}));
vi.mock("@/lib/api/adminModulesApi", () => adminModulesApi);

import WalletFreezeLog, { formatFreezeLogTime } from "./WalletFreezeLog";

function renderLog(frozen: boolean) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <WalletFreezeLog userId="user-1" frozen={frozen} />
    </QueryClientProvider>,
  );
}

describe("WalletFreezeLog (#3479)", () => {
  beforeEach(() => {
    cleanup();
    vi.clearAllMocks();
    adminModulesApi.getWalletFreezeLog.mockResolvedValue({
      data: [
        {
          occurred_at: "2026-10-20T13:05:00.000Z",
          action: "wallet.frozen",
          reason: "Chargeback dispute",
          actor_label: "ops@gogocash.co",
          actor_role: "approver",
        },
        {
          occurred_at: "2026-08-01T17:30:00.000Z",
          action: "wallet.unfrozen",
          reason: null,
          actor_label: "legacy-admin",
          actor_role: null,
        },
      ],
      meta: { total: 2, page: 1, limit: 20, totalPages: 1 },
    });
  });

  afterEach(() => cleanup());

  it("formats on the Asia/Bangkok clock as dd/mm/yyyy · hh:mm", () => {
    // 17:30 UTC is 00:30 the next day in Bangkok.
    expect(formatFreezeLogTime("2026-08-01T17:30:00.000Z")).toBe(
      "02/08/2026 · 00:30",
    );
  });

  it("shows the current reason and admin from the newest row while frozen", async () => {
    renderLog(true);
    expect(
      await screen.findByText("Frozen by ops@gogocash.co · Chargeback dispute"),
    ).toBeInTheDocument();
  });

  it("lists every row and reads 'Not recorded' for rows written before reasons existed", async () => {
    renderLog(false);
    const table = await screen.findByRole("table");
    const rows = within(table).getAllByRole("row");
    expect(rows).toHaveLength(3);
    expect(within(rows[1]).getByText("20/10/2026 · 20:05")).toBeInTheDocument();
    expect(within(rows[1]).getByText("Chargeback dispute")).toBeInTheDocument();
    expect(within(rows[2]).getAllByText("Not recorded")).toHaveLength(2);
    expect(screen.queryByText(/^Frozen by/)).not.toBeInTheDocument();
  });
});
