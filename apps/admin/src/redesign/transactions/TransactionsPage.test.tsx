// @vitest-environment happy-dom
/**
 * Transactions (page 16, #4199): one render test per drawn board 1A to 1F,
 * the permission rules, the two frames, the filters, Export, and Flag and
 * Remove flag with their note.
 */
import type {
  AdminV2ActivityListResponse,
  AdminV2TransactionRow,
  AdminV2TransactionsQuery,
  AdminV2TransactionsResponse,
} from "@gogocash/contracts";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  getTransactionList: vi.fn(),
  getPlatformActivity: vi.fn(),
  exportTransactionsCsv: vi.fn(),
  setTransactionFlag: vi.fn(),
  getTransactionRecord: vi.fn(),
  downloadCsv: vi.fn(),
}));

/**
 * The server behind `GET /admin/transactions/:id`: the rows the list serves,
 * each as the flag writes it accepted left it, with the system's own
 * reason (`flag_reason`) and any other stored field (`ingest_fx_pending`)
 * when a test gives one.
 */
const server = vi.hoisted(() => ({
  rows: [] as AdminV2TransactionRow[],
  systemReasons: {} as Record<string, string>,
  stored: {} as Record<string, Record<string, unknown>>,
  writes: [] as { id: string; flagged: boolean; reason: string }[],
}));

const perms = vi.hoisted(() => ({
  apiRole: "superadmin" as string | undefined,
  role: "super_admin" as string,
  countrySet: "all" as string | string[],
  grants: null as null | ((permission: string) => boolean),
}));

vi.mock("@/lib/api/adminV2MoneyHomeApi", () => ({
  getTransactionList: api.getTransactionList,
}));

vi.mock("@/lib/api/adminV2SharedApi", () => ({
  getPlatformActivity: api.getPlatformActivity,
}));

vi.mock("./transactionsApi", () => ({
  exportTransactionsCsv: api.exportTransactionsCsv,
  // A write the server accepted is what the record answers from then on.
  setTransactionFlag: async (input: {
    id: string;
    flagged: boolean;
    reason: string;
  }) => {
    const answer: unknown = await api.setTransactionFlag(input);
    server.writes.push({
      id: input.id,
      flagged: input.flagged,
      reason: input.reason,
    });
    return answer;
  },
  getTransactionRecord: api.getTransactionRecord,
}));

vi.mock("@/lib/csvExport", () => ({ downloadCsv: api.downloadCsv }));

vi.mock(
  "next/navigation",
  async () => (await import("../testing/addressHistory")).addressNavigationMock,
);

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    role: perms.role,
    apiRole: perms.apiRole,
    countrySet: perms.countrySet,
    isHq: perms.countrySet === "all",
    can: (permission: string) =>
      perms.grants
        ? perms.grants(permission)
        : perms.role === "viewer"
          ? permission.endsWith(":view")
          : true,
  }),
}));

import { makeQueryClient } from "@/lib/query/queryClient";

import { memberLinks } from "../member/memberLinks";
// A viewer in Manila (review M1 on #5806): the page's times are on the
// viewer's clock, so its note must name Manila, never Bangkok time.
vi.mock("../viewerClock", () => ({
  readViewerClock: () => ({ zone: "Asia/Manila", offsetMinutes: -480 }),
}));

import { BANGKOK_TIME_NOTE } from "../format";
import { address, lagAddress, startAt } from "../testing/addressHistory";
import { stubPhoneWidth, unstubPhoneWidth } from "../testing/narrowViewport";
import { chooseShow, pagerNav } from "../testing/pagerControls";
import { cardHeadings, cardNamed, cardParts } from "../testing/stackedCards";
import { MANILA_NOTE } from "../testing/viewerZone";
import TransactionsPage from "./TransactionsPage";
import { transactionsViewCorrection } from "./transactionsAddress";

const MEMBER_A = "665f0c0ffee0000000000001";
const MEMBER_B = "665f0c0ffee0000000000002";
const MEMBER_C = "665f0c0ffee0000000000003";

const CONVERSION: AdminV2TransactionRow = {
  _id: "665f0c0ffee0000000000c01",
  type: "conversion",
  user_id: MEMBER_A,
  amount: 64.529,
  currency: "THB",
  status: "approved",
  date: "2026-10-14T13:41:00.000Z",
  offer_name: "Shopee TH",
  flagged: false,
};

const FLAGGED: AdminV2TransactionRow = {
  _id: "665f0c0ffee0000000000c02",
  type: "conversion",
  user_id: MEMBER_B,
  amount: 12.345,
  currency: "USD",
  status: "pending",
  date: "2026-10-12T03:05:00.000Z",
  offer_name: "Lazada TH",
  flagged: true,
  admin_flag_reason: "Partner says this order was cancelled",
};

const WITHDRAWAL: AdminV2TransactionRow = {
  _id: "665f0c0ffee0000000000d01",
  type: "withdrawal",
  user_id: MEMBER_C,
  amount: 500,
  currency: "THB",
  status: "awaiting_payout_details",
  date: "2026-10-10T02:00:00.000Z",
  flagged: false,
};

const NO_MEMBER: AdminV2TransactionRow = {
  _id: "665f0c0ffee0000000000d02",
  type: "withdrawal",
  user_id: "",
  amount: 250.75,
  currency: "THB",
  status: "rejected",
  date: "2026-10-01T02:00:00.000Z",
  flagged: false,
  admin_flag_reason: "Checked with the bank: genuine",
  rejection_code: "payout_details_expired",
};

const ROWS = [CONVERSION, FLAGGED, WITHDRAWAL, NO_MEMBER];

function answer(
  rows: AdminV2TransactionRow[],
  total = rows.length,
): AdminV2TransactionsResponse {
  return {
    data: rows,
    meta: { total, page: 1, limit: 25, totalPages: Math.ceil(total / 25) },
  };
}

const COUNTS = { conversion: 1834, withdrawal: 205 };

/** The list answers rows; a one-row read answers a frame's count. */
function serve(rows: AdminV2TransactionRow[], total = rows.length) {
  server.rows = [...rows];
  api.getTransactionList.mockImplementation(
    async (query: AdminV2TransactionsQuery) =>
      query.limit === 1
        ? answer([], COUNTS[query.type ?? "conversion"])
        : answer(rows, total),
  );
}

/**
 * `GET /admin/transactions/:id` as the API answers it: the mapped row as
 * stored now, and the stored record (`raw`), which carries the system's own
 * `flag_reason` when it has one.
 */
async function storedRecord(id: string) {
  const row = server.rows.find((candidate) => candidate._id === id);
  if (!row) throw apiError(404, `Transaction ${id} not found`);
  const last = server.writes.filter((write) => write.id === id).at(-1);
  const now: AdminV2TransactionRow = last
    ? { ...row, flagged: last.flagged, admin_flag_reason: last.reason }
    : row;
  const reason = server.systemReasons[id];
  return {
    ...now,
    raw: {
      _id: id,
      flagged: now.flagged,
      ...(reason ? { flag_reason: reason } : {}),
      ...(now.admin_flag_reason
        ? { admin_flag_reason: now.admin_flag_reason }
        : {}),
      ...server.stored[id],
    },
  };
}

/** The line 1C adds on an admin's flag whose record keeps a system reason. */
function keptReasonLine(reason: string) {
  return `The record also keeps a reason the system stored with an earlier flag: ${reason}. A release keeps that reason, so this page cannot tell whether the system's flag is still on. If it is, Remove flag clears it too.`;
}

/** Said when Remove flag's second look finds the flag changed. */
const CHANGED_WORDS =
  "Could not save the flag. It changed while this panel was open, so nothing was sent. The flag is shown again as stored now.";

/** The status the stored record answers with from now on. */
function storeStatus(id: string, status: string) {
  server.rows = server.rows.map((row) =>
    row._id === id ? { ...row, status } : row,
  );
}

const FLAG_EVENT: AdminV2ActivityListResponse = {
  data: [
    {
      _id: "act-1",
      occurred_at: "2026-10-20T03:15:00.000Z",
      actor_type: "admin",
      actor_id: "admin-7",
      actor_label: "krit.s",
      action: "transaction.flag",
      entity_type: "conversion",
      entity_id: FLAGGED._id,
      summary: "Flagged conversion with an admin note",
      metadata: { flagged: true },
      changes: [],
    },
  ],
  total: 1,
  page: 1,
  limit: 1,
};

const NO_EVENTS: AdminV2ActivityListResponse = {
  data: [],
  total: 0,
  page: 1,
  limit: 1,
};

/** The newest `transaction.flag` event on one row, as Platform activity answers it. */
function flagEvent(
  entityId: string,
  overrides: Partial<AdminV2ActivityListResponse["data"][number]> = {},
): AdminV2ActivityListResponse {
  return {
    ...FLAG_EVENT,
    data: [{ ...FLAG_EVENT.data[0], entity_id: entityId, ...overrides }],
  };
}

/** Platform activity answers per row; a row it does not know has no event. */
function activityFor(byId: Record<string, AdminV2ActivityListResponse>) {
  api.getPlatformActivity.mockImplementation(
    async (query: { entity_id?: string }) =>
      byId[query.entity_id ?? ""] ?? NO_EVENTS,
  );
}

/**
 * A conversion the system holds for review: quarantined, with the system's
 * own reason on its record, no admin note and no admin flag event.
 */
const SYSTEM_HELD: AdminV2TransactionRow = {
  ...FLAGGED,
  _id: "665f0c0ffee0000000000c03",
  offer_name: "Agoda TH",
  status: "quarantined",
  admin_flag_reason: undefined,
};

function apiError(status: number, message: string) {
  return { response: { status, data: { statusCode: status, message } } };
}

/**
 * The page's own query client, as the app builds it: answers kept 2 minutes,
 * no re-read on mount, and only a 4xx left unretried. Every read on the page
 * sets its own retry, so none is masked here.
 */
function renderPage() {
  const client = makeQueryClient();
  const page = () => (
    <QueryClientProvider client={client}>
      <TransactionsPage />
    </QueryClientProvider>
  );
  const view = render(page());
  return { ...view, rerenderPage: () => view.rerender(page()) };
}

async function table() {
  return screen.findByRole("table", { name: "Transactions" });
}

/** The list reads, without the frames' one-row counts. */
function listCalls(): AdminV2TransactionsQuery[] {
  return api.getTransactionList.mock.calls
    .map((call) => call[0] as AdminV2TransactionsQuery)
    .filter((query) => query.limit !== 1);
}

function lastListQuery() {
  const calls = listCalls();
  return calls[calls.length - 1];
}

function countCalls(type: "conversion" | "withdrawal") {
  return api.getTransactionList.mock.calls
    .map((call) => call[0] as AdminV2TransactionsQuery)
    .filter((query) => query.limit === 1 && query.type === type);
}

function cellUnder(list: HTMLElement, row: HTMLElement, header: string) {
  const headers = within(list)
    .getAllByRole("columnheader")
    .map((cell) => cell.textContent?.trim());
  const index = headers.indexOf(header);
  expect(index).toBeGreaterThanOrEqual(0);
  return within(row).getAllByRole("cell")[index];
}

function valueOf(scope: HTMLElement, label: string) {
  const term = within(scope).getByText(label, { selector: "dt" });
  return (term.nextElementSibling?.textContent ?? "").trim();
}

/** The flag block reads the stored record first: wait for that read. */
async function recordRead(panel: HTMLElement) {
  await waitFor(() =>
    expect(within(panel).queryByText("Loading the flag")).toBeNull(),
  );
  return panel;
}

async function openRow(row: AdminV2TransactionRow) {
  await table();
  fireEvent.click(
    screen.getByRole("button", { name: `View transaction ${row._id}` }),
  );
  return recordRead(await screen.findByRole("dialog"));
}

/** Another row opened from the list, its record read. */
async function switchTo(row: AdminV2TransactionRow, name: RegExp) {
  fireEvent.click(
    screen.getByRole("button", { name: `View transaction ${row._id}` }),
  );
  return recordRead(await screen.findByRole("dialog", { name }));
}

/** Remove flag asks first: the question, then its own Remove flag. */
async function confirmRemove() {
  const ask = await screen.findByRole("dialog", { name: "Remove the flag?" });
  fireEvent.click(within(ask).getByRole("button", { name: "Remove flag" }));
  return ask;
}

beforeEach(() => {
  startAt("/transactions");
  perms.apiRole = "superadmin";
  perms.role = "super_admin";
  perms.countrySet = "all";
  perms.grants = null;
  vi.stubEnv("TZ", "Asia/Bangkok");
  api.getTransactionList.mockReset();
  serve(ROWS);
  api.getPlatformActivity.mockReset().mockResolvedValue(FLAG_EVENT);
  api.exportTransactionsCsv
    .mockReset()
    .mockResolvedValue("_id,type\n665f0c0ffee0000000000c01,conversion");
  api.setTransactionFlag.mockReset().mockResolvedValue({ success: true });
  server.writes = [];
  server.systemReasons = { [SYSTEM_HELD._id]: "amount_out_of_range" };
  server.stored = {};
  api.getTransactionRecord.mockReset().mockImplementation(storedRecord);
  api.downloadCsv.mockReset();
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("1A Transactions", () => {
  it("draws the header, both frames, the filters, Export and every column", async () => {
    renderPage();

    expect(
      await screen.findByRole("heading", { level: 1, name: "Transactions" }),
    ).toBeTruthy();
    // One zone note in the header, naming the clock the cells use.
    expect(screen.getAllByText(MANILA_NOTE)).toHaveLength(1);
    expect(screen.queryByText(BANGKOK_TIME_NOTE)).toBeNull();
    const conversions = await screen.findByRole("button", {
      name: /Cashback conversions\s*1,834/,
    });
    expect(conversions.getAttribute("aria-pressed")).toBe("false");
    expect(
      screen.getByRole("button", { name: /Withdrawals\s*205/ }),
    ).toBeTruthy();

    const filters = screen.getByRole("search", {
      name: "Search transactions",
    });
    expect(
      within(filters).getByRole("combobox", { name: "Type" }),
    ).toBeTruthy();
    expect(
      within(filters).getByRole("combobox", { name: "Status" }),
    ).toBeTruthy();
    expect(
      within(filters).getByRole("combobox", { name: "Flags" }),
    ).toBeTruthy();
    // The box says what the server searches: never email or username.
    expect(
      within(filters)
        .getByRole("searchbox", { name: "Search transactions" })
        .getAttribute("placeholder"),
    ).toBe("Shop, account or bank name, or a whole User ID");
    const range = screen.getByRole("radiogroup", { name: "Date range" });
    expect(
      within(range)
        .getAllByRole("radio")
        .map((radio) => radio.textContent),
    ).toEqual(["7D", "30D", "90D", "All"]);
    expect(
      within(range)
        .getByRole("radio", { name: "All" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(screen.getByRole("button", { name: "Export" })).toBeTruthy();

    const list = await table();
    const headers = within(list)
      .getAllByRole("columnheader")
      .map((cell) => cell.textContent?.trim());
    expect(headers.slice(0, 5)).toEqual([
      "Date",
      "Member",
      "Transaction",
      "Amount",
      "Status",
    ]);
    expect(within(list).getAllByRole("row")).toHaveLength(ROWS.length + 1);
  });

  it("shows each row's own currency, cut to 2 decimals, and labels a conversion's amount as the partner's commission", async () => {
    renderPage();
    const list = await table();
    const rows = within(list).getAllByRole("row");

    const conversion = cellUnder(list, rows[1], "Amount");
    expect(within(conversion).getByText("64.52 THB")).toBeTruthy();
    expect(within(conversion).getByText("Partner's commission")).toBeTruthy();

    // 12.345 USD is cut, never rounded, and never turned into THB.
    expect(
      within(cellUnder(list, rows[2], "Amount")).getByText("12.34 USD"),
    ).toBeTruthy();

    const withdrawal = cellUnder(list, rows[3], "Amount");
    expect(within(withdrawal).getByText("500.00 THB")).toBeTruthy();
    expect(within(withdrawal).queryByText("Partner's commission")).toBeNull();
  });

  it("given a token withdrawal > then up to 6 decimals, cut, as the Withdraw pages show it (#3106 owner call 3)", async () => {
    const usdt: AdminV2TransactionRow = {
      ...WITHDRAWAL,
      amount: 10.555,
      currency: "USDT",
    };
    const usdc: AdminV2TransactionRow = {
      ...WITHDRAWAL,
      _id: "665f0c0ffee0000000000d03",
      amount: 0.1234567,
      currency: "USDC",
    };
    serve([usdt, usdc, FLAGGED]);
    renderPage();
    const list = await table();
    const rows = within(list).getAllByRole("row");
    expect(cellUnder(list, rows[1], "Amount").textContent).toBe("10.555 USDT");
    expect(cellUnder(list, rows[2], "Amount").textContent).toBe(
      "0.123456 USDC",
    );
    // A conversion keeps the contract's 2 decimals, in any currency.
    expect(cellUnder(list, rows[3], "Amount").textContent).toContain(
      "12.34 USD",
    );

    const panel = await openRow(usdt);
    expect(valueOf(panel, "Withdrawal amount")).toBe("10.555 USDT");
    expect(
      within(panel).getByRole("heading", { name: "Withdrawal · 10.555 USDT" }),
    ).toBeTruthy();
  });

  it("shows the date and time, the member's User ID with Copy, what it was and its ID", async () => {
    renderPage();
    const list = await table();
    const rows = within(list).getAllByRole("row");

    const when = cellUnder(list, rows[1], "Date");
    expect(when.textContent).toContain("14/10/2026");
    expect(when.textContent).toContain("20:41");

    const member = cellUnder(list, rows[1], "Member");
    expect(within(member).getByText(MEMBER_A)).toBeTruthy();
    expect(
      within(member).getByRole("button", { name: `Copy user ID ${MEMBER_A}` }),
    ).toBeTruthy();

    const what = cellUnder(list, rows[1], "Transaction");
    expect(within(what).getByText("Shopee TH")).toBeTruthy();
    expect(within(what).getByText("Cashback conversion")).toBeTruthy();
    expect(within(what).getByText(CONVERSION._id)).toBeTruthy();

    expect(
      within(cellUnder(list, rows[3], "Transaction")).getByText("Withdrawal"),
    ).toBeTruthy();
    // A row with no member shows one dash, never a copy button.
    const none = cellUnder(list, rows[4], "Member");
    expect(none.textContent?.trim()).toBe("—");
    expect(within(none).queryByRole("button")).toBeNull();
  });

  it("shows each status in words, a flagged row's red Flagged line, and its stored note only as the last admin note", async () => {
    renderPage();
    const list = await table();
    const rows = within(list).getAllByRole("row");

    expect(
      within(cellUnder(list, rows[1], "Status")).getByText("Approved"),
    ).toBeTruthy();
    const flagged = cellUnder(list, rows[2], "Status");
    expect(within(flagged).getByText("Pending")).toBeTruthy();
    const line = within(flagged).getByText("Flagged");
    expect(line.className).toContain("text-ggc-danger");
    // The row cannot say who set the flag: a system flag after an admin's
    // removal keeps the removal note, so the note is never called the reason.
    expect(
      within(flagged).getByText(
        "Last admin note: Partner says this order was cancelled",
      ),
    ).toBeTruthy();
    expect(within(flagged).queryByText(/^Flagged: /)).toBeNull();
    expect(
      within(cellUnder(list, rows[3], "Status")).getByText("Awaiting details"),
    ).toBeTruthy();

    // A cleared flag's note is not a flag: no red line.
    const cleared = cellUnder(list, rows[4], "Status");
    expect(within(cleared).getByText("Expired")).toBeTruthy();
    expect(within(cleared).queryByText(/Flagged/)).toBeNull();
  });

  it("reads page 1, 25 rows, with no filter", async () => {
    renderPage();
    await table();
    expect(lastListQuery()).toEqual({ page: 1, limit: 25 });
  });

  it("Show on page 1, where the list opens, reads page 1 again at the size picked (#5707)", async () => {
    renderPage();
    await table();
    fireEvent.change(screen.getByRole("combobox", { name: /^Show/ }), {
      target: { value: "10" },
    });
    await waitFor(() =>
      expect(lastListQuery()).toEqual({ page: 1, limit: 10 }),
    );
  });

  it("marks the row open in the side panel, and no other", async () => {
    renderPage();
    const list = await table();
    const rowOf = (id: string) =>
      within(list)
        .getByRole("button", { name: `View transaction ${id}` })
        .closest("tr");
    expect(rowOf(CONVERSION._id)?.getAttribute("aria-current")).toBeNull();
    await openRow(CONVERSION);
    expect(rowOf(CONVERSION._id)?.getAttribute("aria-current")).toBe("true");
    expect(rowOf(FLAGGED._id)?.getAttribute("aria-current")).toBeNull();
  });
});

describe("the two frames", () => {
  it("each counts its own type with the same filters, and filters the list", async () => {
    renderPage();
    await table();
    const conversions = await screen.findByRole("button", {
      name: /Cashback conversions\s*1,834/,
    });

    fireEvent.click(conversions);
    await waitFor(() => expect(lastListQuery()?.type).toBe("conversion"));
    expect(conversions.getAttribute("aria-pressed")).toBe("true");
    expect(
      (screen.getByRole("combobox", { name: "Type" }) as HTMLSelectElement)
        .value,
    ).toBe("conversion");
    // Picking one frame never zeroes the other.
    expect(
      screen.getByRole("button", { name: /Withdrawals\s*205/ }),
    ).toBeTruthy();

    // Pressed again, it clears the type. The list for no type was read
    // already, and the app's client draws that answer without reading again.
    fireEvent.click(conversions);
    await waitFor(() =>
      expect(conversions.getAttribute("aria-pressed")).toBe("false"),
    );
    expect(
      (screen.getByRole("combobox", { name: "Type" }) as HTMLSelectElement)
        .value,
    ).toBe("");
    expect(listCalls().every((query) => query.type !== "withdrawal")).toBe(
      true,
    );
  });

  it("counts with the search, status, range and flagged filters too", async () => {
    renderPage();
    await table();
    fireEvent.change(screen.getByRole("combobox", { name: "Flags" }), {
      target: { value: "true" },
    });
    fireEvent.change(screen.getByRole("combobox", { name: "Status" }), {
      target: { value: "pending" },
    });
    fireEvent.click(screen.getByRole("radio", { name: "30D" }));

    await waitFor(() => {
      const last = countCalls("withdrawal").at(-1);
      expect(last).toEqual({
        page: 1,
        limit: 1,
        type: "withdrawal",
        status: "pending",
        range: "30d",
        flagged: "true",
      });
    });
    expect(countCalls("conversion").at(-1)?.flagged).toBe("true");
  });

  it("given a count that fails > then it says so with the server's words", async () => {
    api.getTransactionList.mockImplementation(
      async (query: AdminV2TransactionsQuery) => {
        if (query.limit === 1) throw apiError(500, "Internal server error");
        return answer(ROWS);
      },
    );
    renderPage();
    expect(await screen.findByText("Could not load the counts")).toBeTruthy();
    expect(screen.getByText("Internal server error")).toBeTruthy();
    // The list itself still shows.
    expect(await table()).toBeTruthy();
  });

  it("given only the withdrawals count fails > then its words, and Try again reads it again", async () => {
    api.getTransactionList.mockImplementation(
      async (query: AdminV2TransactionsQuery) => {
        if (query.limit === 1 && query.type === "withdrawal") {
          throw apiError(503, "Withdrawals are busy");
        }
        return query.limit === 1
          ? answer([], COUNTS[query.type ?? "conversion"])
          : answer(ROWS);
      },
    );
    renderPage();
    expect(await screen.findByText("Could not load the counts")).toBeTruthy();
    expect(screen.getByText("Withdrawals are busy")).toBeTruthy();

    const before = countCalls("withdrawal").length;
    serve(ROWS);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() =>
      expect(countCalls("withdrawal").length).toBeGreaterThan(before),
    );
    expect(
      await screen.findByRole("button", { name: /Withdrawals\s*205/ }),
    ).toBeTruthy();
  });

  it("given a count of one > then one conversion or withdrawal, never 1 conversions", async () => {
    api.getTransactionList.mockImplementation(
      async (query: AdminV2TransactionsQuery) =>
        query.limit === 1
          ? answer([], query.type === "withdrawal" ? 2 : 1)
          : answer(ROWS),
    );
    renderPage();
    expect(
      await screen.findByRole("button", {
        name: /^Cashback conversions\s*1\s*conversion$/,
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /^Withdrawals\s*2\s*withdrawals$/ }),
    ).toBeTruthy();
  });
});

describe("the pager", () => {
  /** 120 matches, on page 2: page 2 still exists at every page size. */
  async function onPageTwo() {
    serve(ROWS, 120);
    renderPage();
    await table();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(lastListQuery()?.page).toBe(2));
  }

  it.each([
    [
      "Status",
      () =>
        fireEvent.change(screen.getByRole("combobox", { name: "Status" }), {
          target: { value: "pending" },
        }),
      { status: "pending" },
    ],
    [
      "Flags",
      () =>
        fireEvent.change(screen.getByRole("combobox", { name: "Flags" }), {
          target: { value: "true" },
        }),
      { flagged: "true" },
    ],
    [
      "Type",
      () =>
        fireEvent.change(screen.getByRole("combobox", { name: "Type" }), {
          target: { value: "withdrawal" },
        }),
      { type: "withdrawal" },
    ],
    [
      "the date range",
      () => fireEvent.click(screen.getByRole("radio", { name: "30D" })),
      { range: "30d" },
    ],
    [
      "the search",
      () =>
        fireEvent.change(
          screen.getByRole("searchbox", { name: "Search transactions" }),
          { target: { value: "Shopee" } },
        ),
      { search: "Shopee" },
    ],
    [
      "the page size",
      () =>
        fireEvent.change(screen.getByRole("combobox", { name: /^Show/ }), {
          target: { value: "50" },
        }),
      { limit: 50 },
    ],
  ] as const)(
    "given page 2 > when %s changes > then it reads page 1",
    async (_what, change, sent) => {
      await onPageTwo();
      change();
      await waitFor(() =>
        expect(lastListQuery()).toMatchObject({ ...sent, page: 1 }),
      );
    },
  );

  it("given a re-read leaves the page past the end > then it steps back to the last page", async () => {
    // Pages 1 to 3 hold 60 matches; by page 3 the list has shrunk to 5.
    api.getTransactionList.mockImplementation(
      async (query: AdminV2TransactionsQuery) =>
        query.limit === 1
          ? answer([], COUNTS[query.type ?? "conversion"])
          : answer(ROWS, (query.page ?? 1) >= 3 ? 5 : 60),
    );
    renderPage();
    await table();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(lastListQuery()?.page).toBe(2));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() =>
      expect(listCalls().some((query) => query.page === 3)).toBe(true),
    );
    // Page 1 was read already: the pager shows it again from that answer.
    await waitFor(() =>
      expect(
        screen.getByText(/^\d+$/, { selector: '[aria-current="page"]' })
          .textContent,
      ).toBe("1"),
    );
  });

  it("marks the list busy while it reads, and not once it has answered", async () => {
    let answerList: () => void = () => {};
    api.getTransactionList.mockImplementation(
      (query: AdminV2TransactionsQuery) =>
        query.limit === 1
          ? Promise.resolve(answer([], COUNTS[query.type ?? "conversion"]))
          : new Promise((resolve) => {
              answerList = () => resolve(answer(ROWS));
            }),
    );
    renderPage();
    const section = screen.getByRole("region", { name: "Transactions" });
    await waitFor(() => expect(section.getAttribute("aria-busy")).toBe("true"));
    answerList();
    await table();
    await waitFor(() =>
      expect(section.getAttribute("aria-busy")).toBe("false"),
    );
  });
});

describe("filters", () => {
  it("searches what the box says, from page 1", async () => {
    renderPage();
    await table();
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search transactions" }),
      { target: { value: `  ${MEMBER_A} ` } },
    );
    await waitFor(() => expect(lastListQuery()?.search).toBe(MEMBER_A));
    expect(lastListQuery()?.page).toBe(1);
  });

  it("sends the date range, the type and the flagged-only filter", async () => {
    renderPage();
    await table();
    fireEvent.click(screen.getByRole("radio", { name: "7D" }));
    await waitFor(() => expect(lastListQuery()?.range).toBe("7d"));

    fireEvent.change(screen.getByRole("combobox", { name: "Type" }), {
      target: { value: "withdrawal" },
    });
    await waitFor(() => expect(lastListQuery()?.type).toBe("withdrawal"));

    fireEvent.change(screen.getByRole("combobox", { name: "Flags" }), {
      target: { value: "true" },
    });
    await waitFor(() => expect(lastListQuery()?.flagged).toBe("true"));
    expect(lastListQuery()).toEqual({
      page: 1,
      limit: 25,
      range: "7d",
      type: "withdrawal",
      flagged: "true",
    });
  });
});

describe("1B One opened, flag a dispute", () => {
  it("opens the side panel with what, member, when, the ID with Copy, the money and status", async () => {
    renderPage();
    const panel = await openRow(CONVERSION);

    expect(
      within(panel).getByRole("heading", { name: "Shopee TH · 64.52 THB" }),
    ).toBeTruthy();
    expect(within(panel).getByText("Approved")).toBeTruthy();
    expect(valueOf(panel, "Type")).toBe("Cashback conversion");
    expect(valueOf(panel, "Transaction ID")).toBe(CONVERSION._id);
    expect(
      within(panel).getByRole("button", {
        name: `Copy transaction ID ${CONVERSION._id}`,
      }),
    ).toBeTruthy();
    expect(valueOf(panel, "When")).toBe("14/10/2026 · 20:41");
    expect(valueOf(panel, "User ID")).toBe(MEMBER_A);
    expect(valueOf(panel, "Commission")).toBe("64.52 THB");
    // The row has no cashback and no order: they wait on the server, never 0.
    expect(valueOf(panel, "Member's cashback")).toBe("Waiting on the server");
    expect(valueOf(panel, "Order")).toBe("Waiting on the server");
    // It says the list row is what lacks them, not the stored record.
    expect(
      within(panel).getByText(
        "The list does not carry the member's cashback or the order yet.",
      ),
    ).toBeTruthy();
    expect(
      within(panel).getByText(
        "Commission is what the partner pays GoGoCash, not the member's cashback.",
      ),
    ).toBeTruthy();
    // Open member goes to this row's member, never to the transaction id.
    const member = within(panel).getByRole("link", { name: "Open member" });
    expect(member.getAttribute("href")).toBe(
      memberLinks(MEMBER_A, null, false).hub,
    );
    expect(member.getAttribute("href")).toContain(MEMBER_A);
  });

  it("given a withdrawal > then its amount, and no commission or order", async () => {
    renderPage();
    const panel = await openRow(WITHDRAWAL);
    expect(valueOf(panel, "Type")).toBe("Withdrawal");
    expect(valueOf(panel, "Withdrawal amount")).toBe("500.00 THB");
    expect(
      within(panel).queryByText("Commission", { selector: "dt" }),
    ).toBeNull();
    expect(within(panel).queryByText("Order", { selector: "dt" })).toBeNull();
  });

  it("flags with the note typed in the reason box, trimmed, and shows the flag", async () => {
    api.setTransactionFlag.mockResolvedValue({
      ...CONVERSION,
      flagged: true,
      admin_flag_reason: "Member says the order was cancelled",
    });
    renderPage();
    const panel = await openRow(CONVERSION);

    const flag = within(panel).getByRole("button", { name: "Flag dispute" });
    // No note, no flag: the server requires one.
    expect((flag as HTMLButtonElement).disabled).toBe(true);
    const box = within(panel).getByRole("textbox", { name: "Reason" });
    expect(box.getAttribute("maxlength")).toBe("500");
    fireEvent.change(box, {
      target: { value: "  Member says the order was cancelled  " },
    });
    expect((flag as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(flag);

    await waitFor(() =>
      expect(api.setTransactionFlag).toHaveBeenCalledWith({
        id: CONVERSION._id,
        type: "conversion",
        flagged: true,
        reason: "Member says the order was cancelled",
      }),
    );
    expect(await within(panel).findByText("Flagged as a dispute")).toBeTruthy();
    expect(
      within(panel).getByText("Member says the order was cancelled"),
    ).toBeTruthy();
    expect(await screen.findByText(/Flagged: Shopee TH/)).toBeTruthy();
    // The list and the frames are read again, and so is the stored record.
    await waitFor(() => expect(listCalls().length).toBeGreaterThan(1));
    expect(
      api.getTransactionRecord.mock.calls.filter(
        ([id]) => id === CONVERSION._id,
      ).length,
    ).toBeGreaterThan(1);
  });

  it("reads the stored record when the panel opens, once, and offers Flag dispute only after it", async () => {
    let answerRecord: () => void = () => {};
    api.getTransactionRecord.mockImplementation(
      (id: string) =>
        new Promise((resolve) => {
          answerRecord = () => resolve(storedRecord(id));
        }),
    );
    renderPage();
    await table();
    fireEvent.click(
      screen.getByRole("button", {
        name: `View transaction ${CONVERSION._id}`,
      }),
    );
    const panel = await screen.findByRole("dialog");
    expect(within(panel).getByText("Loading the flag")).toBeTruthy();
    expect(within(panel).queryByRole("textbox")).toBeNull();
    expect(
      within(panel).queryByRole("button", { name: "Flag dispute" }),
    ).toBeNull();
    answerRecord();
    expect(
      await within(panel).findByRole("textbox", { name: "Reason" }),
    ).toBeTruthy();
    expect(api.getTransactionRecord).toHaveBeenCalledTimes(1);
    expect(api.getTransactionRecord).toHaveBeenCalledWith(CONVERSION._id);
  });

  it("after Flag dispute > while the stored record is read again > then no flag control drawn from the old answer", async () => {
    renderPage();
    const panel = await openRow(CONVERSION);
    let answerRecord: () => void = () => {};
    api.getTransactionRecord.mockImplementation(
      (id: string) =>
        new Promise((resolve) => {
          answerRecord = () => resolve(storedRecord(id));
        }),
    );
    fireEvent.change(within(panel).getByRole("textbox", { name: "Reason" }), {
      target: { value: "Dispute" },
    });
    fireEvent.click(
      within(panel).getByRole("button", { name: "Flag dispute" }),
    );
    expect(await screen.findByText("Flag saved")).toBeTruthy();
    await waitFor(() =>
      expect(api.getTransactionRecord).toHaveBeenCalledTimes(2),
    );
    // The old answer (not flagged) is never drawn while the new one loads.
    expect(within(panel).getByText("Loading the flag")).toBeTruthy();
    expect(within(panel).queryByRole("textbox")).toBeNull();
    expect(
      within(panel).queryByRole("button", { name: "Flag dispute" }),
    ).toBeNull();
    answerRecord();
    expect(await within(panel).findByText("Flagged as a dispute")).toBeTruthy();
  });

  it("given the stored record cannot be read > then the server's words, Try again, and no Flag dispute", async () => {
    api.getTransactionRecord.mockRejectedValue(
      apiError(500, "Internal server error"),
    );
    renderPage();
    const panel = await openRow(CONVERSION);
    expect(
      await within(panel).findByText("Could not load the flag"),
    ).toBeTruthy();
    expect(within(panel).getByText("Internal server error")).toBeTruthy();
    expect(within(panel).queryByRole("textbox")).toBeNull();
    expect(
      within(panel).queryByRole("button", { name: "Flag dispute" }),
    ).toBeNull();
    // Read once: a failed read is not retried behind the admin's back.
    expect(api.getTransactionRecord).toHaveBeenCalledTimes(1);

    api.getTransactionRecord.mockImplementation(storedRecord);
    fireEvent.click(within(panel).getByRole("button", { name: "Try again" }));
    expect(
      await within(panel).findByRole("textbox", { name: "Reason" }),
    ).toBeTruthy();
  });

  it("given an answer that is not this row's record > then no flag control, and Try again reads it again", async () => {
    api.getTransactionRecord.mockResolvedValue({ ...CONVERSION });
    renderPage();
    const panel = await openRow(CONVERSION);
    expect(
      await within(panel).findByText("Could not load the flag"),
    ).toBeTruthy();
    expect(
      within(panel).getByText(
        "The server's answer did not carry this transaction's record.",
      ),
    ).toBeTruthy();
    expect(within(panel).queryByRole("textbox")).toBeNull();

    api.getTransactionRecord.mockImplementation(storedRecord);
    fireEvent.click(within(panel).getByRole("button", { name: "Try again" }));
    expect(
      await within(panel).findByRole("textbox", { name: "Reason" }),
    ).toBeTruthy();
    expect(api.getTransactionRecord).toHaveBeenCalledTimes(2);
  });

  it("counts the note as the server keeps it, without the spaces around it", async () => {
    renderPage();
    const panel = await openRow(CONVERSION);
    fireEvent.change(within(panel).getByRole("textbox", { name: "Reason" }), {
      target: { value: "   Dispute   " },
    });
    expect(
      within(panel).getByText(
        "7 of 500 characters. Kept with the flag and in Platform activity.",
      ),
    ).toBeTruthy();
  });

  it("given a stale list row the system has flagged since > then no Flag dispute, and the system's hold", async () => {
    // The list still shows the row unflagged; the stored record is held.
    serve([{ ...SYSTEM_HELD, flagged: false }]);
    api.getTransactionRecord.mockImplementation(async (id: string) => ({
      ...(await storedRecord(id)),
      flagged: true,
    }));
    api.getPlatformActivity.mockResolvedValue(NO_EVENTS);
    renderPage();
    const panel = await openRow(SYSTEM_HELD);
    expect(
      await within(panel).findByRole("region", { name: "Held by the system" }),
    ).toBeTruthy();
    expect(
      within(panel).queryByRole("button", { name: "Flag dispute" }),
    ).toBeNull();
    expect(
      within(panel).queryByRole("button", { name: "Remove flag" }),
    ).toBeNull();
    expect(within(panel).queryByRole("textbox")).toBeNull();
  });

  it("given a note of only spaces > then Flag stays off", async () => {
    renderPage();
    const panel = await openRow(CONVERSION);
    fireEvent.change(within(panel).getByRole("textbox", { name: "Reason" }), {
      target: { value: "    " },
    });
    expect(
      (
        within(panel).getByRole("button", {
          name: "Flag dispute",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(api.setTransactionFlag).not.toHaveBeenCalled();
  });

  it("given the server refuses > then its words, and the row is not shown as flagged", async () => {
    api.setTransactionFlag.mockRejectedValue(
      apiError(403, "You do not have permission to flag transactions"),
    );
    renderPage();
    const panel = await openRow(CONVERSION);
    fireEvent.change(within(panel).getByRole("textbox", { name: "Reason" }), {
      target: { value: "Dispute" },
    });
    fireEvent.click(
      within(panel).getByRole("button", { name: "Flag dispute" }),
    );

    const alert = await within(panel).findByRole("alert");
    expect(alert.textContent).toBe(
      "Could not save the flag. You do not have permission to flag transactions",
    );
    expect(within(panel).queryByText("Flagged as a dispute")).toBeNull();
    // The note stays in the box for another try.
    expect(
      (
        within(panel).getByRole("textbox", {
          name: "Reason",
        }) as HTMLTextAreaElement
      ).value,
    ).toBe("Dispute");
    // A failed write frees the one-at-a-time guard: the next press sends.
    fireEvent.click(
      within(panel).getByRole("button", { name: "Flag dispute" }),
    );
    await waitFor(() =>
      expect(api.setTransactionFlag).toHaveBeenCalledTimes(2),
    );
  });

  it("given a write on one row fails after another row was opened > then the other row shows no error", async () => {
    let fail: (reason: unknown) => void = () => {};
    api.setTransactionFlag.mockImplementation(
      () =>
        new Promise((_, reject) => {
          fail = reject;
        }),
    );
    renderPage();
    let panel = await openRow(CONVERSION);
    fireEvent.change(within(panel).getByRole("textbox", { name: "Reason" }), {
      target: { value: "Dispute" },
    });
    fireEvent.click(
      within(panel).getByRole("button", { name: "Flag dispute" }),
    );
    await waitFor(() => expect(api.setTransactionFlag).toHaveBeenCalled());

    // The write is still running when the admin opens another row.
    panel = await switchTo(WITHDRAWAL, /^Withdrawal/);
    // The running write is kept: this row's box stays off until it ends.
    expect(
      (
        within(panel).getByRole("textbox", {
          name: "Reason",
        }) as HTMLTextAreaElement
      ).disabled,
    ).toBe(true);
    fail(apiError(403, "You do not have permission to flag transactions"));
    await waitFor(() =>
      expect(
        (
          within(panel).getByRole("button", {
            name: "Flag dispute",
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(true),
    );
    // The write finished (the buttons wait on a new note, not on it).
    await waitFor(() =>
      expect(
        (
          within(panel).getByRole("textbox", {
            name: "Reason",
          }) as HTMLTextAreaElement
        ).disabled,
      ).toBe(false),
    );
    expect(within(panel).queryByRole("alert")).toBeNull();
  });

  it("given a write on one row ends after another row was opened > then the open row stays open", async () => {
    let finish: () => void = () => {};
    api.setTransactionFlag.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () =>
            resolve({ ...CONVERSION, flagged: true, admin_flag_reason: "D" });
        }),
    );
    renderPage();
    const first = await openRow(CONVERSION);
    fireEvent.change(
      await within(first).findByRole("textbox", { name: "Reason" }),
      { target: { value: "D" } },
    );
    fireEvent.click(
      within(first).getByRole("button", { name: "Flag dispute" }),
    );
    await waitFor(() => expect(api.setTransactionFlag).toHaveBeenCalled());
    const panel = await switchTo(WITHDRAWAL, /^Withdrawal/);

    finish();
    expect(await screen.findByText("Flag saved")).toBeTruthy();
    // The finished write never puts its own row back over the one now open.
    expect(screen.getByRole("dialog", { name: /^Withdrawal/ })).toBe(panel);
    expect(screen.queryByRole("dialog", { name: /^Shopee TH/ })).toBeNull();
  });

  it("given a failed write > when the row is closed and opened again > then the old failure is gone", async () => {
    api.setTransactionFlag.mockRejectedValue(
      apiError(403, "You do not have permission to flag transactions"),
    );
    renderPage();
    let panel = await openRow(CONVERSION);
    fireEvent.change(within(panel).getByRole("textbox", { name: "Reason" }), {
      target: { value: "Dispute" },
    });
    fireEvent.click(
      within(panel).getByRole("button", { name: "Flag dispute" }),
    );
    expect(await within(panel).findByRole("alert")).toBeTruthy();

    fireEvent.click(
      within(panel).getByRole("button", { name: "Close transaction" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    panel = await openRow(CONVERSION);
    expect(
      await within(panel).findByRole("textbox", { name: "Reason" }),
    ).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("given an unflagged row with a note > then it is the last admin note, never why the flag went", async () => {
    renderPage();
    const panel = await openRow(NO_MEMBER);
    // A system release clears an admin's flag without touching the note, so
    // the note may be the dispute's own reason.
    expect(
      within(panel).getByText(
        "Last admin note: Checked with the bank: genuine",
      ),
    ).toBeTruthy();
    expect(within(panel).queryByText(/Flag removed earlier/)).toBeNull();
    expect(valueOf(panel, "User ID")).toBe("—");
    expect(
      within(panel).queryByRole("link", { name: "Open member" }),
    ).toBeNull();
  });

  it("closes on Escape and gives focus back to View", async () => {
    renderPage();
    await table();
    const view = screen.getByRole("button", {
      name: `View transaction ${CONVERSION._id}`,
    });
    view.focus();
    fireEvent.click(view);
    const panel = await screen.findByRole("dialog");
    expect(
      within(panel).getByRole("button", { name: "Close transaction" }),
    ).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(view);
  });

  it("given a flagged row open > when an unflagged row opens > then focus never jumps to the flag block, and Escape returns to the second View", async () => {
    renderPage();
    await table();
    const firstView = screen.getByRole("button", {
      name: `View transaction ${FLAGGED._id}`,
    });
    firstView.focus();
    fireEvent.click(firstView);
    await recordRead(await screen.findByRole("dialog"));

    const secondView = screen.getByRole("button", {
      name: `View transaction ${CONVERSION._id}`,
    });
    secondView.focus();
    const panel = await switchTo(CONVERSION, /^Shopee TH/);
    expect(document.activeElement).not.toBe(
      within(panel).getByRole("group", { name: "Flag" }),
    );
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(secondView);
  });

  it("after a write on one row > when another row opens > then focus never jumps to the new row's flag block", async () => {
    api.setTransactionFlag.mockResolvedValue({
      ...CONVERSION,
      flagged: true,
      admin_flag_reason: "Dispute",
    });
    renderPage();
    const first = await openRow(CONVERSION);
    fireEvent.change(within(first).getByRole("textbox", { name: "Reason" }), {
      target: { value: "Dispute" },
    });
    fireEvent.click(
      within(first).getByRole("button", { name: "Flag dispute" }),
    );
    expect(await within(first).findByText("Flagged as a dispute")).toBeTruthy();

    const secondView = screen.getByRole("button", {
      name: `View transaction ${WITHDRAWAL._id}`,
    });
    secondView.focus();
    const panel = await switchTo(WITHDRAWAL, /^Withdrawal/);
    expect(document.activeElement).not.toBe(
      within(panel).getByRole("group", { name: "Flag" }),
    );
  });

  it("given a note typed on one row > when another row opens > then its reason box starts empty", async () => {
    renderPage();
    const first = await openRow(CONVERSION);
    fireEvent.change(within(first).getByRole("textbox", { name: "Reason" }), {
      target: { value: "Member says the order was cancelled" },
    });
    const panel = await switchTo(WITHDRAWAL, /^Withdrawal/);
    expect(
      (
        within(panel).getByRole("textbox", {
          name: "Reason",
        }) as HTMLTextAreaElement
      ).value,
    ).toBe("");
    expect(
      (
        within(panel).getByRole("button", {
          name: "Flag dispute",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  it("sends one flag write at a time: presses while it runs send nothing", async () => {
    let finish: () => void = () => {};
    api.setTransactionFlag.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () =>
            resolve({
              ...CONVERSION,
              flagged: true,
              admin_flag_reason: "Dispute",
            });
        }),
    );
    renderPage();
    const panel = await openRow(CONVERSION);
    fireEvent.change(within(panel).getByRole("textbox", { name: "Reason" }), {
      target: { value: "Dispute" },
    });
    const flag = within(panel).getByRole("button", {
      name: "Flag dispute",
    }) as HTMLButtonElement;
    // Two presses before the page draws again: the second is dropped.
    fireEvent.click(flag);
    fireEvent.click(flag);
    await waitFor(() => expect(flag.disabled).toBe(true));
    expect(
      (
        within(panel).getByRole("textbox", {
          name: "Reason",
        }) as HTMLTextAreaElement
      ).disabled,
    ).toBe(true);
    fireEvent.click(flag);
    expect(api.setTransactionFlag).toHaveBeenCalledTimes(1);

    finish();
    expect(await within(panel).findByText("Flagged as a dispute")).toBeTruthy();
    expect(api.setTransactionFlag).toHaveBeenCalledTimes(1);
  });

  it("after Flag dispute > then focus moves to the flag block, never to the page", async () => {
    api.setTransactionFlag.mockResolvedValue({
      ...CONVERSION,
      flagged: true,
      admin_flag_reason: "Dispute",
    });
    renderPage();
    const panel = await openRow(CONVERSION);
    fireEvent.change(within(panel).getByRole("textbox", { name: "Reason" }), {
      target: { value: "Dispute" },
    });
    const flag = within(panel).getByRole("button", { name: "Flag dispute" });
    flag.focus();
    fireEvent.click(flag);

    expect(await within(panel).findByText("Flagged as a dispute")).toBeTruthy();
    const block = within(panel).getByRole("group", { name: "Flag" });
    await waitFor(() => expect(document.activeElement).toBe(block));
    // A browser focuses a plain div only when it can take focus.
    expect(block.getAttribute("tabindex")).toBe("-1");
  });

  it("given a list row still shown flagged after another admin removed the flag > after Flag dispute > then focus moves to the flag block", async () => {
    // The list was read before the removal; the stored record is unflagged.
    server.writes = [
      { id: FLAGGED._id, flagged: false, reason: "Removed elsewhere" },
    ];
    api.setTransactionFlag.mockResolvedValue({
      ...FLAGGED,
      flagged: true,
      admin_flag_reason: "Again",
    });
    renderPage();
    const panel = await openRow(FLAGGED);
    fireEvent.change(within(panel).getByRole("textbox", { name: "Reason" }), {
      target: { value: "Again" },
    });
    const flag = within(panel).getByRole("button", { name: "Flag dispute" });
    flag.focus();
    fireEvent.click(flag);

    expect(await within(panel).findByText("Flagged as a dispute")).toBeTruthy();
    const block = within(panel).getByRole("group", { name: "Flag" });
    await waitFor(() => expect(document.activeElement).toBe(block));
  });
});

describe("1C Flagged", () => {
  it("shows the note in a red box, with who flagged it and when from Platform activity", async () => {
    renderPage();
    const panel = await openRow(FLAGGED);

    const box = await within(panel).findByRole("region", {
      name: "Flagged as a dispute",
    });
    expect(box.className).toContain("bg-ggc-danger-soft");
    expect(
      within(box).getByText("Partner says this order was cancelled"),
    ).toBeTruthy();
    expect(
      await within(box).findByText("Flagged by krit.s · 20/10/2026 · 10:15"),
    ).toBeTruthy();
    expect(api.getPlatformActivity).toHaveBeenCalledWith({
      action: "transaction.flag",
      entity_id: FLAGGED._id,
      limit: 1,
    });
  });

  it("given Platform activity fails > then the server's words and Try again, and no Remove flag", async () => {
    api.getPlatformActivity.mockRejectedValue(
      apiError(500, "Internal server error"),
    );
    renderPage();
    const panel = await openRow(FLAGGED);
    expect(
      await within(panel).findByText("Could not load who flagged it"),
    ).toBeTruthy();
    expect(within(panel).getByText("Internal server error")).toBeTruthy();
    expect(
      within(panel).getByRole("button", { name: "Try again" }),
    ).toBeTruthy();
    // Who set the flag is unknown, so it is never offered for removal.
    expect(
      within(panel).getByText(
        "Remove flag is off until it is known who flagged it.",
      ),
    ).toBeTruthy();
    expect(
      within(panel).getByText(
        "Last admin note: Partner says this order was cancelled",
      ),
    ).toBeTruthy();
    expect(
      within(panel).queryByRole("button", { name: "Remove flag" }),
    ).toBeNull();
    expect(within(panel).queryByText("Flagged as a dispute")).toBeNull();
    // Read once: the app's client would retry a 500 three times first.
    expect(api.getPlatformActivity).toHaveBeenCalledTimes(1);
  });

  it("given Platform activity has not answered > then no Remove flag yet", async () => {
    api.getPlatformActivity.mockImplementation(() => new Promise(() => {}));
    renderPage();
    const panel = await openRow(FLAGGED);
    expect(within(panel).getByText("Loading who flagged it")).toBeTruthy();
    expect(
      within(panel).queryByRole("button", { name: "Remove flag" }),
    ).toBeNull();
    expect(within(panel).queryByRole("textbox")).toBeNull();
  });

  it("asks before Remove flag, says it releases the hold, and Cancel sends nothing", async () => {
    renderPage();
    const panel = await openRow(FLAGGED);
    const remove = (await within(panel).findByRole("button", {
      name: "Remove flag",
    })) as HTMLButtonElement;
    fireEvent.change(
      within(panel).getByRole("textbox", { name: "Why remove the flag" }),
      { target: { value: "Partner confirmed the order" } },
    );
    fireEvent.click(remove);

    const ask = await screen.findByRole("dialog", { name: "Remove the flag?" });
    expect(ask.textContent).toContain(
      "This releases the hold on the order, so it can count toward the member's withdrawable cashback and quest score again.",
    );
    expect(api.setTransactionFlag).not.toHaveBeenCalled();
    fireEvent.click(within(ask).getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Remove the flag?" }),
      ).toBeNull(),
    );
    expect(api.setTransactionFlag).not.toHaveBeenCalled();
    // The note stays for the next try.
    expect(
      (
        within(panel).getByRole("textbox", {
          name: "Why remove the flag",
        }) as HTMLTextAreaElement
      ).value,
    ).toBe("Partner confirmed the order");
  });

  it("removes an admin's flag only with a note and a yes, and sends flagged false with it", async () => {
    renderPage();
    const panel = await openRow(FLAGGED);
    const remove = (await within(panel).findByRole("button", {
      name: "Remove flag",
    })) as HTMLButtonElement;
    expect(remove.disabled).toBe(true);
    // No Flag dispute form on a flagged row.
    expect(
      within(panel).queryByRole("button", { name: "Flag dispute" }),
    ).toBeNull();

    fireEvent.change(
      within(panel).getByRole("textbox", { name: "Why remove the flag" }),
      { target: { value: " Partner confirmed the order " } },
    );
    // The yes reads the stored record and who flagged it again, then sends.
    const recordReads = api.getTransactionRecord.mock.calls.length;
    const whoReads = api.getPlatformActivity.mock.calls.length;
    const readsAtPut = { record: 0, who: 0 };
    api.setTransactionFlag.mockImplementation(async () => {
      readsAtPut.record = api.getTransactionRecord.mock.calls.length;
      readsAtPut.who = api.getPlatformActivity.mock.calls.length;
      return { success: true };
    });
    remove.focus();
    fireEvent.click(remove);
    await confirmRemove();

    await waitFor(() =>
      expect(api.setTransactionFlag).toHaveBeenCalledWith({
        id: FLAGGED._id,
        type: "conversion",
        flagged: false,
        reason: "Partner confirmed the order",
      }),
    );
    expect(readsAtPut).toEqual({
      record: recordReads + 1,
      who: whoReads + 1,
    });
    expect(api.getTransactionRecord.mock.calls[recordReads]).toEqual([
      FLAGGED._id,
    ]);
    expect(api.getPlatformActivity.mock.calls[whoReads]).toEqual([
      { action: "transaction.flag", entity_id: FLAGGED._id, limit: 1 },
    ]);
    expect(await screen.findByText("Flag removed")).toBeTruthy();
    expect(within(panel).queryByText("Flagged as a dispute")).toBeNull();
    expect(
      screen.queryByRole("dialog", { name: "Remove the flag?" }),
    ).toBeNull();
    expect(
      await within(panel).findByText(
        "Last admin note: Partner confirmed the order",
      ),
    ).toBeTruthy();
    // The pressed button is gone: focus lands on the new block, not the page.
    const block = within(panel).getByRole("group", { name: "Flag" });
    await waitFor(() => expect(document.activeElement).toBe(block));
  });

  it("given the server refuses Remove flag > then its words in the question, and nothing changes", async () => {
    api.setTransactionFlag.mockRejectedValue(
      apiError(400, "flag reason must be at most 500 characters"),
    );
    renderPage();
    const panel = await openRow(FLAGGED);
    fireEvent.change(
      await within(panel).findByRole("textbox", {
        name: "Why remove the flag",
      }),
      { target: { value: "Partner confirmed the order" } },
    );
    fireEvent.click(within(panel).getByRole("button", { name: "Remove flag" }));
    const ask = await confirmRemove();
    expect((await within(ask).findByRole("alert")).textContent).toBe(
      "Could not save the flag. flag reason must be at most 500 characters",
    );
    expect(within(panel).getByText("Flagged as a dispute")).toBeTruthy();
    // Said once: the box behind the question does not repeat it.
    expect(screen.getAllByRole("alert", { hidden: true })).toHaveLength(1);

    // Cancel: the words move under the box, still once.
    fireEvent.click(within(ask).getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Remove the flag?" }),
      ).toBeNull(),
    );
    const alerts = screen.getAllByRole("alert", { hidden: true });
    expect(alerts).toHaveLength(1);
    expect(panel.contains(alerts[0])).toBe(true);

    // Asked again: a fresh question shows no old failure.
    fireEvent.click(within(panel).getByRole("button", { name: "Remove flag" }));
    const again = await screen.findByRole("dialog", {
      name: "Remove the flag?",
    });
    expect(within(again).queryByRole("alert")).toBeNull();
    expect(screen.queryAllByRole("alert", { hidden: true })).toHaveLength(0);
  });

  it("given an admin's flag on a withdrawal > then the question says what Remove flag does to a withdrawal", async () => {
    const disputed: AdminV2TransactionRow = {
      ...WITHDRAWAL,
      flagged: true,
      admin_flag_reason: "Member says the money never arrived",
    };
    serve([disputed]);
    activityFor({
      [disputed._id]: flagEvent(disputed._id, { entity_type: "withdrawal" }),
    });
    renderPage();
    const panel = await openRow(disputed);
    fireEvent.change(
      await within(panel).findByRole("textbox", {
        name: "Why remove the flag",
      }),
      { target: { value: "Bank confirmed the transfer" } },
    );
    fireEvent.click(within(panel).getByRole("button", { name: "Remove flag" }));
    const ask = await screen.findByRole("dialog", { name: "Remove the flag?" });
    expect(ask.textContent).toContain(
      "The withdrawal is no longer marked as disputed.",
    );
    expect(ask.textContent).not.toContain("releases the hold on the order");
  });

  it("while Remove flag is being sent > then the question is busy, and nothing in it can be pressed", async () => {
    api.setTransactionFlag.mockImplementation(() => new Promise(() => {}));
    renderPage();
    const panel = await openRow(FLAGGED);
    fireEvent.change(
      await within(panel).findByRole("textbox", {
        name: "Why remove the flag",
      }),
      { target: { value: "Partner confirmed the order" } },
    );
    fireEvent.click(within(panel).getByRole("button", { name: "Remove flag" }));
    const ask = await confirmRemove();
    await waitFor(() => expect(api.setTransactionFlag).toHaveBeenCalled());
    expect(ask.getAttribute("aria-busy")).toBe("true");
    for (const name of ["Cancel", "Remove flag"]) {
      expect(
        (within(ask).getByRole("button", { name }) as HTMLButtonElement)
          .disabled,
      ).toBe(true);
    }
  });

  it("given a list row shown unflagged while an admin's flag is stored > after Remove flag > then focus moves to the flag block", async () => {
    server.writes = [{ id: CONVERSION._id, flagged: true, reason: "Dispute" }];
    activityFor({ [CONVERSION._id]: flagEvent(CONVERSION._id) });
    renderPage();
    const panel = await openRow(CONVERSION);
    fireEvent.change(
      await within(panel).findByRole("textbox", {
        name: "Why remove the flag",
      }),
      { target: { value: "Partner confirmed the order" } },
    );
    fireEvent.click(within(panel).getByRole("button", { name: "Remove flag" }));
    await confirmRemove();
    expect(
      await within(panel).findByRole("textbox", { name: "Reason" }),
    ).toBeTruthy();
    const block = within(panel).getByRole("group", { name: "Flag" });
    await waitFor(() => expect(document.activeElement).toBe(block));
  });

  it("given an admin's flag open > when the system flags the row before the yes > then nothing is sent, the flag is read again, and a second yes sends", async () => {
    renderPage();
    const panel = await openRow(FLAGGED);
    expect(await within(panel).findByText("Flagged as a dispute")).toBeTruthy();
    // While the panel is open the ingest guard flags the row: its reason
    // lands on the record, with no Platform activity event.
    server.systemReasons = { [FLAGGED._id]: "amount_out_of_range" };
    fireEvent.change(
      within(panel).getByRole("textbox", { name: "Why remove the flag" }),
      { target: { value: "Partner confirmed the order" } },
    );
    fireEvent.click(within(panel).getByRole("button", { name: "Remove flag" }));
    await confirmRemove();

    expect((await within(panel).findByRole("alert")).textContent).toBe(
      CHANGED_WORDS,
    );
    expect(api.setTransactionFlag).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("dialog", { name: "Remove the flag?" }),
    ).toBeNull();
    // Drawn as stored now: the reason the record carries, said before the
    // admin decides again.
    const box = within(panel).getByRole("region", {
      name: "Flagged as a dispute",
    });
    expect(
      within(box).getByText(keptReasonLine("amount_out_of_range")),
    ).toBeTruthy();
    const block = within(panel).getByRole("group", { name: "Flag" });
    await waitFor(() => expect(document.activeElement).toBe(block));

    fireEvent.change(
      within(panel).getByRole("textbox", { name: "Why remove the flag" }),
      { target: { value: "Partner confirmed the order" } },
    );
    fireEvent.click(within(panel).getByRole("button", { name: "Remove flag" }));
    await confirmRemove();
    await waitFor(() =>
      expect(api.setTransactionFlag).toHaveBeenCalledWith({
        id: FLAGGED._id,
        type: "conversion",
        flagged: false,
        reason: "Partner confirmed the order",
      }),
    );
  });

  it("given an admin's flag open > when the system holds it for review before the yes > then nothing is sent, and Held by the system says why", async () => {
    renderPage();
    const panel = await openRow(FLAGGED);
    expect(await within(panel).findByText("Flagged as a dispute")).toBeTruthy();
    storeStatus(FLAGGED._id, "quarantined");
    fireEvent.change(
      within(panel).getByRole("textbox", { name: "Why remove the flag" }),
      { target: { value: "Partner confirmed the order" } },
    );
    fireEvent.click(within(panel).getByRole("button", { name: "Remove flag" }));
    await confirmRemove();

    expect(
      await within(panel).findByRole("region", { name: "Held by the system" }),
    ).toBeTruthy();
    expect(within(panel).getByRole("alert").textContent).toBe(CHANGED_WORDS);
    expect(api.setTransactionFlag).not.toHaveBeenCalled();
    expect(
      within(panel).queryByRole("button", { name: "Remove flag" }),
    ).toBeNull();
  });

  it("given an admin's flag open > when another admin removes it before the yes > then nothing is sent", async () => {
    renderPage();
    const panel = await openRow(FLAGGED);
    expect(await within(panel).findByText("Flagged as a dispute")).toBeTruthy();
    activityFor({
      [FLAGGED._id]: flagEvent(FLAGGED._id, { metadata: { flagged: false } }),
    });
    server.writes = [{ id: FLAGGED._id, flagged: false, reason: "Done" }];
    fireEvent.change(
      within(panel).getByRole("textbox", { name: "Why remove the flag" }),
      { target: { value: "Partner confirmed the order" } },
    );
    fireEvent.click(within(panel).getByRole("button", { name: "Remove flag" }));
    await confirmRemove();

    // Not flagged any more: 1B, with the reason nothing was sent.
    expect(
      await within(panel).findByRole("textbox", { name: "Reason" }),
    ).toBeTruthy();
    expect(within(panel).getByRole("alert").textContent).toBe(CHANGED_WORDS);
    expect(api.setTransactionFlag).not.toHaveBeenCalled();
  });

  it("given the second look cannot be read > then the server's words in the question, and nothing is sent", async () => {
    renderPage();
    const panel = await openRow(FLAGGED);
    expect(await within(panel).findByText("Flagged as a dispute")).toBeTruthy();
    api.getTransactionRecord.mockRejectedValue(
      apiError(500, "Internal server error"),
    );
    fireEvent.change(
      within(panel).getByRole("textbox", { name: "Why remove the flag" }),
      { target: { value: "Partner confirmed the order" } },
    );
    fireEvent.click(within(panel).getByRole("button", { name: "Remove flag" }));
    const ask = await confirmRemove();
    expect((await within(ask).findByRole("alert")).textContent).toBe(
      "Could not save the flag. Internal server error",
    );
    expect(api.setTransactionFlag).not.toHaveBeenCalled();
  });

  it("given Remove flag and then Flag dispute on one row > then the new flag is this admin's, read fresh, never the cached removal", async () => {
    renderPage();
    const panel = await openRow(FLAGGED);
    expect(
      await within(panel).findByText("Flagged by krit.s · 20/10/2026 · 10:15"),
    ).toBeTruthy();

    // Remove flag: once it is saved, the newest event is the removal.
    api.setTransactionFlag.mockImplementationOnce(async () => {
      activityFor({
        [FLAGGED._id]: flagEvent(FLAGGED._id, {
          _id: "act-2",
          actor_label: "nok.p",
          occurred_at: "2026-10-25T03:00:00.000Z",
          metadata: { flagged: false },
        }),
      });
      return { success: true };
    });
    fireEvent.change(
      within(panel).getByRole("textbox", { name: "Why remove the flag" }),
      { target: { value: "Partner confirmed the order" } },
    );
    fireEvent.click(within(panel).getByRole("button", { name: "Remove flag" }));
    await confirmRemove();
    expect(await screen.findByText("Flag removed")).toBeTruthy();
    const reason = await within(panel).findByRole("textbox", {
      name: "Reason",
    });

    // Flag dispute again: the newest event is now this admin's.
    activityFor({
      [FLAGGED._id]: flagEvent(FLAGGED._id, {
        _id: "act-3",
        actor_label: "mai.b",
        occurred_at: "2026-11-02T05:00:00.000Z",
      }),
    });
    fireEvent.change(reason, { target: { value: "Member disputes it again" } });
    fireEvent.click(
      within(panel).getByRole("button", { name: "Flag dispute" }),
    );
    expect(
      await within(panel).findByText("Flagged by mai.b · 02/11/2026 · 12:00"),
    ).toBeTruthy();
    expect(within(panel).queryByText("Held by the system")).toBeNull();
    expect(
      within(panel).getByRole("button", { name: "Remove flag" }),
    ).toBeTruthy();
  });

  it("given an admin's flag read earlier > when another admin removed it and the system flagged it again > then no Remove flag", async () => {
    renderPage();
    let panel = await openRow(FLAGGED);
    expect(
      await within(panel).findByText("Flagged by krit.s · 20/10/2026 · 10:15"),
    ).toBeTruthy();
    fireEvent.click(
      within(panel).getByRole("button", { name: "Close transaction" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    // Elsewhere: nok.p removes the flag, then the system flags the row again.
    activityFor({
      [FLAGGED._id]: flagEvent(FLAGGED._id, {
        _id: "act-2",
        actor_label: "nok.p",
        occurred_at: "2026-10-25T03:00:00.000Z",
        metadata: { flagged: false },
      }),
    });
    panel = await openRow(FLAGGED);
    expect(
      await within(panel).findByRole("region", { name: "Held by the system" }),
    ).toBeTruthy();
    expect(within(panel).queryByText(/Flagged by krit\.s/)).toBeNull();
    expect(
      within(panel).queryByRole("button", { name: "Remove flag" }),
    ).toBeNull();
  });

  it("names each row's own flagger", async () => {
    const second: AdminV2TransactionRow = {
      ...FLAGGED,
      _id: "665f0c0ffee0000000000c04",
      offer_name: "Grab TH",
      admin_flag_reason: "Member was charged twice",
    };
    serve([FLAGGED, second]);
    activityFor({
      [FLAGGED._id]: flagEvent(FLAGGED._id),
      [second._id]: flagEvent(second._id, {
        actor_label: "ploy.k",
        occurred_at: "2026-10-21T04:00:00.000Z",
      }),
    });
    renderPage();
    let panel = await openRow(FLAGGED);
    expect(
      await within(panel).findByText("Flagged by krit.s · 20/10/2026 · 10:15"),
    ).toBeTruthy();
    fireEvent.change(
      within(panel).getByRole("textbox", { name: "Why remove the flag" }),
      { target: { value: "Note for the first row" } },
    );
    fireEvent.click(
      screen.getByRole("button", { name: `View transaction ${second._id}` }),
    );
    panel = await screen.findByRole("dialog", { name: /^Grab TH/ });
    expect(
      await within(panel).findByText("Flagged by ploy.k · 21/10/2026 · 11:00"),
    ).toBeTruthy();
    expect(within(panel).queryByText(/krit\.s/)).toBeNull();
    // The first row's note never carries over into this row's box.
    const box = () =>
      within(panel).getByRole("textbox", {
        name: "Why remove the flag",
      }) as HTMLTextAreaElement;
    expect(box().value).toBe("");

    // Back to the first row: who flagged it is read again, never drawn from
    // the earlier answer, and the second row's note stays with that row.
    fireEvent.change(box(), { target: { value: "Note for the second row" } });
    fireEvent.click(
      screen.getByRole("button", { name: `View transaction ${FLAGGED._id}` }),
    );
    panel = await screen.findByRole("dialog", { name: /^Lazada TH/ });
    expect(
      await within(panel).findByText("Flagged by krit.s · 20/10/2026 · 10:15"),
    ).toBeTruthy();
    expect(box().value).toBe("");
    expect(
      api.getPlatformActivity.mock.calls.filter(
        ([query]) =>
          (query as { entity_id?: string }).entity_id === FLAGGED._id,
      ),
    ).toHaveLength(2);
  });
});

describe("1C Flagged: where the flag came from", () => {
  it("given a conversion the system holds for review > then Held by the system, a link to Held conversions, and no Remove flag", async () => {
    serve([SYSTEM_HELD]);
    api.getPlatformActivity.mockResolvedValue(NO_EVENTS);
    renderPage();
    const list = await table();
    expect(within(list).getByText("Flagged")).toBeTruthy();
    const panel = await openRow(SYSTEM_HELD);

    const box = await within(panel).findByRole("region", {
      name: "Held by the system",
    });
    expect(box.textContent).toContain(
      "The system holds this conversion for review, for example after a failed integrity check. Review and release it on Held conversions, which checks it first.",
    );
    expect(
      within(panel)
        .getByRole("link", { name: "Open Held conversions" })
        .getAttribute("href"),
    ).toBe("/conversion/held");
    expect(within(panel).queryByText("Flagged as a dispute")).toBeNull();
    expect(
      within(panel).queryByRole("button", { name: "Remove flag" }),
    ).toBeNull();
    expect(within(panel).queryByRole("textbox")).toBeNull();
    expect(api.setTransactionFlag).not.toHaveBeenCalled();
  });

  it("given the newest flag event removed the flag and the row is flagged again > then a system hold, and the old note only as the last admin note", async () => {
    // No system reason on the record: only Platform activity says it.
    const reflagged: AdminV2TransactionRow = {
      ...SYSTEM_HELD,
      status: "pending",
      admin_flag_reason: "Checked with partner: order is fine",
    };
    server.systemReasons = {};
    serve([reflagged]);
    activityFor({
      [reflagged._id]: flagEvent(reflagged._id, {
        summary: "Unflagged conversion with an admin note",
        metadata: { flagged: false },
      }),
    });
    renderPage();
    const panel = await openRow(reflagged);
    const box = await within(panel).findByRole("region", {
      name: "Held by the system",
    });
    expect(
      within(box).getByText(
        "Last admin note: Checked with partner: order is fine",
      ),
    ).toBeTruthy();
    expect(within(panel).queryByText("Flagged as a dispute")).toBeNull();
    expect(
      within(panel).queryByText("Checked with partner: order is fine"),
    ).toBeNull();
    expect(
      within(panel).queryByRole("button", { name: "Remove flag" }),
    ).toBeNull();
  });

  it("given a conversion the system flagged but does not hold for review > then its stored reason, no promise that it clears, and no link to Held conversions, which does not list it", async () => {
    const soft: AdminV2TransactionRow = {
      ...SYSTEM_HELD,
      status: "approved",
    };
    server.systemReasons = { [soft._id]: "missing_merchant_id" };
    serve([soft]);
    api.getPlatformActivity.mockResolvedValue(NO_EVENTS);
    renderPage();
    const panel = await openRow(soft);
    const box = await within(panel).findByRole("region", {
      name: "Held by the system",
    });
    expect(box.textContent).toContain(
      "The system flagged this conversion, for example when a partner's postback failed a check. It is not released from this page.",
    );
    expect(
      within(box).getByText("Reason stored on the record: missing_merchant_id"),
    ).toBeTruthy();
    // Nothing on the record says the system will clear it.
    expect(box.textContent).not.toContain("clear");
    expect(box.textContent).not.toContain("Held conversions");
    expect(
      within(panel).queryByRole("link", { name: "Open Held conversions" }),
    ).toBeNull();
    expect(
      within(panel).queryByRole("button", { name: "Remove flag" }),
    ).toBeNull();
  });

  it("given a conversion whose system hold was released, its reason kept for the record > when an admin flags a dispute > then the admin's flag, which Remove flag takes off, never Held by the system", async () => {
    // Review round 3, P1: the reviewed release, the claim attach and the
    // SEC-9 and receipt lifts all keep `flag_reason` and clear `flagged`.
    const released: AdminV2TransactionRow = {
      ...CONVERSION,
      _id: "665f0c0ffee0000000000c09",
      offer_name: "Released TH",
    };
    serve([released]);
    server.systemReasons = { [released._id]: "missing_merchant_id" };
    api.setTransactionFlag.mockResolvedValue({ success: true });
    activityFor({});
    renderPage();
    const panel = await openRow(released);
    fireEvent.change(within(panel).getByRole("textbox", { name: "Reason" }), {
      target: { value: "Member disputes" },
    });
    activityFor({ [released._id]: flagEvent(released._id) });
    fireEvent.click(
      within(panel).getByRole("button", { name: "Flag dispute" }),
    );

    const box = await within(panel).findByRole("region", {
      name: "Flagged as a dispute",
    });
    expect(within(box).getByText("Member disputes")).toBeTruthy();
    expect(
      within(box).getByText("Flagged by krit.s · 20/10/2026 · 10:15"),
    ).toBeTruthy();
    expect(
      within(box).getByText(keptReasonLine("missing_merchant_id")),
    ).toBeTruthy();
    expect(within(panel).queryByText("Held by the system")).toBeNull();
    expect(within(panel).queryByText(/Its own checks/)).toBeNull();
    expect(within(panel).queryByText(/Remove flag is off/)).toBeNull();

    fireEvent.change(
      within(panel).getByRole("textbox", { name: "Why remove the flag" }),
      { target: { value: "Partner confirmed the order" } },
    );
    fireEvent.click(within(panel).getByRole("button", { name: "Remove flag" }));
    await confirmRemove();
    await waitFor(() =>
      expect(api.setTransactionFlag).toHaveBeenLastCalledWith({
        id: released._id,
        type: "conversion",
        flagged: false,
        reason: "Partner confirmed the order",
      }),
    );
  });

  it("given an admin's flag on a record that keeps a system reason but is not held > then the admin's flag and Remove flag, and both the box and the question say the page cannot tell whether that flag is still on", async () => {
    // A released hold's reason, or one the system wrote after the admin's
    // flag: the record alone cannot tell them apart until #5305.
    const both: AdminV2TransactionRow = { ...FLAGGED, status: "approved" };
    server.systemReasons = { [both._id]: "amount_out_of_range" };
    serve([both]);
    renderPage();
    const panel = await openRow(both);
    const box = await within(panel).findByRole("region", {
      name: "Flagged as a dispute",
    });
    expect(
      within(box).getByText("Flagged by krit.s · 20/10/2026 · 10:15"),
    ).toBeTruthy();
    expect(
      within(box).getByText(keptReasonLine("amount_out_of_range")),
    ).toBeTruthy();
    expect(within(panel).queryByText("Held by the system")).toBeNull();

    fireEvent.change(
      within(panel).getByRole("textbox", { name: "Why remove the flag" }),
      { target: { value: "Partner confirmed the order" } },
    );
    fireEvent.click(within(panel).getByRole("button", { name: "Remove flag" }));
    const ask = await screen.findByRole("dialog", { name: "Remove the flag?" });
    expect(ask.textContent).toContain(
      "This releases the hold on the order, so it can count toward the member's withdrawable cashback and quest score again.",
    );
    expect(ask.textContent).toContain(
      "If the system's flag (amount_out_of_range) is still on, this clears it too.",
    );
  });

  it("given an admin's flag on a conversion held until it is priced in US dollars > then the system's hold, and no Remove flag", async () => {
    const fx: AdminV2TransactionRow = { ...FLAGGED, status: "pending" };
    server.systemReasons = { [fx._id]: "ingest_fx_pending" };
    server.stored = { [fx._id]: { ingest_fx_pending: true } };
    serve([fx]);
    renderPage();
    const panel = await openRow(fx);
    const box = await within(panel).findByRole("region", {
      name: "Held by the system",
    });
    expect(box.textContent).toContain(
      "The system holds this conversion until it can price it in US dollars. It is not released from this page.",
    );
    expect(
      await within(box).findByText(
        "An admin also flagged it: krit.s · 20/10/2026 · 10:15. Remove flag is off here, because it would clear the system's hold too.",
      ),
    ).toBeTruthy();
    expect(
      within(box).getByText("Reason stored on the record: ingest_fx_pending"),
    ).toBeTruthy();
    expect(
      within(panel).queryByRole("link", { name: "Open Held conversions" }),
    ).toBeNull();
    expect(
      within(panel).queryByRole("button", { name: "Remove flag" }),
    ).toBeNull();
    expect(within(panel).queryByRole("textbox")).toBeNull();
  });

  it("given an admin's flag on a conversion the system holds for review > then the system's hold, and no Remove flag", async () => {
    const held: AdminV2TransactionRow = { ...FLAGGED, status: "quarantined" };
    serve([held]);
    renderPage();
    const panel = await openRow(held);
    expect(
      await within(panel).findByRole("region", { name: "Held by the system" }),
    ).toBeTruthy();
    expect(
      await within(panel).findByRole("link", { name: "Open Held conversions" }),
    ).toBeTruthy();
    expect(
      within(panel).queryByRole("button", { name: "Remove flag" }),
    ).toBeNull();
  });

  it("given a withdrawal the system flagged > then Held by the system, and no Held conversions link", async () => {
    const held: AdminV2TransactionRow = {
      ...WITHDRAWAL,
      status: "approved",
      currency: "USDT",
      amount: 25,
      flagged: true,
    };
    server.systemReasons = {
      [held._id]: "chain_record_failed_after_external_submission",
    };
    serve([held]);
    api.getPlatformActivity.mockResolvedValue(NO_EVENTS);
    renderPage();
    const panel = await openRow(held);
    const box = await within(panel).findByRole("region", {
      name: "Held by the system",
    });
    expect(box.textContent).toContain(
      "The system flagged this withdrawal, for example when its on-chain record failed. It is not released from this page.",
    );
    expect(
      within(box).getByText(
        "Reason stored on the record: chain_record_failed_after_external_submission",
      ),
    ).toBeTruthy();
    expect(
      within(panel).queryByRole("link", { name: "Open Held conversions" }),
    ).toBeNull();
    expect(
      within(panel).queryByRole("button", { name: "Remove flag" }),
    ).toBeNull();
  });

  it("given an admin limited to one country and no flag event > then it says the scope hides who flagged it, and no Remove flag", async () => {
    perms.countrySet = ["TH"];
    api.getPlatformActivity.mockResolvedValue(NO_EVENTS);
    renderPage();
    const panel = await openRow(FLAGGED);
    expect(
      await within(panel).findByText(
        "Who flagged it is not shown for your country scope, so Remove flag is off here. An HQ admin can check it in Platform activity and remove it.",
      ),
    ).toBeTruthy();
    expect(
      within(panel).getByText(
        "Last admin note: Partner says this order was cancelled",
      ),
    ).toBeTruthy();
    expect(within(panel).queryByText(/not in Platform activity/)).toBeNull();
    expect(within(panel).queryByText("Held by the system")).toBeNull();
    expect(
      within(panel).queryByRole("button", { name: "Remove flag" }),
    ).toBeNull();
  });

  it("given an admin limited to one country and a system reason on the record > then Held by the system, which the record says", async () => {
    perms.countrySet = ["TH"];
    api.getPlatformActivity.mockResolvedValue(NO_EVENTS);
    serve([SYSTEM_HELD]);
    renderPage();
    const panel = await openRow(SYSTEM_HELD);
    expect(
      await within(panel).findByRole("region", { name: "Held by the system" }),
    ).toBeTruthy();
    expect(within(panel).queryByText(/country scope/)).toBeNull();
  });

  it("given an admin limited to one country and an admin's flag event > then who flagged it and Remove flag", async () => {
    perms.countrySet = ["TH"];
    renderPage();
    const panel = await openRow(FLAGGED);
    expect(
      await within(panel).findByText("Flagged by krit.s · 20/10/2026 · 10:15"),
    ).toBeTruthy();
    expect(
      within(panel).getByRole("button", { name: "Remove flag" }),
    ).toBeTruthy();
  });

  it("given a flagged row with no note stored > then it says so", async () => {
    serve([{ ...FLAGGED, admin_flag_reason: undefined }]);
    renderPage();
    const list = await table();
    expect(within(list).getByText("Flagged")).toBeTruthy();
    const panel = await openRow(FLAGGED);
    expect(
      await within(panel).findByText("No note stored with this flag."),
    ).toBeTruthy();
  });
});

describe("1D Loading", () => {
  it("draws the list and the frames in grey until the server answers", async () => {
    api.getTransactionList.mockImplementation(() => new Promise(() => {}));
    renderPage();
    expect(await screen.findByText("Loading transactions")).toBeTruthy();
    expect(screen.getByText("Loading the counts")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });
});

describe("1E No match", () => {
  it("given filters that match nothing > then it says so and Clear filters resets every filter", async () => {
    renderPage();
    await table();
    serve([]);
    const search = screen.getByRole("searchbox", {
      name: "Search transactions",
    }) as HTMLInputElement;
    fireEvent.change(search, { target: { value: "No such shop" } });
    await waitFor(() => expect(lastListQuery()?.search).toBe("No such shop"));
    fireEvent.change(screen.getByRole("combobox", { name: "Flags" }), {
      target: { value: "true" },
    });
    fireEvent.click(screen.getByRole("radio", { name: "90D" }));
    await waitFor(() =>
      expect(lastListQuery()).toEqual({
        page: 1,
        limit: 25,
        search: "No such shop",
        range: "90d",
        flagged: "true",
      }),
    );

    expect(
      await screen.findByText("No transactions match these filters"),
    ).toBeTruthy();
    serve(ROWS);
    const before = listCalls().length;
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    // The list with no filter was read first, so its answer is drawn again.
    expect(await table()).toBeTruthy();
    // The typed search goes too, or it would come back once typing settles.
    expect(search.value).toBe("");
    expect(
      (screen.getByRole("combobox", { name: "Flags" }) as HTMLSelectElement)
        .value,
    ).toBe("");
    expect(
      screen.getByRole("radio", { name: "All" }).getAttribute("aria-checked"),
    ).toBe("true");
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(
      listCalls()
        .slice(before)
        .every((query) => !query.search),
    ).toBe(true);
    expect(
      screen.queryByText("No transactions match these filters"),
    ).toBeNull();
  });

  // The list keeps the last answer while the next loads. A size picked while
  // filtered means the unfiltered list at that size was never read, so after
  // Clear filters the last answer is the filtered, empty one: not this list's
  // (#5812 review r3, M1).
  it("given Clear filters after a size picked while filtered > then loading while the unfiltered read is out, never No transactions yet (#5812 review r3, M1)", async () => {
    let unfiltered: (value: AdminV2TransactionsResponse) => void = () => {};
    api.getTransactionList.mockImplementation(
      (query: AdminV2TransactionsQuery) => {
        if (query.limit === 1) {
          return Promise.resolve(
            answer([], COUNTS[query.type ?? "conversion"]),
          );
        }
        if (query.flagged) return Promise.resolve(answer([]));
        if (!query.type && query.limit === 50) {
          return new Promise<AdminV2TransactionsResponse>((resolve) => {
            unfiltered = resolve;
          });
        }
        return Promise.resolve(answer(ROWS, 80));
      },
    );
    renderPage();
    await table();
    fireEvent.change(screen.getByRole("combobox", { name: "Type" }), {
      target: { value: "withdrawal" },
    });
    await waitFor(() => expect(lastListQuery()?.type).toBe("withdrawal"));
    await table();
    fireEvent.change(
      within(screen.getByRole("navigation", { name: /pages$/ })).getByLabelText(
        "Show",
      ),
      { target: { value: "50" } },
    );
    await waitFor(() =>
      expect(lastListQuery()).toMatchObject({ type: "withdrawal", limit: 50 }),
    );
    fireEvent.change(screen.getByRole("combobox", { name: "Flags" }), {
      target: { value: "true" },
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "Clear filters" }),
    );
    await waitFor(() =>
      expect(lastListQuery()).toEqual({ page: 1, limit: 50 }),
    );
    expect(screen.queryByText("No transactions yet")).toBeNull();
    expect(
      screen.queryByText("No transactions match these filters"),
    ).toBeNull();
    expect(screen.getByText("Loading transactions")).toBeTruthy();
    expect(document.activeElement).not.toBe(document.body);
    await act(async () => unfiltered(answer(ROWS, 80)));
    expect(await table()).toBeTruthy();
  });

  it("given no transaction at all > then no Clear filters", async () => {
    serve([]);
    renderPage();
    expect(await screen.findByText("No transactions yet")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull();
  });
});

describe("1F Could not load", () => {
  it("shows the server's words and Try again reads again", async () => {
    api.getTransactionList.mockRejectedValue(
      apiError(500, "Internal server error"),
    );
    renderPage();
    expect(await screen.findByText("Could not load transactions")).toBeTruthy();
    expect(screen.getAllByText("Internal server error").length).toBeGreaterThan(
      0,
    );

    serve(ROWS);
    const before = listCalls().length;
    const section = screen.getByRole("region", { name: "Transactions" });
    fireEvent.click(within(section).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(listCalls().length).toBeGreaterThan(before));
    expect(await table()).toBeTruthy();
  });
});

describe("Export", () => {
  it("sends the list's filters and saves the file with a byte-order mark", async () => {
    renderPage();
    await table();
    fireEvent.click(screen.getByRole("radio", { name: "7D" }));
    await waitFor(() => expect(lastListQuery()?.range).toBe("7d"));
    const exportButton = screen.getByRole("button", {
      name: "Export",
    }) as HTMLButtonElement;
    await waitFor(() => expect(exportButton.disabled).toBe(false));
    fireEvent.click(exportButton);

    await waitFor(() =>
      expect(api.exportTransactionsCsv).toHaveBeenCalledWith({ range: "7d" }),
    );
    await waitFor(() => expect(api.downloadCsv).toHaveBeenCalled());
    const [name, csv] = api.downloadCsv.mock.calls[0] as [string, string];
    expect(name).toMatch(/^transactions-\d{4}-\d{2}-\d{2}\.csv$/);
    expect(csv.startsWith("\uFEFF_id,type")).toBe(true);
    expect(await screen.findByText("Export done")).toBeTruthy();
  });

  it("given new filters still loading > then Export waits and the note never quotes the old count", async () => {
    serve(ROWS, 85857);
    renderPage();
    await table();
    await screen.findByText(/Export holds only the newest 100 of 85,857/);

    // The next list read never answers: the old rows stay as placeholders.
    api.getTransactionList.mockImplementation(() => new Promise(() => {}));
    fireEvent.click(screen.getByRole("radio", { name: "7D" }));
    await waitFor(() => expect(lastListQuery()?.range).toBe("7d"));

    const exportButton = screen.getByRole("button", {
      name: "Export",
    }) as HTMLButtonElement;
    await waitFor(() => expect(exportButton.disabled).toBe(true));
    expect(screen.queryByText(/Export holds only/)).toBeNull();
    fireEvent.click(exportButton);
    expect(api.exportTransactionsCsv).not.toHaveBeenCalled();
  });

  it("given more than 100 matching rows > then it says the file holds only the newest 100", async () => {
    serve(ROWS, 85857);
    renderPage();
    await table();
    expect(
      await screen.findByText(
        "Export holds only the newest 100 of 85,857 matching rows. Narrow the filters to get the rest.",
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Export" }));
    expect(
      await screen.findByText(/The newest 100 of 85,857 matching rows/),
    ).toBeTruthy();
  });

  it("runs one export at a time: Export is off while one runs", async () => {
    let finish: () => void = () => {};
    api.exportTransactionsCsv.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () => resolve("_id,type\n");
        }),
    );
    renderPage();
    await table();
    const exportButton = screen.getByRole("button", {
      name: "Export",
    }) as HTMLButtonElement;
    await waitFor(() => expect(exportButton.disabled).toBe(false));
    fireEvent.click(exportButton);
    await waitFor(() => expect(exportButton.disabled).toBe(true));
    fireEvent.click(exportButton);
    expect(api.exportTransactionsCsv).toHaveBeenCalledTimes(1);

    finish();
    await waitFor(() => expect(exportButton.disabled).toBe(false));
    expect(api.downloadCsv).toHaveBeenCalledTimes(1);
  });

  it("given 100 rows or fewer > then no note", async () => {
    renderPage();
    await table();
    expect(screen.queryByText(/Export holds only/)).toBeNull();
  });

  it("given the export fails > then the server's words", async () => {
    api.exportTransactionsCsv.mockRejectedValue(
      apiError(403, "Forbidden resource"),
    );
    renderPage();
    await table();
    fireEvent.click(screen.getByRole("button", { name: "Export" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Could not export. Forbidden resource",
    );
    expect(api.downloadCsv).not.toHaveBeenCalled();
  });
});

describe("permissions", () => {
  it("a viewer (analyst@gogocash.co) sees the page with no Export, Flag or Remove flag", async () => {
    perms.apiRole = "viewer";
    perms.role = "viewer";
    renderPage();
    await table();
    expect(screen.queryByRole("button", { name: "Export" })).toBeNull();

    let panel = await openRow(CONVERSION);
    expect(
      within(panel).queryByRole("button", { name: "Flag dispute" }),
    ).toBeNull();
    expect(within(panel).queryByRole("textbox")).toBeNull();
    expect(
      within(panel).getByText(
        "Only an approver with conversion rights can flag a transaction.",
      ),
    ).toBeTruthy();

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    panel = await openRow(FLAGGED);
    expect(await within(panel).findByText("Flagged as a dispute")).toBeTruthy();
    expect(
      within(panel).queryByRole("button", { name: "Remove flag" }),
    ).toBeNull();
    expect(within(panel).queryByRole("textbox")).toBeNull();
  });

  it("support exports but cannot flag", async () => {
    perms.apiRole = "support";
    perms.role = "support";
    renderPage();
    await table();
    expect(screen.getByRole("button", { name: "Export" })).toBeTruthy();
    const panel = await openRow(CONVERSION);
    expect(
      within(panel).queryByRole("button", { name: "Flag dispute" }),
    ).toBeNull();
  });

  it("an approver without conversion:manage cannot flag", async () => {
    perms.apiRole = "approver";
    perms.role = "admin";
    perms.grants = (permission) => permission !== "conversion:manage";
    renderPage();
    const panel = await openRow(CONVERSION);
    expect(
      within(panel).queryByRole("button", { name: "Flag dispute" }),
    ).toBeNull();
  });

  it("a server refusal of the list shows its words", async () => {
    api.getTransactionList.mockRejectedValue(
      apiError(403, "You do not have permission to view transactions"),
    );
    renderPage();
    expect(await screen.findByText("Could not load transactions")).toBeTruthy();
    expect(
      screen.getAllByText("You do not have permission to view transactions")
        .length,
    ).toBeGreaterThan(0);
  });

  it("a viewer never sees the export note, even past 100 matching rows", async () => {
    perms.apiRole = "viewer";
    perms.role = "viewer";
    serve(ROWS, 85857);
    renderPage();
    await table();
    await waitFor(() =>
      expect(
        screen
          .getByRole("region", { name: "Transactions" })
          .getAttribute("aria-busy"),
      ).toBe("false"),
    );
    expect(screen.queryByText(/Export holds only/)).toBeNull();
  });

  it("reads the list again when the admin's country scope changes", async () => {
    perms.countrySet = ["TH"];
    const view = renderPage();
    await table();
    await screen.findByRole("button", { name: /Withdrawals\s*205/ });
    const before = listCalls().length;
    const conversionsBefore = countCalls("conversion").length;
    const withdrawalsBefore = countCalls("withdrawal").length;
    perms.countrySet = ["VN"];
    view.rerenderPage();
    // The list and both counts are read again: the app's client would draw
    // a key without the scope from the other scope's answer.
    await waitFor(() => expect(listCalls().length).toBeGreaterThan(before));
    await waitFor(() =>
      expect(countCalls("conversion").length).toBeGreaterThan(
        conversionsBefore,
      ),
    );
    await waitFor(() =>
      expect(countCalls("withdrawal").length).toBeGreaterThan(
        withdrawalsBefore,
      ),
    );
  });

  it("an admin with no country in scope reads nothing", async () => {
    perms.countrySet = [];
    renderPage();
    expect(await screen.findByText("No country to show")).toBeTruthy();
    expect(api.getTransactionList).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Export" })).toBeNull();
  });
});

describe("Transactions: stacked cards below 768px (#5707 S12)", () => {
  afterEach(unstubPhoneWidth);

  it("at 390px > each transaction is a card headed by what it is and its ID, with its status beside the heading, when, member and amount as its facts, and View in its action group, and no table", async () => {
    stubPhoneWidth(390);
    const { container } = renderPage();
    await screen.findByRole("list", { name: "Transactions" });
    expect(screen.queryByRole("table")).toBeNull();
    expect(cardHeadings(container, "Transactions")).toEqual([
      `Shopee TH ${CONVERSION._id}`,
      `Lazada TH ${FLAGGED._id}`,
      `Withdrawal ${WITHDRAWAL._id}`,
      `Withdrawal ${NO_MEMBER._id}`,
    ]);
    const first = cardParts(
      cardNamed(container, "Transactions", `Shopee TH ${CONVERSION._id}`),
    );
    // No h2 sits between the page's h1 and the list, so the cards are h2.
    expect(first.level).toBe(2);
    expect(first.status?.textContent).toMatch(/\S/);
    expect(first.facts).toEqual(["Date", "Member", "Amount"]);
    // Transaction is in the heading, and also under More details.
    expect(first.more).toEqual(["Transaction"]);
    expect(first.action(`View transaction ${CONVERSION._id}`)).toBeTruthy();
  });

  it("at 1280px > the table, not cards", async () => {
    stubPhoneWidth(1280);
    renderPage();
    expect(await table()).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Transactions" })).toBeNull();
  });
});

describe("Transactions keeps its view in the address (#5707)", () => {
  it("the page correction never names open", () => {
    const patch = transactionsViewCorrection(
      new URLSearchParams(
        "open=bad id&size=15&status=Pending&type=Conversion&range=30D&flagged=false&search=secret",
      ),
    );
    expect(patch).toEqual({
      size: null,
      status: null,
      type: null,
      range: null,
      flagged: null,
      search: null,
    });
    expect(patch).not.toHaveProperty("open");
    expect(patch).not.toHaveProperty("page");
  });

  it("a deep link restores the filters, the page and the size", async () => {
    api.getTransactionList.mockImplementation(
      async (query: AdminV2TransactionsQuery) =>
        query.limit === 1
          ? answer([], COUNTS[query.type ?? "conversion"])
          : answer(ROWS, 40),
    );
    startAt(
      "/transactions?type=conversion&status=pending&range=30d&flagged=true&page=2&size=10&kept=1",
    );
    renderPage();
    await table();
    expect(screen.getByRole("combobox", { name: "Type" })).toHaveValue(
      "conversion",
    );
    expect(screen.getByRole("combobox", { name: "Status" })).toHaveValue(
      "pending",
    );
    expect(screen.getByRole("combobox", { name: "Flags" })).toHaveValue("true");
    expect(
      screen.getByRole("radio", { name: "30D" }).getAttribute("aria-checked"),
    ).toBe("true");
    expect(within(pagerNav()).getByLabelText("Show")).toHaveValue("10");
    expect(lastListQuery()).toEqual({
      page: 2,
      limit: 10,
      type: "conversion",
      status: "pending",
      range: "30d",
      flagged: "true",
    });
    expect(address()).toBe(
      "/transactions?type=conversion&status=pending&range=30d&flagged=true&page=2&size=10&kept=1",
    );
  });

  it("a status change rewrites this entry and goes back to page 1", async () => {
    startAt("/transactions?page=2");
    serve(ROWS, 80);
    renderPage();
    await table();
    const before = window.history.length;
    fireEvent.change(screen.getByRole("combobox", { name: "Status" }), {
      target: { value: "pending" },
    });
    await waitFor(() => expect(address()).toBe("/transactions?status=pending"));
    expect(window.history.length).toBe(before);
    await waitFor(() =>
      expect(lastListQuery()).toMatchObject({ page: 1, status: "pending" }),
    );
  });

  it("Next and Show rewrite this entry, Show 25 is never written, and a search stays out", async () => {
    serve(ROWS, 80);
    renderPage();
    await table();
    const before = window.history.length;
    fireEvent.click(within(pagerNav()).getByRole("button", { name: "Next" }));
    await waitFor(() => expect(address()).toBe("/transactions?page=2"));
    expect(window.history.length).toBe(before);
    chooseShow(pagerNav(), 50);
    await waitFor(() => expect(address()).toBe("/transactions?size=50"));
    chooseShow(pagerNav(), 25);
    await waitFor(() => expect(address()).toBe("/transactions"));
    expect(window.history.length).toBe(before);
    chooseShow(pagerNav(), 50);
    await waitFor(() => expect(address()).toBe("/transactions?size=50"));
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search transactions" }),
      { target: { value: MEMBER_A } },
    );
    await waitFor(() => expect(lastListQuery()?.search).toBe(MEMBER_A));
    expect(address()).toBe("/transactions?size=50");
    expect(address()).not.toContain(MEMBER_A);
    expect(window.history.length).toBe(before);
  });

  it("a search from page 2 reads page 1 of the new search, never page 2", async () => {
    startAt("/transactions?page=2");
    serve(ROWS, 80);
    renderPage();
    await table();
    // Next applies the page drop a task after the search, so one render has
    // the new search with the old address page. The API logs a User ID search
    // with its page, so that render must not read page 2.
    lagAddress();
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search transactions" }),
      { target: { value: MEMBER_A } },
    );
    await waitFor(() => expect(address()).toBe("/transactions"));
    await waitFor(() =>
      expect(lastListQuery()).toMatchObject({ search: MEMBER_A, page: 1 }),
    );
    expect(
      listCalls()
        .filter((query) => query.search === MEMBER_A)
        .map((query) => query.page),
    ).toEqual([1]);
  });

  it("a search typed on page 1 reaches page 2 of that search with Next", async () => {
    serve(ROWS, 80);
    renderPage();
    await table();
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search transactions" }),
      { target: { value: MEMBER_A } },
    );
    await waitFor(() =>
      expect(lastListQuery()).toMatchObject({ search: MEMBER_A, page: 1 }),
    );
    fireEvent.click(within(pagerNav()).getByRole("button", { name: "Next" }));
    await waitFor(() => expect(address()).toBe("/transactions?page=2"));
    await waitFor(() =>
      expect(lastListQuery()).toMatchObject({ search: MEMBER_A, page: 2 }),
    );
  });

  it("Clear filters from page 2 of a filtered list goes back to page 1", async () => {
    startAt("/transactions?status=pending&page=2");
    serve([], 40);
    renderPage();
    expect(
      await screen.findByText("No transactions match these filters"),
    ).toBeTruthy();
    serve(ROWS, 80);
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    await waitFor(() => expect(address()).toBe("/transactions"));
    expect(await table()).toBeTruthy();
    expect(lastListQuery()).toEqual({ page: 1, limit: 25 });
  });

  it("Clear filters drops every filter from the address, and Show and other keys stay", async () => {
    startAt(
      "/transactions?type=withdrawal&status=pending&range=7d&flagged=true&size=10&kept=1",
    );
    serve([]);
    renderPage();
    expect(
      await screen.findByText("No transactions match these filters"),
    ).toBeTruthy();
    serve(ROWS);
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    await waitFor(() => expect(address()).toBe("/transactions?size=10&kept=1"));
    expect(await table()).toBeTruthy();
    expect(lastListQuery()).toEqual({ page: 1, limit: 10 });
  });

  it("a deep link past the last page steps back to the last page", async () => {
    startAt("/transactions?page=9&kept=1");
    serve(ROWS, 40);
    renderPage();
    await waitFor(() => expect(address()).toBe("/transactions?page=2&kept=1"));
    await waitFor(() => expect(lastListQuery()).toMatchObject({ page: 2 }));
  });

  it("strips a bad open and keeps the other keys", async () => {
    startAt(
      "/transactions?type=conversion&status=all&range=nope&flagged=false&size=25&page=1&open=alice%40example.com&kept=1&search=665f0c0ffee0000000000001",
    );
    renderPage();
    await waitFor(() =>
      expect(address()).toBe("/transactions?type=conversion&kept=1"),
    );
    expect(screen.getByRole("combobox", { name: "Type" })).toHaveValue(
      "conversion",
    );
    expect(screen.getByRole("combobox", { name: "Status" })).toHaveValue("");
    expect(screen.getByRole("combobox", { name: "Flags" })).toHaveValue("");
  });
});

describe("Transactions keeps the open transaction in the address (#5707 S13, 2A)", () => {
  const OPEN_FLAGGED = `/transactions?open=${FLAGGED._id}`;

  it("View adds one entry with only the transaction's ID, and Back closes the panel", async () => {
    startAt("/transactions?status=pending&kept=1");
    renderPage();
    await table();
    const before = window.history.length;
    fireEvent.click(
      screen.getByRole("button", { name: `View transaction ${FLAGGED._id}` }),
    );
    await waitFor(() =>
      expect(address()).toBe(
        `/transactions?status=pending&kept=1&open=${FLAGGED._id}`,
      ),
    );
    expect(window.history.length).toBe(before + 1);
    expect(address()).not.toContain(MEMBER_B);
    expect(await screen.findByRole("dialog")).toBeTruthy();
    act(() => window.history.back());
    await waitFor(() =>
      expect(address()).toBe("/transactions?status=pending&kept=1"),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("a deep link opens that transaction from the list's rows, and reads no other record", async () => {
    startAt(`${OPEN_FLAGGED}&kept=1`);
    renderPage();
    const panel = await recordRead(await screen.findByRole("dialog"));
    expect(within(panel).getByText(FLAGGED._id)).toBeTruthy();
    expect(
      api.getTransactionRecord.mock.calls.every(([id]) => id === FLAGGED._id),
    ).toBe(true);
    expect(address()).toBe(`${OPEN_FLAGGED}&kept=1`);
  });

  it("a deep link to a transaction the list does not have drops open and keeps the rest", async () => {
    startAt("/transactions?open=665f0c0ffee0000000000f99&kept=1");
    renderPage();
    await table();
    await waitFor(() => expect(address()).toBe("/transactions?kept=1"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.getTransactionRecord).not.toHaveBeenCalled();
  });

  it("Close takes the transaction out of the address and keeps the filters", async () => {
    startAt("/transactions?status=pending");
    renderPage();
    const panel = await openRow(FLAGGED);
    fireEvent.click(
      within(panel).getByRole("button", { name: "Close transaction" }),
    );
    await waitFor(() => expect(address()).toBe("/transactions?status=pending"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opening another transaction while one is open rewrites that entry, so one Back closes the panel", async () => {
    renderPage();
    await openRow(CONVERSION);
    const before = window.history.length;
    await switchTo(WITHDRAWAL, /^Withdrawal/);
    await waitFor(() =>
      expect(address()).toBe(`/transactions?open=${WITHDRAWAL._id}`),
    );
    expect(window.history.length).toBe(before);
    act(() => window.history.back());
    await waitFor(() => expect(address()).toBe("/transactions"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("given the address lags a View press > then the panel draws the row at once", async () => {
    lagAddress();
    renderPage();
    await table();
    fireEvent.click(
      screen.getByRole("button", { name: `View transaction ${FLAGGED._id}` }),
    );
    expect(screen.getByRole("dialog")).toBeTruthy();
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(address()).toBe(OPEN_FLAGGED);
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("given Remove flag takes the row off a flagged-only list > then the panel and open stay until the admin closes it", async () => {
    startAt("/transactions?flagged=true");
    api.getTransactionList.mockImplementation(
      async (query: AdminV2TransactionsQuery) =>
        query.limit === 1
          ? answer([], COUNTS[query.type ?? "conversion"])
          : answer(server.writes.length > 0 ? [] : [FLAGGED]),
    );
    renderPage();
    const panel = await openRow(FLAGGED);
    fireEvent.change(
      await within(panel).findByRole("textbox", {
        name: "Why remove the flag",
      }),
      { target: { value: "Partner confirmed the order" } },
    );
    fireEvent.click(within(panel).getByRole("button", { name: "Remove flag" }));
    await confirmRemove();
    expect(await screen.findByText("Flag removed")).toBeTruthy();
    expect(
      await screen.findByText("No transactions match these filters"),
    ).toBeTruthy();
    expect(screen.getByRole("dialog")).toBe(panel);
    expect(address()).toBe(`/transactions?flagged=true&open=${FLAGGED._id}`);

    fireEvent.click(
      within(panel).getByRole("button", { name: "Close transaction" }),
    );
    await waitFor(() => expect(address()).toBe("/transactions?flagged=true"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("given a filter takes the open row off the list > then the panel and open stay", async () => {
    startAt(OPEN_FLAGGED);
    api.getTransactionList.mockImplementation(
      async (query: AdminV2TransactionsQuery) =>
        query.limit === 1
          ? answer([], COUNTS[query.type ?? "conversion"])
          : answer(query.type === "withdrawal" ? [WITHDRAWAL] : ROWS),
    );
    renderPage();
    await recordRead(await screen.findByRole("dialog"));
    fireEvent.click(screen.getByRole("button", { name: /Withdrawals\s*205/ }));
    await waitFor(() =>
      expect(address()).toBe(
        `/transactions?open=${FLAGGED._id}&type=withdrawal`,
      ),
    );
    await waitFor(() => expect(lastListQuery()?.type).toBe("withdrawal"));
    await screen.findByRole("button", {
      name: `View transaction ${WITHDRAWAL._id}`,
    });
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(address()).toContain(`open=${FLAGGED._id}`);
  });

  it("Back to an entry that names a transaction the list does not have drops open", async () => {
    startAt("/transactions?type=withdrawal&kept=1");
    serve([WITHDRAWAL]);
    renderPage();
    await openRow(WITHDRAWAL);
    await waitFor(() =>
      expect(address()).toBe(
        `/transactions?type=withdrawal&kept=1&open=${WITHDRAWAL._id}`,
      ),
    );
    await act(async () => {
      window.history.replaceState(
        null,
        "",
        `/transactions?type=withdrawal&kept=1&open=${FLAGGED._id}`,
      );
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await waitFor(() =>
      expect(address()).toBe("/transactions?type=withdrawal&kept=1"),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
