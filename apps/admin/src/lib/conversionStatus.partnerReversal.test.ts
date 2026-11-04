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

/*
 * 18B (#4812): an inviter's referral bonus take-back or give-back line reads
 * the short Status words "Taken back" and "Given back" in the partner line's
 * colours (founder, 1 Nov 2026, #4812); its full title stays on the line's
 * description and offer. A partner's line with no subject reads as before,
 * "Taken back" and "Restored".
 */
describe("conversionStatus > referral bonus take-back and give-back (18B #4812, R119)", () => {
  const line = (kind: string, subject?: unknown) => ({
    row_kind: "partner_reversal",
    partner_reversal_kind: kind,
    ...(subject === undefined ? {} : { partner_reversal_subject: subject }),
  });

  it("given a referral bonus line > reads Taken back in red and Given back in green (founder, 1 Nov 2026, #4812)", () => {
    expect([
      conversionStatusOverride(line("take_back", "referral_bonus")),
      conversionStatusOverride(line("restore", "referral_bonus")),
    ]).toEqual([
      { label: "Taken back", tone: "negative" },
      { label: "Given back", tone: "positive" },
    ]);
  });

  it("given a partner's line with no subject or another one > reads Taken back and Restored, as before (R119)", () => {
    expect([
      conversionStatusOverride(line("take_back")),
      conversionStatusOverride(line("restore")),
      conversionStatusOverride(line("take_back", "partner")),
      conversionStatusOverride(line("restore", "Referral_Bonus")),
    ]).toEqual([
      { label: "Taken back", tone: "negative" },
      { label: "Restored", tone: "positive" },
      { label: "Taken back", tone: "negative" },
      { label: "Restored", tone: "positive" },
    ]);
  });

  it("given a referral bonus line of a kind it does not know > no override (R119)", () => {
    expect(conversionStatusOverride(line("other", "referral_bonus"))).toBe(
      null,
    );
  });
});
