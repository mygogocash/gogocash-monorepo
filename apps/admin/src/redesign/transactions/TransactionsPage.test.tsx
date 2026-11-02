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
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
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
  downloadCsv: vi.fn(),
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
  setTransactionFlag: api.setTransactionFlag,
}));

vi.mock("@/lib/csvExport", () => ({ downloadCsv: api.downloadCsv }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/transactions",
  useSearchParams: () => new URLSearchParams(),
}));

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

import TransactionsPage from "./TransactionsPage";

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
    meta: { total, page: 1, limit: 10, totalPages: Math.ceil(total / 10) },
  };
}

const COUNTS = { conversion: 1834, withdrawal: 205 };

/** The list answers rows; a one-row read answers a frame's count. */
function serve(rows: AdminV2TransactionRow[], total = rows.length) {
  api.getTransactionList.mockImplementation(
    async (query: AdminV2TransactionsQuery) =>
      query.limit === 1
        ? answer([], COUNTS[query.type ?? "conversion"])
        : answer(rows, total),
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

function apiError(status: number, message: string) {
  return { response: { status, data: { statusCode: status, message } } };
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <TransactionsPage />
    </QueryClientProvider>,
  );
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

async function openRow(row: AdminV2TransactionRow) {
  await table();
  fireEvent.click(
    screen.getByRole("button", { name: `View transaction ${row._id}` }),
  );
  return screen.findByRole("dialog");
}

beforeEach(() => {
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
      "When",
      "Member",
      "What",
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

  it("shows the date and time, the member's User ID with Copy, what it was and its ID", async () => {
    renderPage();
    const list = await table();
    const rows = within(list).getAllByRole("row");

    const when = cellUnder(list, rows[1], "When");
    expect(when.textContent).toContain("14/10/2026");
    expect(when.textContent).toContain("20:41");

    const member = cellUnder(list, rows[1], "Member");
    expect(within(member).getByText(MEMBER_A)).toBeTruthy();
    expect(
      within(member).getByRole("button", { name: `Copy user ID ${MEMBER_A}` }),
    ).toBeTruthy();

    const what = cellUnder(list, rows[1], "What");
    expect(within(what).getByText("Shopee TH")).toBeTruthy();
    expect(within(what).getByText("Cashback conversion")).toBeTruthy();
    expect(within(what).getByText(CONVERSION._id)).toBeTruthy();

    expect(
      within(cellUnder(list, rows[3], "What")).getByText("Withdrawal"),
    ).toBeTruthy();
    // A row with no member shows one dash, never a copy button.
    const none = cellUnder(list, rows[4], "Member");
    expect(none.textContent?.trim()).toBe("—");
    expect(within(none).queryByRole("button")).toBeNull();
  });

  it("shows each status in words, and a flagged row's reason in a red line under it", async () => {
    renderPage();
    const list = await table();
    const rows = within(list).getAllByRole("row");

    expect(
      within(cellUnder(list, rows[1], "Status")).getByText("Approved"),
    ).toBeTruthy();
    const flagged = cellUnder(list, rows[2], "Status");
    expect(within(flagged).getByText("Pending")).toBeTruthy();
    const line = within(flagged).getByText(
      "Flagged: Partner says this order was cancelled",
    );
    expect(line.className).toContain("text-ggc-danger");
    expect(
      within(cellUnder(list, rows[3], "Status")).getByText("Awaiting details"),
    ).toBeTruthy();

    // A cleared flag's note is not a flag: no red line.
    const cleared = cellUnder(list, rows[4], "Status");
    expect(within(cleared).getByText("Expired")).toBeTruthy();
    expect(within(cleared).queryByText(/Flagged/)).toBeNull();
  });

  it("reads page 1, 10 rows, with no filter", async () => {
    renderPage();
    await table();
    expect(lastListQuery()).toEqual({ page: 1, limit: 10 });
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

    fireEvent.click(conversions);
    await waitFor(() => expect(lastListQuery()?.type).toBeUndefined());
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
      limit: 10,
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
    expect(
      within(panel).getByText(
        "Commission is what the partner pays GoGoCash, not the member's cashback.",
      ),
    ).toBeTruthy();
    expect(
      within(panel).getByRole("link", { name: "Open member" }),
    ).toBeTruthy();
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
    // The list and the frames are read again.
    await waitFor(() => expect(listCalls().length).toBeGreaterThan(1));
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
    fireEvent.click(
      screen.getByRole("button", {
        name: `View transaction ${WITHDRAWAL._id}`,
      }),
    );
    panel = await screen.findByRole("dialog", { name: /^Withdrawal/ });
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

  it("given an unflagged row with a note > then it says why the flag was removed", async () => {
    renderPage();
    const panel = await openRow(NO_MEMBER);
    expect(
      within(panel).getByText(
        "Flag removed earlier. Note: Checked with the bank: genuine",
      ),
    ).toBeTruthy();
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
    await screen.findByRole("dialog");
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(view);
  });
});

describe("1C Flagged", () => {
  it("shows the note in a red box, with who flagged it and when from Platform activity", async () => {
    renderPage();
    const panel = await openRow(FLAGGED);

    const box = within(panel).getByRole("region", {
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

  it("given no flag event in Platform activity > then it says so, never a guess", async () => {
    api.getPlatformActivity.mockResolvedValue({
      data: [],
      total: 0,
      page: 1,
      limit: 1,
    });
    renderPage();
    const panel = await openRow(FLAGGED);
    expect(
      await within(panel).findByText(
        "Who flagged it is not in Platform activity.",
      ),
    ).toBeTruthy();
  });

  it("given Platform activity fails > then the server's words and Try again", async () => {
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
  });

  it("removes the flag only with a note, and sends flagged false with it", async () => {
    renderPage();
    const panel = await openRow(FLAGGED);
    const remove = within(panel).getByRole("button", { name: "Remove flag" });
    expect((remove as HTMLButtonElement).disabled).toBe(true);
    // No Flag dispute form on a flagged row.
    expect(
      within(panel).queryByRole("button", { name: "Flag dispute" }),
    ).toBeNull();

    fireEvent.change(
      within(panel).getByRole("textbox", { name: "Why remove the flag" }),
      { target: { value: " Partner confirmed the order " } },
    );
    fireEvent.click(remove);

    await waitFor(() =>
      expect(api.setTransactionFlag).toHaveBeenCalledWith({
        id: FLAGGED._id,
        type: "conversion",
        flagged: false,
        reason: "Partner confirmed the order",
      }),
    );
    expect(await screen.findByText("Flag removed")).toBeTruthy();
    expect(within(panel).queryByText("Flagged as a dispute")).toBeNull();
    expect(
      within(panel).getByText(
        "Flag removed earlier. Note: Partner confirmed the order",
      ),
    ).toBeTruthy();
  });

  it("given a flagged row with no note stored > then it says so", async () => {
    serve([{ ...FLAGGED, admin_flag_reason: undefined }]);
    renderPage();
    const list = await table();
    expect(within(list).getByText("Flagged")).toBeTruthy();
    const panel = await openRow(FLAGGED);
    expect(
      within(panel).getByText("No note stored with this flag."),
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
    fireEvent.change(screen.getByRole("combobox", { name: "Flags" }), {
      target: { value: "true" },
    });
    fireEvent.click(screen.getByRole("radio", { name: "90D" }));

    expect(
      await screen.findByText("No transactions match these filters"),
    ).toBeTruthy();
    serve(ROWS);
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    await waitFor(() =>
      expect(lastListQuery()).toEqual({ page: 1, limit: 10 }),
    );
    expect(
      (screen.getByRole("combobox", { name: "Flags" }) as HTMLSelectElement)
        .value,
    ).toBe("");
    expect(
      screen.getByRole("radio", { name: "All" }).getAttribute("aria-checked"),
    ).toBe("true");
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
    expect(within(panel).getByText("Flagged as a dispute")).toBeTruthy();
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

  it("an admin with no country in scope reads nothing", async () => {
    perms.countrySet = [];
    renderPage();
    expect(await screen.findByText("No country to show")).toBeTruthy();
    expect(api.getTransactionList).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Export" })).toBeNull();
  });
});
