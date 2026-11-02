/**
 * Transactions (page 16, #4199): the pure helpers behind the page.
 */
import type {
  AdminV2ActivityEvent,
  AdminV2TransactionRow,
} from "@gogocash/contracts";
import { describe, expect, it } from "vitest";

import {
  FLAG_NOTE_MAX,
  NO_FILTERS,
  STATUS_OPTIONS,
  TYPE_OPTIONS,
  canExportTransactions,
  canFlagTransactions,
  countQuery,
  exportFileName,
  exportNote,
  exportQuery,
  flagNote,
  flagNoteProblem,
  isFiltered,
  lastFlagBy,
  listQuery,
  savedRow,
  transactionMoney,
  transactionStatusPill,
  transactionWhat,
  typeWord,
  type TransactionFilters,
} from "./transactionsModel";

const USER = "665f0c0ffee0000000000001";

function row(
  overrides: Partial<AdminV2TransactionRow> = {},
): AdminV2TransactionRow {
  return {
    _id: "665f0c0ffee0000000000c01",
    type: "conversion",
    user_id: USER,
    amount: 64.52,
    currency: "THB",
    status: "approved",
    date: "2026-10-14T13:41:00.000Z",
    offer_name: "Shopee TH",
    flagged: false,
    ...overrides,
  };
}

function filters(
  overrides: Partial<TransactionFilters> = {},
): TransactionFilters {
  return { ...NO_FILTERS, ...overrides };
}

function event(
  overrides: Partial<AdminV2ActivityEvent> = {},
): AdminV2ActivityEvent {
  return {
    _id: "act-1",
    occurred_at: "2026-10-20T03:15:00.000Z",
    actor_type: "admin",
    actor_id: "admin-1",
    actor_label: "krit.s",
    action: "transaction.flag",
    entity_type: "conversion",
    entity_id: "665f0c0ffee0000000000c01",
    summary: "Flagged conversion with an admin note",
    metadata: { flagged: true },
    changes: [],
    ...overrides,
  };
}

describe("the query the list sends", () => {
  it("given no filters > then only the page and its size, never an empty key", () => {
    expect(listQuery(NO_FILTERS, 1, 10)).toEqual({ page: 1, limit: 10 });
  });

  it("given every filter > then each one in the contract's words", () => {
    expect(
      listQuery(
        filters({
          search: "  Shopee  ",
          type: "withdrawal",
          status: "awaiting_payout_details",
          range: "30D",
          flaggedOnly: true,
        }),
        3,
        25,
      ),
    ).toEqual({
      page: 3,
      limit: 25,
      search: "Shopee",
      type: "withdrawal",
      status: "awaiting_payout_details",
      range: "30d",
      flagged: "true",
    });
  });

  it("given each range chip > then 7d, 30d, 90d, and All sends none", () => {
    expect(listQuery(filters({ range: "7D" }), 1, 10).range).toBe("7d");
    expect(listQuery(filters({ range: "30D" }), 1, 10).range).toBe("30d");
    expect(listQuery(filters({ range: "90D" }), 1, 10).range).toBe("90d");
    expect("range" in listQuery(filters({ range: "All" }), 1, 10)).toBe(false);
  });

  it("given a blank search > then no search key", () => {
    expect("search" in listQuery(filters({ search: "   " }), 1, 10)).toBe(
      false,
    );
  });

  it("given flagged only off > then no flagged key (the API refuses false)", () => {
    expect("flagged" in listQuery(filters(), 1, 10)).toBe(false);
  });
});

describe("the two frames count with the same filters", () => {
  it("given a type picked in the list > then each frame still counts its own type", () => {
    const shared = filters({
      search: USER,
      type: "withdrawal",
      status: "pending",
      range: "7D",
      flaggedOnly: true,
    });
    expect(countQuery(shared, "conversion")).toEqual({
      page: 1,
      limit: 1,
      search: USER,
      type: "conversion",
      status: "pending",
      range: "7d",
      flagged: "true",
    });
    expect(countQuery(shared, "withdrawal").type).toBe("withdrawal");
  });
});

describe("Export", () => {
  it("given the list's filters > then the same filters, no page or size", () => {
    expect(
      exportQuery(filters({ search: "x", type: "conversion", range: "90D" })),
    ).toEqual({ search: "x", type: "conversion", range: "90d" });
  });

  it("given more than 100 matching rows > then it says the file holds only the newest 100", () => {
    expect(exportNote(101)).toBe(
      "Export holds only the newest 100 of 101 matching rows. Narrow the filters to get the rest.",
    );
    expect(exportNote(85857)).toContain("the newest 100 of 85,857");
  });

  it("given 100 rows or fewer > then nothing to say", () => {
    expect(exportNote(100)).toBeNull();
    expect(exportNote(0)).toBeNull();
  });

  it("names the file by the Bangkok day", () => {
    // 20:30 UTC on 1 Nov is 03:30 on 2 Nov in Bangkok.
    expect(exportFileName(new Date("2026-11-01T20:30:00.000Z"))).toBe(
      "transactions-2026-11-02.csv",
    );
  });
});

describe("filters", () => {
  it("given nothing picked > then not filtered", () => {
    expect(isFiltered(NO_FILTERS)).toBe(false);
  });

  it.each([
    ["search", { search: "a" }],
    ["type", { type: "conversion" as const }],
    ["status", { status: "pending" }],
    ["range", { range: "7D" as const }],
    ["flagged only", { flaggedOnly: true }],
  ])("given %s > then filtered", (_, overrides) => {
    expect(isFiltered(filters(overrides))).toBe(true);
  });

  it("offers both types and every stored status, in words", () => {
    expect(TYPE_OPTIONS.map((option) => option.value)).toEqual([
      "",
      "conversion",
      "withdrawal",
    ]);
    expect(STATUS_OPTIONS).toEqual([
      { value: "", label: "All statuses" },
      { value: "pending", label: "Pending" },
      { value: "awaiting_payout_details", label: "Awaiting details" },
      { value: "approved", label: "Approved" },
      { value: "paid", label: "Paid" },
      { value: "rejected", label: "Rejected" },
      { value: "returned", label: "Returned" },
    ]);
  });
});

describe("money", () => {
  it("cuts to 2 decimals, never rounds", () => {
    expect(transactionMoney(12.345, "THB")).toBe("12.34 THB");
    expect(transactionMoney(24.958, "USD")).toBe("24.95 USD");
    expect(transactionMoney(1290, "THB")).toBe("1,290.00 THB");
  });

  it("keeps the row's own currency", () => {
    expect(transactionMoney(3.2, "USD")).toBe("3.20 USD");
  });

  it("given a missing currency > then THB, as the API defaults", () => {
    expect(transactionMoney(5, "")).toBe("5.00 THB");
  });

  it("given no readable amount > then a dash, never 0", () => {
    expect(transactionMoney(Number.NaN, "THB")).toBe("—");
    expect(transactionMoney("12" as unknown as number, "THB")).toBe("—");
  });
});

describe("row words", () => {
  it("names a conversion by its shop, and a withdrawal as one", () => {
    expect(transactionWhat(row())).toBe("Shopee TH");
    expect(transactionWhat(row({ offer_name: "  " }))).toBe(
      "Cashback conversion",
    );
    expect(
      transactionWhat(row({ type: "withdrawal", offer_name: undefined })),
    ).toBe("Withdrawal");
    expect(typeWord("conversion")).toBe("Cashback conversion");
    expect(typeWord("withdrawal")).toBe("Withdrawal");
  });

  it.each([
    ["pending", "conversion", "Pending"],
    ["approved", "conversion", "Approved"],
    ["rejected", "conversion", "Rejected"],
    ["pending", "withdrawal", "Pending"],
    ["awaiting_payout_details", "withdrawal", "Awaiting details"],
    ["approved", "withdrawal", "Approved"],
    ["paid", "withdrawal", "Paid"],
    ["rejected", "withdrawal", "Rejected"],
    ["returned", "withdrawal", "Returned"],
    ["  PAID ", "withdrawal", "Paid"],
  ] as const)("reads %s on a %s as %s", (status, type, words) => {
    expect(transactionStatusPill(row({ status, type }))).toEqual({
      kind: "named",
      status: words,
    });
  });

  it("given a withdrawal the expiry job ended > then Expired", () => {
    expect(
      transactionStatusPill(
        row({
          type: "withdrawal",
          status: "rejected",
          rejection_code: "payout_details_expired",
        }),
      ),
    ).toEqual({ kind: "named", status: "Expired" });
  });

  it("given a status the guide does not name > then its own words, neutral", () => {
    expect(transactionStatusPill(row({ status: "on_hold" }))).toEqual({
      kind: "free",
      label: "On hold",
      tone: "neutral",
    });
    expect(transactionStatusPill(row({ status: "" }))).toEqual({
      kind: "free",
      label: "No status",
      tone: "neutral",
    });
  });

  it("reads the admin's flag note trimmed, or none", () => {
    expect(flagNote(row({ admin_flag_reason: "  Partner cancelled " }))).toBe(
      "Partner cancelled",
    );
    expect(flagNote(row({ admin_flag_reason: "   " }))).toBeNull();
    expect(flagNote(row())).toBeNull();
  });
});

describe("the flag note", () => {
  it("given nothing written > then it asks for one", () => {
    expect(flagNoteProblem("   ")).toBe(
      "Write a note. The server keeps it with the flag.",
    );
  });

  it("given up to 500 characters after trimming > then fine", () => {
    expect(flagNoteProblem(`  ${"a".repeat(FLAG_NOTE_MAX)}  `)).toBeNull();
    expect(flagNoteProblem("Member says the order was cancelled")).toBeNull();
  });

  it("given more than 500 > then it says the limit", () => {
    expect(flagNoteProblem("a".repeat(FLAG_NOTE_MAX + 1))).toBe(
      "At most 500 characters.",
    );
  });
});

describe("permissions, as the API checks them", () => {
  const all = () => true;
  const none = () => false;

  it("Flag needs approver and conversion:manage", () => {
    expect(canFlagTransactions("approver", all)).toBe(true);
    expect(canFlagTransactions("superadmin", all)).toBe(true);
    expect(canFlagTransactions("support", all)).toBe(false);
    expect(canFlagTransactions("viewer", all)).toBe(false);
    expect(canFlagTransactions(undefined, all)).toBe(false);
    expect(canFlagTransactions("approver", none)).toBe(false);
  });

  it("a custom role flags only with conversion:manage", () => {
    expect(
      canFlagTransactions(
        "custom-ops",
        (permission) => permission === "conversion:manage",
      ),
    ).toBe(true);
    expect(canFlagTransactions("custom-ops", none)).toBe(false);
  });

  it("Export needs support or above", () => {
    expect(canExportTransactions("support")).toBe(true);
    expect(canExportTransactions("approver")).toBe(true);
    expect(canExportTransactions("viewer")).toBe(false);
    expect(canExportTransactions(undefined)).toBe(false);
    expect(canExportTransactions("custom-ops")).toBe(false);
  });
});

describe("who flagged it, from Platform activity", () => {
  it("given the newest flag event > then who and when", () => {
    expect(lastFlagBy([event()])).toEqual({
      by: "krit.s",
      at: "2026-10-20T03:15:00.000Z",
    });
  });

  it("given no label > then the actor id", () => {
    expect(lastFlagBy([event({ actor_label: " " })])?.by).toBe("admin-1");
  });

  it("given the newest event removed the flag > then nobody is named", () => {
    expect(lastFlagBy([event({ metadata: { flagged: false } })])).toBeNull();
  });

  it("given another action or no event > then nobody", () => {
    expect(lastFlagBy([event({ action: "withdraw.approve" })])).toBeNull();
    expect(lastFlagBy([])).toBeNull();
  });
});

describe("the row after a flag write", () => {
  const sent = row();

  it("given the server's row > then the server's row", () => {
    const answer = row({ flagged: true, admin_flag_reason: "from server" });
    expect(savedRow(answer, sent, true, "typed")).toEqual(answer);
  });

  it("given an answer that is not this row > then what was sent, trimmed", () => {
    expect(savedRow({ success: true }, sent, true, "  typed note ")).toEqual({
      ...sent,
      flagged: true,
      admin_flag_reason: "typed note",
    });
    expect(
      savedRow(row({ _id: "other", flagged: true }), sent, false, "ok"),
    ).toEqual({ ...sent, flagged: false, admin_flag_reason: "ok" });
  });
});
