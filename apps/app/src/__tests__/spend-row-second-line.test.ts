import { describe, expect, it } from "vitest";

import { spendRowSecondLine } from "@mobile/spend/spendFrontPage";
import type { SpendTxRow } from "@mobile/spend/spendResource";

function row(over: Partial<SpendTxRow>): SpendTxRow {
  return {
    id: "r1",
    occurred_on: "2026-09-06",
    type: "expense",
    amount_minor: 26000,
    category: "Fun",
    source: "manual",
    ...over,
  };
}

/**
 * The second line of a row in "View all" (owner call 2026-09-07).
 *
 * Two shapes, decided by whether GoGoCash filled the row in:
 *
 *   Cashback      Shopee · ***4b2c        shop and id, both filled in for them
 *   everything else   Craft beer          the member's own words, nothing else
 *
 * The id is the conversion id support asks for, so it is the one thing on the
 * line a member can tap to copy. Their own note is always plain text — it never
 * becomes a control, whatever they type into it.
 */
describe("spendRowSecondLine", () => {
  it("given a cashback row > then the shop leads and the id is masked to its last four", () => {
    const line = spendRowSecondLine(
      row({
        category: "Cashback",
        type: "income",
        source: "autolog",
        merchant: "Shopee",
        external_ref: "6f3a91b24b2c",
      }),
    );
    expect(line.lead).toBe("Shopee");
    expect(line.refMasked).toBe("***4b2c");
    expect(line.ref).toBe("6f3a91b24b2c");
    expect(line.note).toBe("");
  });

  it("given a cashback row the member added a note to > then their words sit after the id, as plain text", () => {
    const line = spendRowSecondLine(
      row({
        category: "Cashback",
        source: "autolog",
        merchant: "Lazada",
        external_ref: "aa11bb22cc33",
        note: "Mum's birthday",
      }),
    );
    expect(line.lead).toBe("Lazada");
    expect(line.refMasked).toBe("***cc33");
    expect(line.note).toBe("Mum's birthday");
  });

  it("given an old cashback row with the id still buried in its note > then it is read out and no note is shown", () => {
    // Rows saved before the id had a field of its own. Reading them is what
    // stops a member's history printing "cashback:6f3a91b24b2c" at them.
    const line = spendRowSecondLine(
      row({
        category: "Cashback",
        source: "autolog",
        merchant: "Shopee",
        note: "cashback:6f3a91b24b2c",
      }),
    );
    expect(line.ref).toBe("6f3a91b24b2c");
    expect(line.refMasked).toBe("***4b2c");
    expect(line.note).toBe("");
  });

  it("given any other row > then the line is the note alone", () => {
    const line = spendRowSecondLine(
      row({ merchant: "Mikkeller", note: "Craft beer" }),
    );
    expect(line.lead).toBe("");
    expect(line.ref).toBeNull();
    expect(line.refMasked).toBeNull();
    expect(line.note).toBe("Craft beer");
  });

  it("given a row with no note at all > then there is nothing to draw", () => {
    const line = spendRowSecondLine(row({ merchant: "Mikkeller" }));
    expect(line.note).toBe("");
    expect(line.lead).toBe("");
    expect(line.ref).toBeNull();
  });

  it("given an id shorter than four characters > then it is shown whole rather than padded into a lie", () => {
    const line = spendRowSecondLine(
      row({ category: "Cashback", source: "autolog", external_ref: "7c" }),
    );
    expect(line.refMasked).toBe("***7c");
  });

  it("given whitespace around the member's note > then it is trimmed, not printed", () => {
    expect(spendRowSecondLine(row({ note: "   " })).note).toBe("");
    expect(spendRowSecondLine(row({ note: "  Boat noodles " })).note).toBe(
      "Boat noodles",
    );
  });
});
