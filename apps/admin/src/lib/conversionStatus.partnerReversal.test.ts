import { describe, expect, it } from "vitest";

import { conversionStatusOverride } from "./conversionStatus";

describe("conversionStatus > partner take-back (#3107 D3-B follow-up 2)", () => {
  it("given an order with an open take-back > reads Taken back in red", () => {
    expect(conversionStatusOverride({ partner_reversal_open: true })).toEqual({
      label: "Taken back",
      tone: "negative",
    });
  });

  it("given a take-back line and a restore line > reads Taken back in red and Restored in green", () => {
    expect([
      conversionStatusOverride({
        row_kind: "partner_reversal",
        partner_reversal_kind: "take_back",
      }),
      conversionStatusOverride({
        row_kind: "partner_reversal",
        partner_reversal_kind: "restore",
      }),
    ]).toEqual([
      { label: "Taken back", tone: "negative" },
      { label: "Restored", tone: "positive" },
    ]);
  });

  it("given an order waiting for the partner's payment > reads the waiting label in the pending colour", () => {
    expect(
      conversionStatusOverride({ awaiting_partner_payment: true }),
    ).toEqual({
      label: "Approved, waiting for partner payment",
      tone: "pending",
    });
  });

  it("given both marks > Taken back wins over waiting", () => {
    expect(
      conversionStatusOverride({
        partner_reversal_open: true,
        awaiting_partner_payment: true,
      }),
    ).toEqual({ label: "Taken back", tone: "negative" });
  });

  it("given only the API's exact marks > reads anything else as no override", () => {
    expect([
      conversionStatusOverride({}),
      conversionStatusOverride(null),
      conversionStatusOverride(undefined),
      conversionStatusOverride({ partner_reversal_open: "true" }),
      conversionStatusOverride({ partner_reversal_open: 1 }),
      conversionStatusOverride({
        row_kind: "partner_reversal",
        partner_reversal_kind: "other",
      }),
    ]).toEqual([null, null, null, null, null, null]);
  });
});
