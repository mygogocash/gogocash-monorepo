// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Wiring guard for the withdraw grid's Wallet and Status cells.
 *
 * `withdrawRowDisplay.test.ts` proves the two mappings in isolation; this file
 * proves the right mapping reached the right column. That seam is where both
 * bugs actually lived — the label logic was inverted and the status logic sent
 * settled payouts to red — and `columnWithdraw` is a `useMemo` inside the
 * component, so the only way to reach it is to capture the `columns` prop the
 * lazy grid receives.
 */

type CapturedColumn = {
  field: string;
  renderCell?: (params: {
    value?: unknown;
    row?: Record<string, unknown>;
  }) => ReactNode;
};

const mocks = vi.hoisted(() => ({
  searchParams: new URLSearchParams("tab=withdraw"),
  columnSets: [] as CapturedColumn[][],
  fetcherPost: vi.fn(async (args: string | [string, unknown]) => {
    const url = Array.isArray(args) ? args[0] : args;
    if (String(url).includes("list-check-admin")) {
      return mocks.detail;
    }
    return {};
  }),
  detail: {
    user: {
      _id: "u-1",
      firstName: "Alice",
      lastName: "Smith",
      email: "alice@example.com",
      mobile: "+66810000000",
    },
    withdrawList: [
      {
        _id: "wd-paid-mcb",
        status: "paid",
        mycashback_id: ["mcb_1"],
        amount_total: 100,
        amount_net: 100,
        currency: "THB",
      },
      {
        _id: "wd-pending-ggc",
        status: "pending",
        mycashback_id: [],
        amount_total: 50,
        amount_net: 50,
        currency: "THB",
      },
    ] as Array<Record<string, unknown>>,
    withdrawMethods: [] as Array<Record<string, unknown>>,
    allConversions: [] as unknown[],
  },
}));

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "u-1" }),
  useSearchParams: () => mocks.searchParams,
}));

vi.mock("@/lib/axios/client", () => ({
  fetcher: vi.fn(async () => []),
  fetcherPost: mocks.fetcherPost,
}));

vi.mock("@/lib/api/adminModulesApi", () => ({
  getMembershipUsers: vi.fn(async () => ({ data: [] })),
  resolveCashbackRequest: vi.fn(async () => ({})),
}));

vi.mock("react-hot-toast", () => ({
  default: { error: vi.fn(), success: vi.fn() },
}));

vi.mock("@/lib/api/withdrawUserContactApi", () => ({
  deleteWithdrawUserData: vi.fn(async () => undefined),
  sendWithdrawUserContactOtp: vi.fn(async () => ({})),
  updateWithdrawUserProfile: vi.fn(async () => undefined),
  verifyWithdrawUserContactOtp: vi.fn(async () => undefined),
}));

vi.mock("./UserActiveBenefits", () => ({ default: () => null }));
vi.mock("./MyCashbackProfileSection", () => ({ default: () => null }));
vi.mock("./ModalWithdraw", () => ({ default: () => null }));
vi.mock("./WithdrawUserContactEditor", () => ({ default: () => null }));
vi.mock("./AdminMyCashbackLinkCard", () => ({ default: () => null }));
vi.mock("@/components/wallet/UserWalletPanel", () => ({ default: () => null }));
vi.mock("@/components/wallet/CashbackApprovalNotice", () => ({
  default: () => null,
}));

/**
 * Records every column set handed to the grid instead of rendering it. The file
 * mounts this same component twice — once for conversions, once for withdraws —
 * so the sets are collected and selected by field, never by call order.
 */
vi.mock("./WithdrawDetailLazyGrids", () => ({
  default: (props: { columns?: unknown }) => {
    if (Array.isArray(props?.columns)) {
      mocks.columnSets.push(props.columns as CapturedColumn[]);
    }
    return null;
  },
}));

// #4359: the page reads the signed-in admin's role; this file has no session.
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({ apiRole: "superadmin", can: () => true }),
}));

import WithdrawDetail from "./WithdrawDetail";

function renderDetail() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <WithdrawDetail />
    </QueryClientProvider>,
  );
}

/** The withdraw grid is the one carrying the Wallet column. */
async function withdrawColumns(): Promise<CapturedColumn[]> {
  renderDetail();
  return await waitFor(() => {
    const set = mocks.columnSets.find((columns) =>
      columns.some((column) => column.field === "mycashback_id"),
    );
    if (!set) throw new Error("withdraw column set not captured yet");
    return set;
  });
}

function columnByField(
  columns: CapturedColumn[],
  field: string,
): CapturedColumn {
  const column = columns.find((candidate) => candidate.field === field);
  if (!column?.renderCell) {
    throw new Error(`column "${field}" has no renderCell`);
  }
  return column;
}

/** Text of one rendered cell, trimmed. */
function cellText(node: ReactNode): string {
  const { container } = render(<>{node}</>);
  return (container.textContent ?? "").trim();
}

/** className of the single element one rendered cell produces. */
function cellClass(node: ReactNode): string {
  const { container } = render(<>{node}</>);
  return (container.firstElementChild?.className ?? "").trim();
}

beforeEach(() => {
  mocks.searchParams = new URLSearchParams("tab=withdraw");
  mocks.columnSets = [];
  mocks.fetcherPost.mockClear();
});

afterEach(() => {
  cleanup();
});

describe("WithdrawDetail > withdraw grid Wallet cell", () => {
  it("labels the MyCashback companion row MCB and a GoGoCash row GGC", async () => {
    const wallet = columnByField(await withdrawColumns(), "mycashback_id");

    expect(
      cellText(wallet.renderCell?.({ row: { mycashback_id: ["mcb_1"] } })),
    ).toBe("MCB");
    expect(cellText(wallet.renderCell?.({ row: { mycashback_id: [] } }))).toBe(
      "GGC",
    );
    // Legacy rows omit the field entirely.
    expect(cellText(wallet.renderCell?.({ row: {} }))).toBe("GGC");
  });
});

describe("WithdrawDetail > withdraw grid Status cell", () => {
  it("tones a settled payout as settled, never as an error", async () => {
    const status = columnByField(await withdrawColumns(), "status");

    for (const value of ["approved", "paid", "completed"]) {
      const className = cellClass(status.renderCell?.({ value }));
      expect(className).toContain("text-green-600");
      expect(className).not.toContain("text-red-600");
    }
  });

  it("keeps pending amber and a rejection red", async () => {
    const status = columnByField(await withdrawColumns(), "status");

    expect(cellClass(status.renderCell?.({ value: "pending" }))).toContain(
      "text-yellow-600",
    );
    expect(cellClass(status.renderCell?.({ value: "rejected" }))).toContain(
      "text-red-600",
    );
  });

  it("keeps an unrecognised status neutral instead of red", async () => {
    const status = columnByField(await withdrawColumns(), "status");

    const className = cellClass(status.renderCell?.({ value: "processing" }));
    expect(className).toContain("text-gray-");
    expect(className).not.toContain("text-red-600");
    expect(className).not.toContain("text-green-600");
  });

  it("still prints the raw status text it was given", async () => {
    const status = columnByField(await withdrawColumns(), "status");

    expect(cellText(status.renderCell?.({ value: "paid" }))).toBe("paid");
  });

  it("prints Expired for a request the expiry job ended, and keeps it red", async () => {
    const status = columnByField(await withdrawColumns(), "status");
    const ended = {
      value: "rejected",
      row: { status: "rejected", rejection_code: "payout_details_expired" },
    };

    expect(cellText(status.renderCell?.(ended))).toBe("Expired");
    expect(cellClass(status.renderCell?.(ended))).toContain("text-red-600");
    expect(
      cellText(
        status.renderCell?.({ value: "rejected", row: { status: "rejected" } }),
      ),
    ).toBe("rejected");
  });
});

/*
 * #3106: every amount on the page is cut to 2 decimals, never rounded, and a
 * total is the sum of lines that were already cut.
 */
describe("WithdrawDetail > amounts are cut, never rounded (#3106)", () => {
  const detail = mocks.detail as Record<string, unknown>;
  const originalWithdrawList = mocks.detail.withdrawList;

  afterEach(() => {
    mocks.detail.withdrawList = originalWithdrawList;
    delete detail.withdrawSumByCurrency;
    delete detail.totalsByStatusAndCurrency;
  });

  it("withdraw grid > prints the requested and net amounts cut", async () => {
    const columns = await withdrawColumns();
    const row = { currency: "THB" };

    for (const field of ["amount_total", "amount_net"]) {
      const column = columnByField(columns, field);
      expect(cellText(column.renderCell?.({ value: 24.958, row }))).toBe(
        "24.95 THB",
      );
      expect(cellText(column.renderCell?.({ value: 0.1 + 0.2, row }))).toBe(
        "0.30 THB",
      );
      // Baht is never grouped in this grid: a switch to the grouped formatter fails here.
      expect(cellText(column.renderCell?.({ value: 1234.5, row }))).toBe(
        "1234.50 THB",
      );
    }
  });

  it("withdraw grid > a non-numeric amount prints as before: a numeric string is read, a missing one prints no figure (#3106)", async () => {
    const columns = await withdrawColumns();
    const row = { currency: "THB" };

    for (const field of ["amount_total", "amount_net"]) {
      const column = columnByField(columns, field);
      expect(cellText(column.renderCell?.({ value: "1234.5", row }))).toBe(
        "1234.50 THB",
      );
      expect(cellText(column.renderCell?.({ value: null, row }))).toBe("THB");
    }
  });

  it("withdraw grid > a six-decimal token row prints six decimals, cut, and never rounds up (#3106 owner call 3)", async () => {
    const columns = await withdrawColumns();
    const row = { currency: "USDC" };

    expect(
      cellText(
        columnByField(columns, "amount_total").renderCell?.({
          value: 10.5555,
          row,
        }),
      ),
    ).toBe("10.5555 USDC");
    expect(
      cellText(
        columnByField(columns, "amount_net").renderCell?.({
          value: 10.2205,
          row,
        }),
      ),
    ).toBe("10.2205 USDC");
    expect(
      cellText(
        columnByField(columns, "amount_net").renderCell?.({
          value: 24.9999999,
          row,
        }),
      ),
    ).toBe("24.999999 USDC");
  });

  it("conversion grid > prints the GGC and member earnings cut", async () => {
    mocks.searchParams = new URLSearchParams("tab=conversion");
    renderDetail();
    const columns = await waitFor(() => {
      const set = mocks.columnSets.find((candidate) =>
        candidate.some((column) => column.field === "payout_user"),
      );
      if (!set) throw new Error("conversion column set not captured yet");
      return set;
    });
    const row = { currency: "THB" };

    for (const field of ["payout_ggc", "payout_user"]) {
      const column = columnByField(columns, field);
      expect(cellText(column.renderCell?.({ value: 24.958, row }))).toBe(
        "24.95 THB",
      );
      expect(
        cellText(column.renderCell?.({ value: 97.87000000000012, row })),
      ).toBe("97.87 THB");
    }
  });

  it("withdraw tab > the status tiles and Total Withdrawn add cut lines", async () => {
    mocks.detail.withdrawList = [
      { _id: "w1", status: "paid", amount_net: 24.958, currency: "THB" },
      { _id: "w2", status: "paid", amount_net: 0.999, currency: "THB" },
    ];
    detail.withdrawSumByCurrency = { pending: { THB: { netAmount: 10.559 } } };
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <WithdrawDetail />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      // 24.95 + 0.99, never a rounding of 25.957.
      expect(container.textContent).toContain("25.94 THB");
    });
    expect(container.textContent).toContain("10.55 THB");
    expect(container.textContent).not.toContain("25.96");
    expect(container.textContent).not.toContain("10.56");
  });

  it("conversion tab > the earned and per-status tiles are cut", async () => {
    mocks.searchParams = new URLSearchParams("tab=conversion");
    detail.totalsByStatusAndCurrency = [
      { status: "approved", totalTHB: 24.958 },
      { status: "pending", totalTHB: 0.999 },
      { status: "rejected", totalTHB: 0.1 + 0.2 },
    ];
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <WithdrawDetail />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(container.textContent).toContain("24.95 THB");
    });
    expect(container.textContent).toContain("0.99 THB");
    expect(container.textContent).toContain("0.30 THB");
    expect(container.textContent).not.toContain("24.96");
    expect(container.textContent).not.toContain("1.00 THB");
  });
});
