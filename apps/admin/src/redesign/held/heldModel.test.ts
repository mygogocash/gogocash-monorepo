import { describe, expect, it } from "vitest";

import type {
  HeldClickProof,
  HeldConversionRow,
} from "@/lib/api/moneyOperationsApi";

import { EMPTY_VALUE, formatDateTimeLine } from "../format";
import { BOARD_ROWS, boardList, heldRow } from "./heldFixtures";
import {
  clickProofItems,
  clickProofNotes,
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
  releaseRefusalWords,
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
    expect(releaseRefusalWords("fx_pending")).toBe(
      "Waiting for the day's exchange rate",
    );
    expect(releaseRefusalWords("original_status_not_releasable")).toBe(
      "The partner rejected it",
    );
    expect(releaseRefusalWords(null)).toBe("The server gave no reason");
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
  const BEFORE = "2026-10-05T09:10:00.000Z";
  const AFTER = "2026-10-21T08:00:00.000Z";
  const ORDERED_NOTE =
    "Involve sends this time with no time zone (or none at all), so it can be hours or days late.";
  const COUNTS_NOTE =
    "Involve's order time can be hours or days late, so these counts can include clicks made after the order.";
  const FIRST_LINK_NOTE =
    "These lines disagree: clicks on this shop were counted, but its first link is dated after the order.";
  const OTHER_OFFERS_NOTE =
    "These lines disagree: the sentence above checks this offer only, while the counts also take this shop's other offers.";
  const NOT_COUNTED = "Not counted: the order date could not be read";
  const ZONED = ["optimise", "accesstrade", "impact"];

  function proof(overrides: Partial<HeldClickProof> = {}): HeldClickProof {
    return {
      window_days: 30,
      this_shop_clicks: 2,
      other_clicks: 1,
      first_link_at: BEFORE,
      ...overrides,
    };
  }

  function reviewRow(overrides: Partial<HeldConversionRow> = {}) {
    return heldRow({
      ordered_at: AT,
      source: "optimise",
      evidence: "same_offer",
      click_proof: proof(),
      ...overrides,
    });
  }

  it("Ordered: the kit's date and time; an Involve time, or one stored with no network, carries the late-time note; no date is Not recorded", () => {
    const text = formatDateTimeLine(AT);
    expect(orderedFact(AT, null)).toEqual({
      text,
      note: ORDERED_NOTE,
      muted: false,
    });
    expect(orderedFact(AT, "involve")).toEqual({
      text,
      note: ORDERED_NOTE,
      muted: false,
    });
    for (const source of ZONED) {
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

  it("the click proof in board 1B's words for a network that sends its time zone: the counts over the server's window, the first link, and why a value is missing", () => {
    for (const source of ZONED) {
      expect(clickProofItems(proof({ first_link_at: AT }), source)).toEqual([
        {
          label: "Clicks on this shop",
          value: "2 in the 30 days before the order",
        },
        {
          label: "Other clicks",
          value: "1 on another shop in the same 30 days",
        },
        { label: "First link", value: formatDateTimeLine(AT) },
      ]);
    }
    expect(
      clickProofItems(
        proof({
          window_days: 7,
          this_shop_clicks: 0,
          other_clicks: 4,
          first_link_at: null,
        }),
        "optimise",
      ),
    ).toEqual([
      {
        label: "Clicks on this shop",
        value: "0 in the 7 days before the order",
      },
      { label: "Other clicks", value: "4 on other shops in the same 7 days" },
      { label: "First link", value: "No link for this shop", tone: "muted" },
    ]);
    expect(
      clickProofItems(
        proof({
          window_days: 1,
          this_shop_clicks: null,
          other_clicks: null,
          first_link_at: AT,
        }),
        "optimise",
      ),
    ).toEqual([
      { label: "Clicks on this shop", value: NOT_COUNTED, tone: "muted" },
      { label: "Other clicks", value: NOT_COUNTED, tone: "muted" },
      { label: "First link", value: formatDateTimeLine(AT) },
    ]);
    expect(
      clickProofItems(
        proof({
          window_days: 1,
          this_shop_clicks: 1,
          other_clicks: 0,
          first_link_at: AT,
        }),
        "optimise",
      ).map((item) => item.value),
    ).toEqual([
      "1 in the 1 day before the order",
      "0 on other shops in the same 1 day",
      formatDateTimeLine(AT),
    ]);
    for (const source of [...ZONED, "involve", null]) {
      for (const userId of [null, undefined, ""]) {
        expect(clickProofItems(null, source, userId)).toEqual(
          ["Clicks on this shop", "Other clicks", "First link"].map(
            (label) => ({
              label,
              value: "No member on the row",
              tone: "muted",
            }),
          ),
        );
      }
    }
  });

  it("a member the server named but whose click proof it could not read (a failed read, #5185 follow-up): each line says so, never No member on the row", () => {
    for (const source of [...ZONED, "involve", null]) {
      expect(clickProofItems(null, source, "6650a1b2c3d4e5f6a74f2a91")).toEqual(
        ["Clicks on this shop", "Other clicks", "First link"].map((label) => ({
          label,
          value: "Could not be read this time",
          tone: "muted",
        })),
      );
    }
  });

  it("an Involve row, or one stored with no network: the counts say they run up to the order time above, or to Held since when that is earlier, which is what the server measured (M1, #5185 follow-up)", () => {
    for (const source of ["involve", null, undefined]) {
      expect(
        clickProofItems(
          proof({ this_shop_clicks: 1, other_clicks: 0 }),
          source,
        ).map((item) => item.value),
      ).toEqual([
        "1 in the 30 days up to the order time above (or Held since, if earlier)",
        "0 on other shops in the same 30 days",
        formatDateTimeLine(BEFORE),
      ]);
    }
  });

  it("the notes under the click proof: Involve's late order time, and lines that disagree, in the order they are read (M1, L2)", () => {
    for (const source of ZONED) {
      expect(clickProofNotes(reviewRow({ source }))).toEqual([]);
    }
    for (const source of ["involve", null]) {
      expect(clickProofNotes(reviewRow({ source }))).toEqual([COUNTS_NOTE]);
    }
    // No count was made (no readable order date): no caveat on a window.
    expect(
      clickProofNotes(
        reviewRow({
          source: "involve",
          click_proof: proof({ this_shop_clicks: null, other_clicks: null }),
        }),
      ),
    ).toEqual([]);
    // Clicks counted on this shop, but its first link is after the order.
    expect(
      clickProofNotes(
        reviewRow({ click_proof: proof({ first_link_at: AFTER }) }),
      ),
    ).toEqual([FIRST_LINK_NOTE]);
    expect(
      clickProofNotes(
        reviewRow({
          click_proof: proof({ this_shop_clicks: 0, first_link_at: AFTER }),
        }),
      ),
    ).toEqual([]);
    expect(
      clickProofNotes(
        reviewRow({
          ordered_at: null,
          click_proof: proof({ first_link_at: AFTER }),
        }),
      ),
    ).toEqual([]);
    // The sentence found no click on this offer; the counts found some on this shop.
    for (const evidence of [
      "same_brand_other_offer",
      "other_brand_only",
      "no_deeplink",
    ] as const) {
      expect(clickProofNotes(reviewRow({ evidence }))).toEqual([
        OTHER_OFFERS_NOTE,
      ]);
    }
    expect(
      clickProofNotes(
        reviewRow({
          evidence: "same_brand_other_offer",
          click_proof: proof({ this_shop_clicks: 0 }),
        }),
      ),
    ).toEqual([]);
    expect(
      clickProofNotes(
        reviewRow({
          source: null,
          evidence: "other_brand_only",
          click_proof: proof({ first_link_at: AFTER }),
        }),
      ),
    ).toEqual([COUNTS_NOTE, FIRST_LINK_NOTE, OTHER_OFFERS_NOTE]);
    expect(clickProofNotes(reviewRow({ click_proof: null }))).toEqual([]);
    expect(clickProofNotes(heldRow())).toEqual([]);
  });

  /*
   * #5696 review L3: the server's 30 days end at the earlier of the stored
   * order time and Held since (the row's first ingest), so "dated after" is
   * judged against that same end, never the stored order time alone.
   */
  describe("the first link judged against the server's window end (L3)", () => {
    const LATE_ORDER = "2026-10-19T20:00:00.000Z";
    const HELD_EARLIER = "2026-10-19T08:00:00.000Z";
    const BETWEEN = "2026-10-19T12:00:00.000Z";
    const FIRST_LINK_AFTER_HELD_NOTE =
      "These lines disagree: clicks on this shop were counted, but its first link is dated after Held since, when the order had already reached us.";

    it("Held since before the stored order time: a first link after Held since disagrees, even though it is before the order time, and says Held since", () => {
      for (const source of ["involve", null, ...ZONED]) {
        const notes = clickProofNotes(
          reviewRow({
            source,
            ordered_at: LATE_ORDER,
            held_since: HELD_EARLIER,
            click_proof: proof({ first_link_at: BETWEEN }),
          }),
        );
        expect(notes).toContain(FIRST_LINK_AFTER_HELD_NOTE);
        expect(notes).not.toContain(FIRST_LINK_NOTE);
      }
    });

    it("Held since before the stored order time: a first link before Held since does not disagree", () => {
      expect(
        clickProofNotes(
          reviewRow({
            ordered_at: LATE_ORDER,
            held_since: HELD_EARLIER,
            click_proof: proof({ first_link_at: BEFORE }),
          }),
        ),
      ).toEqual([]);
      // At the window's end itself: not after it.
      expect(
        clickProofNotes(
          reviewRow({
            ordered_at: LATE_ORDER,
            held_since: HELD_EARLIER,
            click_proof: proof({ first_link_at: HELD_EARLIER }),
          }),
        ),
      ).toEqual([]);
    });

    it("Held since after the order time, or not a date: the order time is the end, as before", () => {
      for (const held_since of [
        "2026-10-20T03:15:00.000Z",
        null,
        "not a date",
      ]) {
        expect(
          clickProofNotes(
            reviewRow({
              ordered_at: AT,
              held_since,
              click_proof: proof({ first_link_at: AFTER }),
            }),
          ),
        ).toEqual([FIRST_LINK_NOTE]);
        expect(
          clickProofNotes(
            reviewRow({
              ordered_at: AT,
              held_since,
              click_proof: proof({ first_link_at: BEFORE }),
            }),
          ),
        ).toEqual([]);
      }
    });

    it("no readable order time: no window, so no disagreement, whatever Held since says", () => {
      expect(
        clickProofNotes(
          reviewRow({
            ordered_at: null,
            held_since: HELD_EARLIER,
            click_proof: proof({ first_link_at: AFTER }),
          }),
        ),
      ).toEqual([]);
    });
  });
});
