import { describe, expect, it } from "vitest";

import type { MissingOrderClaim } from "@gogocash/contracts";

import {
  claimLines,
  conversionLines,
  filterConversions,
  freezeLogLines,
  freezeState,
  walletStats,
  type ConversionInput,
} from "./memberWallet";

const at = (y: number, m: number, d: number, h = 0, min = 0) =>
  new Date(y, m - 1, d, h, min).toISOString();

describe("wallet stats (board 4A, owner, 25 Oct 2026)", () => {
  it("figures > earned, GoGoCash withdrawable, MyCashback, pending and rejected", () => {
    const stats = walletStats({
      totals: [
        { status: "approved", totalTHB: 9860.25 },
        { status: "pending", totalTHB: 28.8 },
        { status: "rejected", totalTHB: 45 },
      ],
      ggcNet: 990.25,
      ggcPending: false,
      ggcError: false,
      frozen: false,
      mcb: {
        detail: {
          totalMyCashbackTHB: 2880,
          availableTHB: 380,
          withdrawnTHB: 2500,
          pendingTHB: 0,
        },
      },
    });
    expect(stats.earned).toBe("9,860.25 THB");
    expect(stats.ggc).toEqual({
      value: "990.25 THB",
      sub: "wallet not frozen",
    });
    expect(stats.mcb.value).toBe("380.00 THB");
    expect(stats.mcb.sub).toBe("left to withdraw");
    expect(stats.mcb.breakdown).toEqual([
      { label: "Total", value: "2,880.00 THB" },
      { label: "Withdrawn (paid)", value: "2,500.00 THB" },
      { label: "On hold (pending)", value: "0.00 THB" },
    ]);
    expect(stats.pending).toBe("28.80 THB");
    expect(stats.rejected).toBe("45.00 THB");
  });

  it("frozen > the withdrawable figure says so", () => {
    const stats = walletStats({
      totals: null,
      ggcNet: 10,
      ggcPending: false,
      ggcError: false,
      frozen: true,
      mcb: { isError: true },
    });
    expect(stats.ggc.sub).toBe("wallet frozen");
    expect(stats.earned).toBe("0.00 THB");
    expect(stats.mcb.value).toBe("Unavailable");
  });
});

const claim = (patch: Partial<MissingOrderClaim>): MissingOrderClaim =>
  ({
    id: "c1",
    merchantName: "Shopee",
    orderId: "2410-77310",
    orderAmount: 1850,
    purchaseDate: at(2026, 10, 8),
    submittedDate: at(2026, 10, 12, 18, 20),
    status: "pending",
    ...patch,
  }) as MissingOrderClaim;

describe("missing conversion claims", () => {
  it("new > the order, its amount, New and Submit to partner", () => {
    expect(claimLines([claim({})])).toEqual([
      {
        id: "c1",
        date: "12/10/2026",
        time: "18:20",
        merchant: "Shopee",
        order: "order 2410-77310 · bought 08/10/2026",
        amount: "1,850.00 THB",
        status: { label: "New", tone: "warning", sub: null },
        by: null,
        action: "submit",
        href: "/missing-orders?claim=c1",
      },
    ]);
  });

  it("submitted > waiting for the partner, who sent it and when, Open", () => {
    const [line] = claimLines([
      claim({
        status: "under_review",
        partnerSubmittedByName: "nok.s",
        partnerSubmittedAt: at(2026, 10, 4, 9, 30),
      }),
    ]);
    expect(line?.status).toEqual({
      label: "Submitted",
      tone: "info",
      sub: "Waiting for the partner",
    });
    expect(line?.by).toEqual({ name: "nok.s", when: "04/10/2026 · 09:30" });
    expect(line?.action).toBe("open");
  });
});

const conversion = (patch: Partial<ConversionInput>): ConversionInput => ({
  conversion_id: 48577,
  offer_name: "Shopee",
  conversion_status: "approved",
  sale_amount: 2450,
  payout: 98,
  currency: "THB",
  datetime_conversion: at(2026, 10, 10, 14, 2),
  adv_sub1: "order 2410-88412",
  adv_sub2: "app",
  affiliate_remarks: "",
  ...patch,
});

describe("all conversions", () => {
  it("affiliate > the board's columns: id, offer and its line, earnings, date", () => {
    const [line] = conversionLines([conversion({})], 20, []);
    expect(line).toMatchObject({
      n: "1",
      id: "48577",
      offer: "Shopee",
      sub: "order 2410-88412 · app",
      type: { label: "Affiliate", tone: "neutral" },
      status: { label: "Approved", tone: "positive" },
      sale: "2,450.00",
      payout: "98.00",
      ggc: "29.40",
      user: "78.40",
      date: "10/10/2026",
      time: "14:02",
      note: "—",
    });
  });

  it("reward > the reason and giver under it, the reference as its note", () => {
    const [line] = conversionLines(
      [
        conversion({
          row_kind: "reward",
          reward_kind: "compensation",
          offer_name: "Extra cashback",
          sale_amount: 0,
          payout: 50,
          reason: "Cashback tracked late",
          reference: "Ticket 4790",
          given_by: "ploy.k",
        }),
      ],
      20,
      [],
    );
    expect(line).toMatchObject({
      offer: "Compensation",
      sub: "Cashback tracked late · given by ploy.k",
      type: { label: "Compensation", tone: "violet" },
      sale: "—",
      ggc: "0.00",
      user: "50.00",
      note: "Ticket 4790",
    });
  });

  it("claims > a rejected claim is its own row; an approved one notes its conversion", () => {
    const lines = conversionLines(
      [conversion({ conversion_id: 48390, offer_name: "Agoda" })],
      20,
      [
        claim({
          id: "r1",
          merchantName: "Lazada",
          orderId: "LZ-5521740",
          orderAmount: 690,
          status: "rejected",
          rejectionReason: "order cancelled",
          partnerSubmittedByName: "ploy.k",
          resolvedAt: at(2026, 9, 30, 10, 15),
        }),
        claim({
          id: "a1",
          status: "approved",
          partnerSubmittedByName: "nok.s",
          trackedConversions: [
            {
              conversionId: "48390",
              status: "approved",
              offerName: "Agoda",
              convertedAt: null,
            },
          ],
        }),
      ],
    );
    expect(lines).toHaveLength(2);
    expect(lines[0]?.note).toBe("From missing claim · submitted by nok.s");
    expect(lines[1]).toMatchObject({
      id: "—",
      offer: "Lazada",
      sub: "missing claim · order LZ-5521740 · submitted by ploy.k",
      type: { label: "Missing claim", tone: "neutral" },
      status: { label: "Rejected", tone: "danger" },
      sale: "690.00",
      payout: "—",
      user: "0.00",
      note: "Partner: order cancelled",
    });
  });

  it("filters > type, status, the date window and a search", () => {
    const now = new Date(2026, 9, 25);
    const lines = conversionLines(
      [
        conversion({}),
        conversion({
          conversion_id: 1,
          offer_name: "Klook",
          conversion_status: "rejected",
          datetime_conversion: at(2025, 1, 1),
        }),
      ],
      20,
      [],
    );
    const none = { type: "", status: "", period: "All time", search: "" };
    expect(
      filterConversions(lines, { ...none, period: "Last 6 months" }, now),
    ).toHaveLength(1);
    expect(
      filterConversions(lines, { ...none, status: "Rejected" }, now),
    ).toHaveLength(1);
    expect(
      filterConversions(lines, { ...none, type: "Affiliate" }, now),
    ).toHaveLength(2);
    expect(
      filterConversions(lines, { ...none, search: "klook" }, now),
    ).toHaveLength(1);
    expect(
      filterConversions(lines, { ...none, search: "48577" }, now),
    ).toHaveLength(1);
  });

  it("a take-back line and a restore line are their own rows, signed, never rewards (#3107)", () => {
    const takeBack = {
      _id: "adj-1",
      row_kind: "partner_reversal",
      partner_reversal_kind: "take_back",
      conversion_id: "900001",
      offer_name: "Lazada",
      reason: "Lazada notice: Order was cancelled or returned",
      conversion_status: "approved",
      payout: -50,
      sale_amount: 0,
      currency: "THB",
      datetime_conversion: "2026-10-29T03:00:00.000Z",
    };
    const restore = {
      ...takeBack,
      _id: "adj-2",
      partner_reversal_kind: "restore",
      payout: 50,
      reason: "Lazada notice: confirmed again",
      datetime_conversion: "2026-11-05T03:00:00.000Z",
    };

    const lines = conversionLines([takeBack, restore], 30, []);

    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({
      key: "pr-adj-2",
      type: { label: "Restore", tone: "plus" },
      status: { label: "Restored", tone: "positive" },
      offer: "Lazada",
      sub: "Lazada notice: confirmed again",
      ggc: "0.00",
    });
    expect(lines[1]).toMatchObject({
      key: "pr-adj-1",
      type: { label: "Take-back", tone: "danger" },
      status: { label: "Taken back", tone: "danger" },
      sub: "Lazada notice: Order was cancelled or returned",
      ggc: "0.00",
    });
    expect(lines[1]?.user).toBe(lines[1]?.payout);
    expect(lines[1]?.user.startsWith("-")).toBe(true);
  });

  /*
   * 18B (#4812, R119): an inviter's referral bonus take-back or give-back line
   * is titled for what it is: never its offer name ("Referral bonus", the API's
   * label, or a shop), never the partner's Take-back or Restore. A partner's
   * line beside it reads exactly as before.
   */
  it("a referral bonus take-back and give-back line are titled for what they are; a partner's line is unchanged (18B, R119)", () => {
    const takenBack = {
      _id: "adj-r1",
      row_kind: "partner_reversal",
      partner_reversal_kind: "take_back",
      partner_reversal_subject: "referral_bonus",
      conversion_id: "4419023",
      offer_name: "Referral bonus",
      reason:
        "Referral bonus taken back: the friend's order 4419023 was rejected",
      conversion_status: "approved",
      payout: -32,
      sale_amount: 0,
      currency: "THB",
      datetime_conversion: "2026-10-29T03:00:00.000Z",
    };
    const givenBack = {
      ...takenBack,
      _id: "adj-r2",
      partner_reversal_kind: "restore",
      reason: undefined,
      payout: 32,
      datetime_conversion: "2026-10-30T03:00:00.000Z",
    };
    const partner = {
      ...takenBack,
      _id: "adj-p1",
      partner_reversal_subject: undefined,
      offer_name: "Lazada",
      reason: "Lazada notice: Order was cancelled or returned",
      payout: -50,
      datetime_conversion: "2026-10-28T03:00:00.000Z",
    };

    const lines = conversionLines([takenBack, givenBack, partner], 30, []);

    expect(lines.map((line) => line.key)).toEqual([
      "pr-adj-r2",
      "pr-adj-r1",
      "pr-adj-p1",
    ]);
    expect(lines[0]).toMatchObject({
      offer: "Referral bonus given back",
      sub: "",
      // founder, 1 Nov 2026, #4812: short pill words; the offer keeps the title.
      type: { label: "Bonus given back", tone: "plus" },
      status: { label: "Given back", tone: "positive" },
      payout: "32.00",
      ggc: "0.00",
      user: "32.00",
    });
    expect(lines[1]).toMatchObject({
      offer: "Referral bonus taken back",
      sub: "Referral bonus taken back: the friend's order 4419023 was rejected",
      type: { label: "Bonus taken back", tone: "danger" },
      status: { label: "Taken back", tone: "danger" },
      ggc: "0.00",
    });
    expect(lines[1]?.user).toBe(lines[1]?.payout);
    expect(lines[1]?.user.startsWith("-")).toBe(true);
    for (const line of lines.slice(0, 2)) {
      expect(
        [line.offer, line.sub, line.type.label, line.status.label].join(" "),
      ).not.toMatch(/Take-back|Restore|Partner notice/);
    }
    expect(lines[2]).toMatchObject({
      offer: "Lazada",
      sub: "Lazada notice: Order was cancelled or returned",
      type: { label: "Take-back", tone: "danger" },
      status: { label: "Taken back", tone: "danger" },
    });
    // R119: the type filter offers the referral bonus's lines under their own
    // words.
    const none = { type: "", status: "", period: "All time", search: "" };
    expect(
      filterConversions(
        lines,
        { ...none, type: "Bonus taken back" },
        new Date(2026, 10, 1),
      ).map((line) => line.key),
    ).toEqual(["pr-adj-r1"]);
  });

  it("an order with an open take-back reads Taken back", () => {
    const [line] = conversionLines(
      [conversion({ partner_reversal_open: true })],
      20,
      [],
    );

    expect(line?.status).toEqual({ label: "Taken back", tone: "danger" });
  });

  it("an order waiting for the partner's payment reads the waiting label in the warning tone (#4512 follow-up)", () => {
    const [line] = conversionLines(
      [conversion({ awaiting_partner_payment: true })],
      20,
      [],
    );

    expect(line?.status).toEqual({
      label: "Approved, waiting for partner payment",
      tone: "warning",
    });
  });
});

describe("wallet freeze", () => {
  const log = [
    {
      occurred_at: at(2026, 8, 13, 9, 2),
      action: "wallet.unfrozen" as const,
      reason: "Bank account check passed",
      actor_label: "ploy.k",
      actor_role: "approver",
    },
    {
      occurred_at: at(2026, 8, 12, 10, 14),
      action: "wallet.frozen" as const,
      reason: "Same bank account as another member",
      actor_label: "nok.s",
      actor_role: "approver",
    },
  ];

  it("status > not frozen, can withdraw, the last change in words", () => {
    expect(freezeState("active", log)).toEqual({
      frozen: false,
      status: "Not frozen",
      pill: { label: "Can withdraw", tone: "positive" },
      lastChange: "Unfrozen 13/08/2026 · 09:02 by ploy.k",
    });
    // The guide's status words have no "Can't withdraw": frozen is Frozen.
    expect(freezeState("frozen", []).pill).toEqual({
      label: "Frozen",
      tone: "danger",
    });
    expect(freezeState("frozen", []).lastChange).toBe("—");
  });

  it("log > date over time, the action pill, the reason, who and their role", () => {
    expect(freezeLogLines(log)[1]).toEqual({
      id: "1",
      date: "12/08/2026",
      time: "10:14",
      action: { label: "Frozen", tone: "danger" },
      reason: "Same bank account as another member",
      by: "nok.s · Approver",
    });
  });
});
