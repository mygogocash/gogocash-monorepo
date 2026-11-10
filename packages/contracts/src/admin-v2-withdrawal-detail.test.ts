import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { adminV2WithdrawalDetail } from "./admin-v2-withdrawal-detail.ts";

const PAYOUT_DIGITS = "9876543210";
const ID = "66f1c2a9e4b07d3a1c5e8f20";
const USER = "66f1c2a9e4b07d3a1c5e8f21";

function row(overrides: Record<string, unknown>) {
  return {
    _id: ID,
    user_id: USER,
    status: "pending",
    method: "bank_transfer",
    currency: "THB",
    amount_total: 10,
    amount_net: 9,
    rejection_code: "payout_details_expired",
    createdAt: new Date("2026-07-18T16:30:00.000Z"),
    updatedAt: new Date("2026-07-18T17:30:00.000Z"),
    ...overrides,
  };
}

describe("adminV2WithdrawalDetail token fields (#5708)", () => {
  it("does not echo a digit payout string as status, method, or rejection_code", () => {
    const detail = adminV2WithdrawalDetail(
      row({
        status: PAYOUT_DIGITS,
        method: PAYOUT_DIGITS,
        rejection_code: PAYOUT_DIGITS,
      }),
      null,
    );

    assert.ok(detail);
    assert.equal(JSON.stringify(detail).includes(PAYOUT_DIGITS), false);
    assert.equal(detail.status, "unknown");
    assert.equal(detail.method, "unknown");
    assert.equal(detail.rejection_code, null);
  });

  it("keeps a known status, method, and rejection code", () => {
    const detail = adminV2WithdrawalDetail(row({}), null);

    assert.equal(detail?.status, "pending");
    assert.equal(detail?.method, "bank_transfer");
    assert.equal(detail?.rejection_code, "payout_details_expired");
  });

  it("keeps an older stored method label instead of showing unknown", () => {
    for (const method of ["metamask", "minipay", "minipay_auto", "bank"]) {
      assert.equal(
        adminV2WithdrawalDetail(row({ method }), null)?.method,
        method,
      );
    }
  });
});
