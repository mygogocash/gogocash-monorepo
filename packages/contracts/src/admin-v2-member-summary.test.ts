import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { adminV2MemberSummary } from "./admin-v2-member-summary.ts";

const PAYOUT_DIGITS = "9876543210";
const ACCOUNT_FRAGMENT = "12345678";
const ID = "66f1c2a9e4b07d3a1c5e8f20";

function row(overrides: Record<string, unknown>) {
  return {
    _id: ID,
    market: "TH",
    createdAt: new Date("2026-07-18T16:30:00.000Z"),
    membership_tier: "gogopass",
    conversion_count: 1,
    withdrawal_count: 1,
    money: [{ currency: "THB", cashback_total: 1, withdrawn_total: 1 }],
    ...overrides,
  };
}

describe("adminV2MemberSummary (#5708)", () => {
  it("does not echo a digit string as status, membership, or currency", () => {
    const summary = adminV2MemberSummary(
      row({
        status: PAYOUT_DIGITS,
        membership_tier: PAYOUT_DIGITS,
        money: [
          {
            currency: PAYOUT_DIGITS,
            cashback_total: 1.109,
            withdrawn_total: 0,
          },
        ],
      }),
    );

    assert.ok(summary);
    assert.equal(JSON.stringify(summary).includes(PAYOUT_DIGITS), false);
    assert.equal(summary.status, "active");
    assert.equal(summary.membership, "none");
    assert.equal(summary.money[0]?.currency, "unknown");
  });

  it("does not treat an 8-digit account fragment as a currency", () => {
    const summary = adminV2MemberSummary(
      row({
        money: [
          {
            currency: ACCOUNT_FRAGMENT,
            cashback_total: 3,
            withdrawn_total: 0,
          },
        ],
      }),
    );

    assert.ok(summary);
    assert.equal(JSON.stringify(summary).includes(ACCOUNT_FRAGMENT), false);
    assert.equal(summary.money[0]?.currency, "unknown");
  });

  it("cuts a merged currency total once, after the lines are added", () => {
    const summary = adminV2MemberSummary(
      row({
        money: [
          { currency: "THB", cashback_total: 10.555, withdrawn_total: 0 },
          { currency: "thb", cashback_total: 10.555, withdrawn_total: 0 },
        ],
      }),
    );

    assert.equal(summary?.money.length, 1);
    assert.equal(summary?.money[0]?.currency, "THB");
    assert.equal(summary?.money[0]?.cashback_total, 21.11);
    assert.notEqual(summary?.money[0]?.cashback_total, 21.1);
  });

  it("folds cUSD into CUSD and keeps a known membership", () => {
    const summary = adminV2MemberSummary(
      row({
        membership_tier: "gogopass-pro",
        money: [{ currency: "cUSD", cashback_total: 2.5, withdrawn_total: 0 }],
      }),
    );

    assert.equal(summary?.membership, "gogopass-pro");
    assert.equal(summary?.money[0]?.currency, "CUSD");
    assert.equal(summary?.money[0]?.cashback_total, 2.5);
  });

  it("treats GOGOPASS as none", () => {
    assert.equal(
      adminV2MemberSummary(row({ membership_tier: "GOGOPASS" }))?.membership,
      "none",
    );
  });

  it("ranks anonymized over merged over disabled", () => {
    assert.equal(
      adminV2MemberSummary(
        row({
          anonymized_at: new Date("2026-08-01T00:00:00.000Z"),
          merged_into_user_id: ID,
          disabled: true,
        }),
      )?.status,
      "anonymized",
    );
    assert.equal(
      adminV2MemberSummary(row({ merged_into_user_id: ID, disabled: true }))
        ?.status,
      "merged",
    );
    assert.equal(
      adminV2MemberSummary(row({ disabled: true }))?.status,
      "disabled",
    );
  });

  it("names the Bangkok day, including the UTC+7 boundary", () => {
    assert.equal(adminV2MemberSummary(row({}))?.member_since_day, "2026-07-18");
    assert.equal(
      adminV2MemberSummary(
        row({ createdAt: new Date("2026-07-18T17:30:00.000Z") }),
      )?.member_since_day,
      "2026-07-19",
    );
  });

  it("returns null without an id or a join time", () => {
    assert.equal(adminV2MemberSummary(row({ _id: "nope" })), null);
    assert.equal(adminV2MemberSummary(row({ createdAt: undefined })), null);
  });

  it("turns a fractional or negative count into 0", () => {
    const summary = adminV2MemberSummary(
      row({ conversion_count: 1.5, withdrawal_count: -1 }),
    );
    assert.equal(summary?.counts.conversions, 0);
    assert.equal(summary?.counts.withdrawals, 0);
  });

  it("does not copy a phone string that was stuffed into a flag", () => {
    const phone = "+66812345678";
    const summary = adminV2MemberSummary(
      row({
        phone_verified: phone,
        verified_phone_e164: phone,
        deletion_scheduled_for: "2026-09-01T00:00:00.000Z",
      }),
    );

    assert.equal(summary?.flags.phone_verified, false);
    assert.equal(summary?.flags.deletion_scheduled, false);
    assert.equal(JSON.stringify(summary).includes(phone), false);
    assert.equal(
      JSON.stringify(summary).includes("2026-09-01T00:00:00.000Z"),
      false,
    );
  });

  it("drops a country label instead of copying it", () => {
    const summary = adminV2MemberSummary(row({ market: "Vietnam" }));
    assert.equal(summary?.market, null);
    assert.equal(JSON.stringify(summary).includes("Vietnam"), false);
  });
});
