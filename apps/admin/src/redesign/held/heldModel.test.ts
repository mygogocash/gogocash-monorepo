import { describe, expect, it } from "vitest";

import { EMPTY_VALUE, formatDateTimeLine } from "../format";
import { BOARD_ROWS, boardList, heldRow } from "./heldFixtures";
import {
  clickProofItems,
  compareDecimal,
  countLine,
  filterHeld,
  heldFrames,
  isHeldReason,
  keptLine,
  listLine,
  orderedFact,
  partnerCheckLine,
  partnerStatusWords,
  payoutText,
  reasonWords,
  refusalWords,
  releaseLine,
  shopName,
  sortBiggestPayoutFirst,
} from "./heldModel";

const ids = (rows: readonly { conversion_id: string | number }[]) =>
  rows.map((row) => String(row.conversion_id));

describe("heldModel (#4202)", () => {
  it("compares decimal strings exactly, with no float", () => {
    expect(compareDecimal("1290.00", "128.40")).toBeGreaterThan(0);
    expect(compareDecimal("10.5", "9.75")).toBeGreaterThan(0);
    expect(compareDecimal("0.016", "0.0160")).toBe(0);
    expect(compareDecimal("0.30000000000000004", "0.3")).toBeGreaterThan(0);
    expect(compareDecimal("007.50", "7.5")).toBe(0);
    expect(compareDecimal("-1", "0")).toBeLessThan(0);
    expect(compareDecimal("-0.00", "0")).toBe(0);
    expect(compareDecimal("-2", "-10")).toBeGreaterThan(0);
    expect(compareDecimal(null, "0")).toBeLessThan(0);
    expect(compareDecimal("abc", "0")).toBeLessThan(0);
    expect(compareDecimal(null, "abc")).toBe(0);
    // Equal as doubles, not as decimals: only an exact comparison orders them.
    expect(
      compareDecimal("9007199254740993", "9007199254740992"),
    ).toBeGreaterThan(0);
    expect(compareDecimal("0.30000000000000001", "0.3")).toBeGreaterThan(0);
  });

  it("sorts THB first, then other currencies A to Z, each biggest payout first; ties keep the server's order", () => {
    expect(ids(sortBiggestPayoutFirst(BOARD_ROWS))).toEqual([
      "90401",
      "90433",
      "90472",
      "90452",
      "90411",
      "90418",
      "90488",
      "90455",
      "90467",
      "90480",
    ]);
    expect(ids(BOARD_ROWS)).toEqual([
      "90401",
      "90411",
      "90418",
      "90433",
      "90452",
      "90455",
      "90472",
      "90467",
      "90488",
      "90480",
    ]);
    const tie = [
      heldRow({ conversion_id: "a", payout: "5.00" }),
      heldRow({ conversion_id: "b", payout: "5.0" }),
    ];
    expect(ids(sortBiggestPayoutFirst(tie))).toEqual(["a", "b"]);
    const mixed = [
      heldRow({ conversion_id: "eur", currency: "EUR", payout: "900.00" }),
      heldRow({ conversion_id: "none", currency: null, payout: "999.00" }),
      heldRow({ conversion_id: "usd", currency: "USD", payout: "1.00" }),
      heldRow({ conversion_id: "thb", currency: "THB", payout: "0.50" }),
    ];
    expect(ids(sortBiggestPayoutFirst(mixed))).toEqual([
      "thb",
      "eur",
      "usd",
      "none",
    ]);
  });

  it("filters by reason and by a search on the conversion ID or the shop", () => {
    expect(
      ids(filterHeld(BOARD_ROWS, { reason: "predates_mint", search: "" })),
    ).toEqual(["90472"]);
    expect(
      ids(filterHeld(BOARD_ROWS, { reason: null, search: "  LAZADA " })),
    ).toEqual(["90418", "90455"]);
    expect(
      ids(
        filterHeld(BOARD_ROWS, {
          reason: "unmatched_attribution",
          search: "9045",
        }),
      ),
    ).toEqual(["90452", "90455"]);
    expect(filterHeld(BOARD_ROWS, { reason: null, search: "" })).toHaveLength(
      10,
    );
    const unnamed = [
      heldRow({ conversion_id: "777", offer_name: null, offer_id: 77 }),
    ];
    expect(
      ids(filterHeld(unnamed, { reason: null, search: "offer 77" })),
    ).toEqual(["777"]);
  });

  it("draws one frame per reason with the server's counts", () => {
    expect(
      heldFrames(boardList.by_reason).map((frame) => [
        frame.key,
        frame.label,
        frame.value,
        frame.unit,
      ]),
    ).toEqual([
      ["unmatched_attribution", "No recorded click", "7", "conversions"],
      ["predates_mint", "Order before the first link", "1", "conversion"],
      [
        "unconfirmed_first_approval",
        "Approved on first sight",
        "2",
        "conversions",
      ],
    ]);
    expect(heldFrames({}).map((frame) => frame.value)).toEqual(["0", "0", "0"]);
    expect(isHeldReason("predates_mint")).toBe(true);
    expect(isHeldReason("integrity_hold")).toBe(false);
  });

  it("puts the server's words into the admin's words", () => {
    expect(reasonWords("predates_mint")).toBe(
      "Order dated before the member's first link",
    );
    expect(reasonWords("something_new")).toBe("something_new");
    expect(reasonWords(null)).toBe(EMPTY_VALUE);
    expect(refusalWords("fx_pending")).toBe(
      "Waiting for the day's exchange rate",
    );
    expect(refusalWords("original_status_not_releasable")).toBe(
      "The partner rejected it",
    );
    expect(refusalWords(null)).toBe("The server gave no reason");
    expect(partnerStatusWords("approved")).toBe("Approved");
    expect(partnerStatusWords("on_hold")).toBe("on_hold");
    expect(partnerStatusWords(null)).toBe(EMPTY_VALUE);
    expect(shopName(heldRow({ offer_name: null, offer_id: 77 }))).toBe(
      "Offer 77",
    );
    expect(shopName(heldRow({ offer_name: "  ", offer_id: null }))).toBe(
      EMPTY_VALUE,
    );
    // Cut, never rounded (#3106): 50.84682 is 50.84, not 50.85.
    expect(payoutText(heldRow({ payout: "50.84682", currency: "USD" }))).toBe(
      "50.84 USD",
    );
    expect(payoutText(heldRow({ payout: "5.00", currency: null }))).toBe(
      "5.00",
    );
    expect(payoutText(heldRow({ payout: null }))).toBe(EMPTY_VALUE);
  });

  it("says what Release would do, who kept a row, and when to check with the partner", () => {
    expect(releaseLine(heldRow())).toEqual({
      text: "Becomes Approved",
      sub: "The member can withdraw it at once",
    });
    expect(
      releaseLine(
        heldRow({
          release: { possible: true, restores_to: "pending", refusal: null },
        }),
      ),
    ).toEqual({
      text: "Becomes Pending",
      sub: "Still waits for the partner to approve",
    });
    expect(
      releaseLine(
        heldRow({
          release: {
            possible: false,
            restores_to: null,
            refusal: "fx_pending",
          },
        }),
      ),
    ).toEqual({
      text: "Cannot release",
      sub: "Waiting for the day's exchange rate",
    });
    expect(keptLine(null)).toBeNull();
    expect(
      keptLine({ at: "2026-10-30T04:10:00.000Z", by: null, note: null }),
    ).toBe(
      `Kept by an admin · ${formatDateTimeLine("2026-10-30T04:10:00.000Z")}`,
    );
    expect(partnerCheckLine("unconfirmed_first_approval")).toBe(
      "Check the order with the partner before releasing.",
    );
    expect(partnerCheckLine("predates_mint")).toBe(
      "Check the order with the partner before releasing.",
    );
    expect(partnerCheckLine("unmatched_attribution")).toBeNull();
  });

  it("states the list's order, the payout held per currency and the 500-row cut", () => {
    expect(listLine(boardList)).toBe(
      "Biggest payout first, in each currency. Payout held: 2,364.60 THB · 18.50 USD.",
    );
    expect(
      listLine({
        payout_by_currency: { USD: "1.5", THB: "3" },
        truncated: true,
      }),
    ).toBe(
      "Biggest payout first, in each currency. Payout held: 3.00 THB · 1.50 USD. Only the 500 oldest held conversions are listed; the reason counts and the payout held cover only those.",
    );
    expect(listLine({ payout_by_currency: {}, truncated: false })).toBe(
      "Biggest payout first, in each currency.",
    );
  });

  it("counts the shown rows, and on a cut list says they are the oldest", () => {
    expect(countLine(10, { total: 10, truncated: false })).toBe("10 of 10");
    expect(countLine(3, { total: 500, truncated: true })).toBe(
      "3 of the 500 oldest",
    );
  });
});

describe("heldModel, the Review panel's facts (#5185)", () => {
  const AT = "2026-10-19T06:40:00.000Z";
  const INVOLVE_NOTE =
    "Involve sends this time with no time zone, so it can be a few hours off.";
  const NOT_COUNTED = "Not counted: the order date could not be read";

  it("Ordered: the kit's date and time; an Involve time, or one stored with no network, carries the no-zone note; no date is Not recorded", () => {
    const text = formatDateTimeLine(AT);
    expect(orderedFact(AT, null)).toEqual({
      text,
      note: INVOLVE_NOTE,
      muted: false,
    });
    expect(orderedFact(AT, "involve")).toEqual({
      text,
      note: INVOLVE_NOTE,
      muted: false,
    });
    for (const source of ["optimise", "accesstrade", "impact"]) {
      expect(orderedFact(AT, source)).toEqual({
        text,
        note: null,
        muted: false,
      });
    }
    for (const value of [null, "not a date"]) {
      expect(orderedFact(value, "involve")).toEqual({
        text: "Not recorded",
        note: null,
        muted: true,
      });
    }
  });

  it("the click proof in board 1B's words: the counts over the server's window, the first link, and why a value is missing", () => {
    expect(
      clickProofItems({
        window_days: 30,
        this_shop_clicks: 2,
        other_clicks: 1,
        first_link_at: AT,
      }),
    ).toEqual([
      {
        label: "Clicks on this shop",
        value: "2 in the 30 days before the order",
      },
      { label: "Other clicks", value: "1 on another shop in the same 30 days" },
      { label: "First link", value: formatDateTimeLine(AT) },
    ]);
    expect(
      clickProofItems({
        window_days: 7,
        this_shop_clicks: 0,
        other_clicks: 4,
        first_link_at: null,
      }),
    ).toEqual([
      {
        label: "Clicks on this shop",
        value: "0 in the 7 days before the order",
      },
      { label: "Other clicks", value: "4 on other shops in the same 7 days" },
      { label: "First link", value: "No link for this shop", tone: "muted" },
    ]);
    expect(
      clickProofItems({
        window_days: 1,
        this_shop_clicks: null,
        other_clicks: null,
        first_link_at: AT,
      }),
    ).toEqual([
      { label: "Clicks on this shop", value: NOT_COUNTED, tone: "muted" },
      { label: "Other clicks", value: NOT_COUNTED, tone: "muted" },
      { label: "First link", value: formatDateTimeLine(AT) },
    ]);
    expect(
      clickProofItems({
        window_days: 1,
        this_shop_clicks: 1,
        other_clicks: 0,
        first_link_at: AT,
      }).map((item) => item.value),
    ).toEqual([
      "1 in the 1 day before the order",
      "0 on other shops in the same 1 day",
      formatDateTimeLine(AT),
    ]);
    expect(clickProofItems(null)).toEqual(
      ["Clicks on this shop", "Other clicks", "First link"].map((label) => ({
        label,
        value: "No member on the row",
        tone: "muted",
      })),
    );
  });
});
