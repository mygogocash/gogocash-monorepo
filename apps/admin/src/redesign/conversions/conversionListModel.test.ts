/**
 * Conversion lists (tab 20, #4205): the pure helpers behind the page.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  STATUS_FILTER_OPTIONS,
  SEARCH_BY_OPTIONS,
  canExportConversions,
  canReadAgainFromPartner,
  conversionCategory,
  conversionCountry,
  conversionCountsReady,
  conversionExportReady,
  conversionFirstOrderId,
  conversionMemberId,
  conversionMemberName,
  conversionMoney,
  conversionOrderIds,
  conversionPartner,
  conversionListHref,
  conversionStatusPill,
  exportFileName,
  exportQuery,
  filtersFromUrl,
  pressedFrame,
  sameAddress,
  searchKeyFromUrl,
  summaryQuery,
  type ConversionRow,
} from "./conversionListModel";

function row(overrides: Partial<ConversionRow> = {}): ConversionRow {
  return {
    conversion_id: 600100,
    offer_id: 1001,
    offer_name: "Banana IT TH - CPS",
    aff_sub1: "66f1c2a9e4b07d3a1c5e8f20",
    aff_sub2: null,
    aff_sub3: null,
    aff_sub4: null,
    aff_sub5: null,
    adv_sub1: "order",
    adv_sub2: "order_mock_001",
    adv_sub3: "",
    adv_sub4: null,
    adv_sub5: "mobile",
    datetime_conversion: new Date("2026-10-14T10:41:00.000Z"),
    conversion_status: "approved",
    affiliate_remarks: null,
    currency: "THB",
    sale_amount: "1500.00",
    payout: "75.00",
    base_payout: "75.00",
    bonus_payout: "0.00",
    merchant_id: 1,
    createdAt: new Date("2026-10-14T10:41:00.000Z"),
    updatedAt: new Date("2026-10-15T08:00:00.000Z"),
    ...overrides,
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("conversionStatusPill > status in words", () => {
  it("names the three frame statuses, and a legacy Paid reads as Approved", () => {
    expect(conversionStatusPill(row({ conversion_status: "pending" }))).toEqual(
      { kind: "named", status: "Pending" },
    );
    expect(
      conversionStatusPill(row({ conversion_status: "approved" })),
    ).toEqual({ kind: "named", status: "Approved" });
    expect(conversionStatusPill(row({ conversion_status: "  Paid " }))).toEqual(
      { kind: "named", status: "Approved" },
    );
    expect(
      conversionStatusPill(row({ conversion_status: "rejected" })),
    ).toEqual({ kind: "named", status: "Rejected" });
  });

  it("reads the other live statuses in words, a quarantine as Held, and never invents one", () => {
    expect(
      conversionStatusPill(row({ conversion_status: "yet to consume" })),
    ).toEqual({ kind: "free", label: "Yet to consume", tone: "neutral" });
    expect(conversionStatusPill(row({ conversion_status: "invalid" }))).toEqual(
      { kind: "free", label: "Invalid", tone: "neutral" },
    );
    expect(
      conversionStatusPill(row({ conversion_status: "quarantined" })),
    ).toEqual({ kind: "free", label: "Held", tone: "review" });
    expect(conversionStatusPill(row({ conversion_status: "" }))).toEqual({
      kind: "free",
      label: "—",
      tone: "neutral",
    });
    expect(conversionStatusPill(row({ conversion_status: "on_hold" }))).toEqual(
      { kind: "free", label: "On hold", tone: "neutral" },
    );
  });

  it("shows the API's marks instead of the stored status (#3107)", () => {
    expect(
      conversionStatusPill(
        row({ conversion_status: "approved", partner_reversal_open: true }),
      ),
    ).toEqual({ kind: "free", label: "Taken back", tone: "danger" });
    expect(
      conversionStatusPill(
        row({ conversion_status: "approved", awaiting_partner_payment: true }),
      ),
    ).toEqual({
      kind: "free",
      label: "Approved, waiting for partner payment",
      tone: "info",
    });
  });
});

describe("member", () => {
  it("is the bare User ID: an Optimise row's user_id: prefix is dropped", () => {
    expect(conversionMemberId(row())).toBe("66f1c2a9e4b07d3a1c5e8f20");
    expect(
      conversionMemberId(row({ aff_sub1: "user_id:66f1c2a9e4b07d3a1c5e8f21" })),
    ).toBe("66f1c2a9e4b07d3a1c5e8f21");
  });

  it("falls back to the joined user, and never invents an ID", () => {
    expect(
      conversionMemberId(
        row({
          aff_sub1: null,
          user: { _id: "u9", address: "", email: "", username: "nok" },
        }),
      ),
    ).toBe("u9");
    expect(conversionMemberId(row({ aff_sub1: "  " }))).toBeNull();
  });

  it("names the member by username only (D3), else null", () => {
    expect(
      conversionMemberName(
        row({ memberName: { displayName: "somchai", source: "username" } }),
      ),
    ).toBe("somchai");
    expect(
      conversionMemberName(
        row({ user: { _id: "u9", address: "", email: "", username: " nok " } }),
      ),
    ).toBe("nok");
    expect(conversionMemberName(row())).toBeNull();
  });
});

describe("orders and category", () => {
  it("lists the partner's order IDs 1 to 4 that are set, then the category", () => {
    const r = row({
      adv_sub1: "SO-1",
      adv_sub2: "",
      adv_sub3: "SO-3",
      adv_sub4: null,
      adv_sub5: " electronics ",
    });
    expect(conversionOrderIds(r)).toEqual([
      { label: "Order ID 1", value: "SO-1" },
      { label: "Order ID 3", value: "SO-3" },
    ]);
    expect(conversionFirstOrderId(r)).toBe("SO-1");
    expect(conversionCategory(r)).toBe("electronics");
    expect(conversionCategory(row({ adv_sub5: "" }))).toBeNull();
    expect(
      conversionFirstOrderId(row({ adv_sub1: "", adv_sub2: "", adv_sub3: "" })),
    ).toBeNull();
  });
});

describe("conversionMoney > the order's own currency, cut to 2 decimals", () => {
  it("cuts, never rounds", () => {
    expect(conversionMoney("24.958", "THB")).toBe("24.95 THB");
    expect(conversionMoney(1290, "THB")).toBe("1,290.00 THB");
    expect(conversionMoney("3.999", "USD")).toBe("3.99 USD");
  });

  it("prints one dash for a missing or unreadable amount", () => {
    expect(conversionMoney(undefined, "THB")).toBe("—");
    expect(conversionMoney("abc", "THB")).toBe("—");
    expect(conversionMoney(null, "THB")).toBe("—");
  });
});

describe("partner and country", () => {
  it("names the partner from the row's source, else null", () => {
    expect(conversionPartner(row({ source: "involve" }))).toBe("Involve Asia");
    expect(conversionPartner(row({ source: "accesstrade" }))).toBe(
      "AccessTrade",
    );
    expect(conversionPartner(row({ source: "optimise" }))).toBe("Optimise");
    expect(conversionPartner(row())).toBeNull();
  });

  it("names the country from the row's market, else null", () => {
    expect(conversionCountry(row({ market: "TH" }))).toBe("Thailand");
    expect(conversionCountry(row({ market: undefined }))).toBeNull();
  });
});

describe("filters", () => {
  it("search by: Conversion ID, User ID and the four order IDs; the URL key or User ID", () => {
    expect(SEARCH_BY_OPTIONS.map((o) => o.label)).toEqual([
      "Conversion ID",
      "User ID",
      "Order ID 1",
      "Order ID 2",
      "Order ID 3",
      "Order ID 4",
    ]);
    expect(searchKeyFromUrl("conversion_id")).toBe("conversion_id");
    expect(searchKeyFromUrl("email")).toBe("aff_sub1");
    expect(searchKeyFromUrl(null)).toBe("aff_sub1");
  });

  it("status lists every live status in words; Paid is not a choice of its own", () => {
    expect(STATUS_FILTER_OPTIONS.map((o) => o.label)).toEqual([
      "All statuses",
      "Pending",
      "Approved",
      "Rejected",
      "Yet to consume",
      "Invalid",
    ]);
    // The words the API's `status` filter folds and matches (stored spelling).
    expect(STATUS_FILTER_OPTIONS.map((o) => o.value)).toEqual([
      "",
      "pending",
      "approved",
      "rejected",
      "yet to consume",
      "invalid",
    ]);
  });

  it("a frame is pressed only for its own status", () => {
    expect(pressedFrame("pending")).toBe("pending");
    expect(pressedFrame("approved")).toBe("approved");
    expect(pressedFrame("rejected")).toBe("rejected");
    expect(pressedFrame("invalid")).toBeNull();
    expect(pressedFrame("")).toBeNull();
  });

  it("the export takes the list's filters; key only with a search", () => {
    expect(
      exportQuery({
        search: "600100",
        key: "conversion_id",
        status: "pending",
        market: "TH",
      }),
    ).toEqual({
      search: "600100",
      key: "conversion_id",
      status: "pending",
      market: "TH",
    });
    expect(
      exportQuery({ search: "", key: "conversion_id", status: "", market: "" }),
    ).toEqual({});
  });

  it("the counts take every list filter but the status, so a frame never zeroes the others", () => {
    expect(
      summaryQuery({
        search: "SO-1",
        key: "adv_sub1",
        status: "pending",
        market: "VN",
      }),
    ).toEqual({ search: "SO-1", key: "adv_sub1", market: "VN" });
  });

  it("names the file as the API does", () => {
    expect(exportFileName(new Date("2026-11-01T03:00:00.000Z"))).toBe(
      "conversions-2026-11-01.csv",
    );
  });

  it("dates the file by the Bangkok day, not the UTC one", () => {
    // 1 Nov 2026 01:30 in Bangkok is still 31 Oct in UTC.
    expect(exportFileName(new Date("2026-10-31T18:30:00.000Z"))).toBe(
      "conversions-2026-11-01.csv",
    );
    // 23:59 in Bangkok stays that day.
    expect(exportFileName(new Date("2026-11-01T16:59:00.000Z"))).toBe(
      "conversions-2026-11-01.csv",
    );
  });
});

describe("the address", () => {
  const params = (query: Record<string, string>) => {
    const search = new URLSearchParams(query);
    return (name: string) => search.get(name);
  };

  it("reads the filters a link carries, and ignores what it does not know", () => {
    expect(
      filtersFromUrl(
        params({
          search: " 600101 ",
          key: "conversion_id",
          status: "yet to consume",
          market: "VN",
        }),
      ),
    ).toEqual({
      search: "600101",
      key: "conversion_id",
      status: "yet to consume",
      market: "VN",
    });
    expect(
      filtersFromUrl(params({ key: "email", status: "paid", market: "x" })),
    ).toEqual({ search: "", key: "aff_sub1", status: "", market: "" });
  });

  it("writes the filters back in one order, keeping the tab and dropping defaults", () => {
    expect(
      conversionListHref(null, {
        search: "",
        key: "aff_sub1",
        status: "",
        market: "",
      }),
    ).toBe("/conversion");
    expect(
      conversionListHref("lists", {
        search: "SO-1",
        key: "adv_sub1",
        status: "pending",
        market: "TH",
      }),
    ).toBe(
      "/conversion?key=adv_sub1&market=TH&search=SO-1&status=pending&tab=lists",
    );
  });

  it("is the same address whatever order its parts came in", () => {
    expect(sameAddress("/conversion?b=2&a=1", "/conversion?a=1&b=2")).toBe(
      true,
    );
    expect(sameAddress("/conversion?a=1", "/conversion")).toBe(false);
  });
});

describe("server gates (#4361 counts, #4364 export)", () => {
  it("on the mock both parts work", () => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "");
    expect(conversionCountsReady()).toBe(true);
    expect(conversionExportReady()).toBe(true);
  });

  it("on a real API both wait on the server", () => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.example.com");
    expect(conversionCountsReady()).toBe(false);
    expect(conversionExportReady()).toBe(false);
  });
});

describe("who may act", () => {
  const all = () => true;
  const none = () => false;

  it("read again from the partner: approver and up holding conversion:manage", () => {
    expect(canReadAgainFromPartner("approver", all)).toBe(true);
    expect(canReadAgainFromPartner("superadmin", all)).toBe(true);
    expect(canReadAgainFromPartner("approver", none)).toBe(false);
    expect(canReadAgainFromPartner("support", all)).toBe(false);
    expect(canReadAgainFromPartner("viewer", all)).toBe(false);
    expect(canReadAgainFromPartner(undefined, all)).toBe(false);
  });

  it("export: support and up", () => {
    expect(canExportConversions("support")).toBe(true);
    expect(canExportConversions("superadmin")).toBe(true);
    expect(canExportConversions("viewer")).toBe(false);
    expect(canExportConversions("accountant")).toBe(false);
  });
});
