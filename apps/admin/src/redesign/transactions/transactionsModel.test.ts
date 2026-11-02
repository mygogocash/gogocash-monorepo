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
  TRANSACTIONS_QUERY_ROOT,
  TYPE_OPTIONS,
  canExportTransactions,
  canFlagTransactions,
  countQuery,
  exportCutLine,
  exportFileName,
  exportNote,
  exportQuery,
  flagActivityKey,
  flagActivityQuery,
  flagNote,
  flagNoteProblem,
  flagSource,
  isFiltered,
  lastFlagBy,
  listQuery,
  mayStillRemove,
  readFlagState,
  savedRow,
  transactionMoney,
  transactionRecordKey,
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

  it("given a file the cap cut > then the toast says so, and at exactly 100 rows it says nothing", () => {
    expect(exportCutLine(101)).toBe("The newest 100 of 101 matching rows.");
    expect(exportCutLine(85857)).toBe(
      "The newest 100 of 85,857 matching rows.",
    );
    expect(exportCutLine(100)).toBeNull();
    expect(exportCutLine(0)).toBeNull();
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
  const conversion = (amount: number, currency: string) =>
    row({ amount, currency });
  const withdrawal = (amount: number, currency: string) =>
    row({ type: "withdrawal", amount, currency });

  it("cuts a conversion to 2 decimals, never rounds, in any currency", () => {
    expect(transactionMoney(conversion(12.345, "THB"))).toBe("12.34 THB");
    expect(transactionMoney(conversion(24.958, "USD"))).toBe("24.95 USD");
    expect(transactionMoney(conversion(1290, "THB"))).toBe("1,290.00 THB");
  });

  it("keeps the row's own currency", () => {
    expect(transactionMoney(conversion(3.2, "USD"))).toBe("3.20 USD");
  });

  it("given a missing currency > then THB, as the API defaults", () => {
    expect(transactionMoney(conversion(5, ""))).toBe("5.00 THB");
    expect(transactionMoney(conversion(5, "  "))).toBe("5.00 THB");
    expect(transactionMoney(withdrawal(5, ""))).toBe("5.00 THB");
  });

  it("given no readable amount > then a dash, never 0", () => {
    expect(transactionMoney(conversion(Number.NaN, "THB"))).toBe("—");
    expect(transactionMoney(conversion("12" as unknown as number, "THB"))).toBe(
      "—",
    );
    expect(transactionMoney(withdrawal(Number.NaN, "USDT"))).toBe("—");
  });

  it("given a withdrawal in USD, USDT, USDC or cUSD > then up to 6 decimals, cut, as the Withdraw pages (#3106 owner call 3)", () => {
    expect(transactionMoney(withdrawal(10.555, "USDT"))).toBe("10.555 USDT");
    expect(transactionMoney(withdrawal(0.1234567, "USDC"))).toBe(
      "0.123456 USDC",
    );
    expect(transactionMoney(withdrawal(2.5, "cUSD"))).toBe("2.50 cUSD");
    expect(transactionMoney(withdrawal(1234.000001, "USD"))).toBe(
      "1,234.000001 USD",
    );
  });

  it("given a baht withdrawal > then 2 decimals, cut", () => {
    expect(transactionMoney(withdrawal(12.345, "THB"))).toBe("12.34 THB");
    expect(transactionMoney(withdrawal(500, "THB"))).toBe("500.00 THB");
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

  it("given an event that names no actor at all > then nobody, so it is never an admin's flag", () => {
    expect(
      lastFlagBy([event({ actor_label: " ", actor_id: "  " })]),
    ).toBeNull();
    expect(
      flagSource([event({ actor_label: "", actor_id: "" })], true, "none"),
    ).toEqual({ kind: "system", hold: "none", alsoAdmin: null });
  });

  it("given the newest event removed the flag > then nobody is named", () => {
    expect(lastFlagBy([event({ metadata: { flagged: false } })])).toBeNull();
  });

  it("given an event that does not say it set the flag > then nobody is named", () => {
    expect(lastFlagBy([event({ metadata: {} })])).toBeNull();
    expect(lastFlagBy([event({ metadata: { flagged: "true" } })])).toBeNull();
  });

  it("given another action or no event > then nobody", () => {
    expect(lastFlagBy([event({ action: "withdraw.approve" })])).toBeNull();
    expect(lastFlagBy([])).toBeNull();
  });
});

describe("where the flag came from", () => {
  const SYSTEM = { kind: "system", hold: "none", alsoAdmin: null };
  const KRIT = { by: "krit.s", at: "2026-10-20T03:15:00.000Z" };

  it("given the newest flag event set it and no system hold > then an admin's flag, with who and when", () => {
    expect(flagSource([event()], true, "none")).toEqual({
      kind: "admin",
      ...KRIT,
    });
    expect(flagSource([event()], false, "none")).toEqual({
      kind: "admin",
      ...KRIT,
    });
  });

  it("given an HQ admin and no admin flag as the newest event > then the system's", () => {
    expect(flagSource([], true, "none")).toEqual(SYSTEM);
    expect(
      flagSource([event({ metadata: { flagged: false } })], true, "none"),
    ).toEqual(SYSTEM);
  });

  it("given a country-scoped admin and no flag event at all > then unknown: Platform activity hides these events from that scope", () => {
    expect(flagSource([], false, "none")).toEqual({ kind: "hidden" });
  });

  it("given a country-scoped admin who sees the newest event removed the flag > then the system's", () => {
    expect(
      flagSource([event({ metadata: { flagged: false } })], false, "none"),
    ).toEqual(SYSTEM);
  });

  it("given a conversion held for review > then the system's, held for review, even over a newer admin flag, which is kept to say so", () => {
    expect(flagSource([event()], true, "quarantined")).toEqual({
      kind: "system",
      hold: "quarantined",
      alsoAdmin: KRIT,
    });
    expect(flagSource([], false, "quarantined")).toEqual({
      kind: "system",
      hold: "quarantined",
      alsoAdmin: null,
    });
  });

  it("given a conversion held until it is priced > then the system's, even over a newer admin flag", () => {
    expect(flagSource([event()], true, "fx_pending")).toEqual({
      kind: "system",
      hold: "fx_pending",
      alsoAdmin: KRIT,
    });
    expect(flagSource([], false, "fx_pending")).toEqual({
      kind: "system",
      hold: "fx_pending",
      alsoAdmin: null,
    });
  });
});

describe("the stored record, read when the panel opens", () => {
  const ID = "665f0c0ffee0000000000c01";
  function record(
    overrides: Record<string, unknown> = {},
    raw: Record<string, unknown> = {},
  ) {
    return {
      ...row({ flagged: true, admin_flag_reason: " Member disputes it " }),
      ...overrides,
      raw: { _id: ID, flagged: true, ...raw },
    };
  }

  it("given a record with no system reason > then the flag, the note trimmed, and no system hold", () => {
    expect(readFlagState(record(), ID)).toEqual({
      flagged: true,
      note: "Member disputes it",
      systemHold: "none",
      systemReason: null,
    });
    expect(
      readFlagState(record({ flagged: false }, { flag_reason: null }), ID),
    ).toEqual({
      flagged: false,
      note: "Member disputes it",
      systemHold: "none",
      systemReason: null,
    });
  });

  it("given a reason a release left on a record that is not held > then history, never a hold, and the reason kept to show", () => {
    // The reviewed release, the claim attach and the SEC-9 and receipt lifts
    // all keep `flag_reason` for the record (review round 3, F1).
    expect(
      readFlagState(
        record(
          { status: "approved" },
          { flag_reason: " missing_merchant_id " },
        ),
        ID,
      ),
    ).toEqual({
      flagged: true,
      note: "Member disputes it",
      systemHold: "none",
      systemReason: "missing_merchant_id",
    });
    expect(
      readFlagState(record({}, { flag_reason: "   " }), ID)?.systemReason,
    ).toBeNull();
    expect(
      readFlagState(record({}, { flag_reason: 42 }), ID)?.systemReason,
    ).toBeNull();
  });

  it("given a conversion stored before it could be priced in US dollars > then held until it is priced", () => {
    expect(
      readFlagState(
        record({ status: "pending" }, { ingest_fx_pending: true }),
        ID,
      )?.systemHold,
    ).toBe("fx_pending");
    // Only the stored true: a priced row stores false.
    expect(
      readFlagState(record({}, { ingest_fx_pending: false }), ID)?.systemHold,
    ).toBe("none");
    expect(
      readFlagState(record({}, { ingest_fx_pending: "true" }), ID)?.systemHold,
    ).toBe("none");
    // Held for review wins: Held conversions is where it is released.
    expect(
      readFlagState(
        record({ status: "quarantined" }, { ingest_fx_pending: true }),
        ID,
      )?.systemHold,
    ).toBe("quarantined");
  });

  it("given a conversion held for review > then quarantined, whatever its reason", () => {
    expect(
      readFlagState(record({ status: "quarantined" }), ID)?.systemHold,
    ).toBe("quarantined");
    expect(
      readFlagState(
        record({ status: " Quarantined " }, { flag_reason: "predates_mint" }),
        ID,
      )?.systemHold,
    ).toBe("quarantined");
  });

  it("given an answer that is not this row's record > then nothing, so no flag control is drawn", () => {
    expect(readFlagState(undefined, ID)).toBeNull();
    expect(readFlagState({ success: true }, ID)).toBeNull();
    expect(readFlagState(record({ _id: "other" }), ID)).toBeNull();
    expect(readFlagState(record({ flagged: "true" }), ID)).toBeNull();
    // The list's row, with no stored record beside it.
    const noRecord = row({ flagged: true });
    expect(readFlagState(noRecord, ID)).toBeNull();
    expect(readFlagState({ ...noRecord, raw: "x" }, ID)).toBeNull();
  });

  it("asks Platform activity for the row's newest flag event only", () => {
    expect(flagActivityQuery(ID)).toEqual({
      action: "transaction.flag",
      entity_id: ID,
      limit: 1,
    });
  });

  it("keys each read by the row, under the page's root", () => {
    expect(transactionRecordKey(ID)).toEqual([
      ...TRANSACTIONS_QUERY_ROOT,
      "record",
      ID,
    ]);
    expect(flagActivityKey(ID)).toEqual([
      ...TRANSACTIONS_QUERY_ROOT,
      "flag-activity",
      ID,
    ]);
  });
});

describe("Remove flag's second look, read again on the yes", () => {
  const ID = "665f0c0ffee0000000000c01";
  function record(
    overrides: Record<string, unknown> = {},
    raw: Record<string, unknown> = {},
  ) {
    return {
      ...row({ flagged: true, admin_flag_reason: "Member disputes it" }),
      ...overrides,
      raw: { _id: ID, flagged: true, ...raw },
    };
  }
  const REMOVED = event({ metadata: { flagged: false } });

  it("given the admin's flag the panel showed > then it may be sent", () => {
    expect(mayStillRemove(record(), ID, [event()], null)).toBe(true);
    expect(
      mayStillRemove(
        record({}, { flag_reason: "missing_merchant_id" }),
        ID,
        [event()],
        "missing_merchant_id",
      ),
    ).toBe(true);
    // Another admin flagged it again since: still an admin's flag.
    expect(
      mayStillRemove(record(), ID, [event({ actor_label: "nok.p" })], null),
    ).toBe(true);
  });

  it("given the system flagged the row while the panel was open > then nothing is sent", () => {
    // A reason appeared, or changed: only the system writes it.
    expect(
      mayStillRemove(
        record({}, { flag_reason: "amount_out_of_range" }),
        ID,
        [event()],
        null,
      ),
    ).toBe(false);
    expect(
      mayStillRemove(
        record({}, { flag_reason: "amount_out_of_range" }),
        ID,
        [event()],
        "missing_merchant_id",
      ),
    ).toBe(false);
    // Now held for review, or until it is priced.
    expect(
      mayStillRemove(record({ status: "quarantined" }), ID, [event()], null),
    ).toBe(false);
    expect(
      mayStillRemove(
        record({}, { ingest_fx_pending: true }),
        ID,
        [event()],
        null,
      ),
    ).toBe(false);
  });

  it("given the flag is no longer an admin's, or no longer there > then nothing is sent", () => {
    expect(mayStillRemove(record(), ID, [REMOVED], null)).toBe(false);
    expect(mayStillRemove(record(), ID, [], null)).toBe(false);
    expect(
      mayStillRemove(record({ flagged: false }), ID, [event()], null),
    ).toBe(false);
  });

  it("given an answer that is not this row's record > then nothing is sent", () => {
    expect(mayStillRemove(undefined, ID, [event()], null)).toBe(false);
    expect(mayStillRemove(record({ _id: "other" }), ID, [event()], null)).toBe(
      false,
    );
    expect(mayStillRemove(row({ flagged: true }), ID, [event()], null)).toBe(
      false,
    );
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
