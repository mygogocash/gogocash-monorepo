import { describe, expect, it } from "vitest";

import { planSpendAutologFromListCheck } from "@mobile/spend/spendAutolog";

function conv(overrides: Record<string, unknown> = {}) {
  return {
    conversion_id: "C-1",
    conversion_status: "approved",
    payoutNew: 12.5,
    sale_amount: 990,
    offer_name_display: "Shopee",
    datetime_conversion: "2026-08-01T10:00:00.000Z",
    currency: "THB",
    ...overrides,
  };
}

describe("planSpendAutologFromListCheck (#2121 P1)", () => {
  it("writes approved cashback as income satang, never GMV sale_amount", () => {
    const rows = planSpendAutologFromListCheck({
      allConversions: [conv()],
    });
    expect(rows).toEqual([
      {
        amount_minor: 1250,
        type: "income",
        occurred_on: "2026-08-01",
        category: "Cashback",
        merchant: "Shopee",
        // The id has its own field since 2026-09-07 (owner call), so `note`
        // stays empty and belongs to the member.
        external_ref: "C-1",
        note: "",
        source: "autolog",
      },
    ]);
    expect(rows[0]?.amount_minor).not.toBe(99000);
  });

  it("skips pending, quarantined, and rejected rows", () => {
    expect(
      planSpendAutologFromListCheck({
        allConversions: [
          conv({ conversion_id: "p", conversion_status: "pending" }),
          conv({ conversion_id: "q", conversion_status: "quarantined" }),
          conv({ conversion_id: "r", conversion_status: "rejected" }),
          conv({ conversion_id: "d", conversion_status: "declined" }),
        ],
      }),
    ).toEqual([]);
  });

  it("accepts paid and completed spellings, including padded case", () => {
    const rows = planSpendAutologFromListCheck({
      allConversions: [
        conv({
          conversion_id: "paid",
          conversion_status: "  PAID  ",
          payoutNew: 1,
        }),
        conv({
          conversion_id: "done",
          conversion_status: "completed",
          payoutNew: undefined,
          payout: 2,
        }),
      ],
    });
    expect(rows.map((row) => row.external_ref)).toEqual(["paid", "done"]);
    // Never in the note — a member's history must not print a database id.
    expect(rows.map((row) => row.note)).toEqual(["", ""]);
    expect(rows.map((row) => row.amount_minor)).toEqual([100, 200]);
  });

  it("skips a row that only has sale_amount and no cashback payout", () => {
    expect(
      planSpendAutologFromListCheck({
        allConversions: [
          conv({
            payoutNew: undefined,
            payout: undefined,
            base_payout: undefined,
            sale_amount: 500,
          }),
        ],
      }),
    ).toEqual([]);
  });

  it("skips non-THB cashback rather than writing a wrong satang diary row", () => {
    expect(
      planSpendAutologFromListCheck({
        allConversions: [conv({ currency: "USD", payoutNew: 10 })],
      }),
    ).toEqual([]);
  });

  it("returns [] for junk payloads", () => {
    expect(planSpendAutologFromListCheck(null)).toEqual([]);
    expect(planSpendAutologFromListCheck({})).toEqual([]);
    expect(planSpendAutologFromListCheck({ allConversions: "nope" })).toEqual(
      [],
    );
  });
});
