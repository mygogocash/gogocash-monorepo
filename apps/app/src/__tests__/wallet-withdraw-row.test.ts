import { describe, expect, it } from "vitest";

import { mapListCheckToWalletTxRows } from "@mobile/api/walletTransactions";

/**
 * The withdrawal row used to put the destination in the headline — "Withdraw to
 * SCB ***1234" — and then say "Bank transfer" underneath, which adds nothing.
 *
 * The headline is now just "Withdraw", and the two lines that follow carry what
 * a member actually checks before chasing a payout: which account it went to,
 * and whose name is on it.
 *
 * All of it is the member's own data on their own withdrawal — no third party.
 */

const wd = (o: Record<string, unknown>) => ({
  _id: "w1",
  amount_net: 500,
  currency: "THB",
  status: "pending",
  method: "bank",
  bank_name: "SCB",
  account_number: "1234567890",
  account_name: "Somchai Jaidee",
  createdAt: "2026-03-26T00:00:00.000Z",
  ...o,
});

const rowFor = (o: Record<string, unknown> = {}) =>
  mapListCheckToWalletTxRows({ allConversions: [], withdrawList: [wd(o)] })[0];

describe("wallet withdrawal row > headline", () => {
  it("is just Withdraw — the destination moved below", () => {
    expect(rowFor().brand).toBe("Withdraw");
  });

  it("is translatable now that it carries no bank name", () => {
    expect(rowFor().brandIsLabel).toBe(true);
  });

  it("says Withdraw even for a crypto payout", () => {
    expect(rowFor({ method: "metamask", bank_name: "" }).brand).toBe("Withdraw");
  });
});

describe("wallet withdrawal row > the account line", () => {
  it("reads bank then masked account, separated by a dot", () => {
    // account_number "1234567890" — the masked tail is its last four.
    expect(rowFor().info).toBe("SCB · ***7890");
  });

  it("is never translated — a bank name is not copy", () => {
    expect(rowFor().infoIsStatusFallback).toBe(false);
  });

  it("uses the method when there is no bank, e.g. PromptPay", () => {
    expect(rowFor({ bank_name: "", method: "PromptPay" }).info).toBe(
      "PromptPay · ***7890",
    );
  });

  it("shows the destination alone when no account number was stored", () => {
    expect(rowFor({ account_number: "" }).info).toBe("SCB");
  });

  it("falls back to a translatable label when neither is known", () => {
    // Long-standing behaviour: with no bank and no method the row cannot claim
    // a bank transfer, so it keeps the existing generic label — and that one IS
    // copy, so it stays translatable.
    const row = rowFor({ bank_name: "", method: "", account_number: "" });
    expect(row.info).toBe("Crypto wallet");
    expect(row.infoIsStatusFallback).toBe(true);
  });
});

describe("wallet withdrawal row > the account owner", () => {
  it("names whose account the money went to", () => {
    expect(rowFor().accountName).toBe("Somchai Jaidee");
  });

  it("is absent when the record has no name", () => {
    expect(rowFor({ account_name: "" }).accountName).toBeUndefined();
  });

  it("never appears on an earning row", () => {
    const [earn] = mapListCheckToWalletTxRows({
      allConversions: [{ conversion_id: 1, offer_name: "Nike", payout: 10 }],
      withdrawList: [],
    });
    expect(earn.accountName).toBeUndefined();
  });
});
