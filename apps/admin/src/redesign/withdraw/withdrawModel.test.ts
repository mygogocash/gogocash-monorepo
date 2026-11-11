import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DataWithdrawsList } from "@/types/api";

import {
  amountLines,
  awaitingStatusLines,
  isOpenRequest,
  manualPayoutTuple,
  memberName,
  memberWords,
  orderLine,
  payToLines,
  payToSummary,
  payoutExpiry,
  payoutKind,
  withdrawBoardPill,
  withdrawDisplayStatus,
  withdrawPill,
} from "./withdrawModel";
import {
  approvedBank,
  awaitingBank,
  manualCrypto,
  pendingBank,
  RECIPIENT,
} from "./withdrawFixtures";

describe("withdrawPill", () => {
  it.each([
    ["pending", "Pending"],
    ["awaiting_payout_details", "Awaiting details"],
    ["approved", "Approved"],
    ["paid", "Paid"],
    ["  Completed ", "Paid"],
    ["rejected", "Rejected"],
    ["returned", "Returned"],
    ["expired", "Expired"],
  ])("given %s > then the guide's %s pill", (raw, status) => {
    expect(withdrawPill(raw)).toEqual({ status });
  });

  it("given an unknown status > then its own words on the neutral pill, never a settled colour", () => {
    expect(withdrawPill("on_hold")).toEqual({
      label: "On hold",
      tone: "neutral",
    });
    expect(withdrawPill(undefined)).toEqual({
      label: "No status",
      tone: "neutral",
    });
  });

  it("only Pending and Awaiting details are open to a decision", () => {
    expect(isOpenRequest(" Pending")).toBe(true);
    expect(isOpenRequest("awaiting_payout_details")).toBe(true);
    expect(isOpenRequest("approved")).toBe(false);
    expect(isOpenRequest("returned")).toBe(false);
  });
});

describe("payoutKind", () => {
  it("given a bank transfer to PromptPay > then promptpay, as the API groups it", () => {
    expect(payoutKind(approvedBank)).toBe("promptpay");
    expect(payoutKind(pendingBank)).toBe("bank");
    expect(payoutKind(manualCrypto)).toBe("crypto");
  });
});

describe("amountLines", () => {
  it("given GGC, MCB and a coupon fee > then the receipt lines, cut not rounded", () => {
    expect(amountLines(pendingBank)).toEqual({
      transfer: "1,980.00 THB",
      transferCopy: "1980.00",
      breakdown: "GGC 1,500.00 · MCB 500.00 · Fee 20.00",
      deducted: "2,000.00 THB",
      deductedFrom: "GGC 1,500.00 + MCB 500.00",
      fee: "− 20.00 THB",
      feeWorking: "30.00 fee − 10.00 coupon WDFEE10",
      coupon: "WDFEE10",
    });
  });

  it("given a crypto row > then its own token, never THB", () => {
    const lines = amountLines(manualCrypto);
    expect(lines.transfer).toBe("45.00 USDC");
    expect(lines.feeWorking).toBe("");
    expect(lines.coupon).toBe("");
  });

  it("given a coupon code but no discount > then no working line and no coupon to draw (#5862)", () => {
    const lines = amountLines({
      ...pendingBank,
      withdraw_fee_discount: 0,
      coupon_code: "WDFEE10",
    });
    expect(lines.feeWorking).toBe("");
    expect(lines.coupon).toBe("");
  });

  it("given a crypto row past 2 decimals > then six decimals on every amount line, cut (#3106 owner call 3)", () => {
    expect(
      amountLines({
        ...manualCrypto,
        amount_total: 10.5555,
        withdraw_fee_final: 0.335,
        withdraw_fee_base: 0.5,
        withdraw_fee_discount: 0.165,
        coupon_code: "HALF",
      }),
    ).toEqual({
      transfer: "10.2205 USDC",
      transferCopy: "10.2205",
      breakdown: "GGC 10.5555 · Fee 0.335",
      deducted: "10.5555 USDC",
      deductedFrom: "GGC 10.5555",
      fee: "− 0.335 USDC",
      feeWorking: "0.50 fee − 0.165 coupon HALF",
      coupon: "HALF",
    });
  });
});

describe("payToLines", () => {
  it("given a joined Thai | English account name > then each half is its own copyable line", () => {
    expect(payToLines(pendingBank)).toEqual([
      {
        label: "Bank name",
        value: "Kasikorn Bank",
        copyLabel: "Copy bank name",
      },
      {
        label: "Account number",
        value: "0123456789",
        mono: true,
        copyLabel: "Copy account number",
        personal: true,
      },
      {
        label: "Account name (TH)",
        value: "สมชาย ใจดี",
        copyLabel: "Copy account name (TH)",
        personal: true,
      },
      {
        label: "Account name (EN)",
        value: "Somchai Jaidee",
        copyLabel: "Copy account name (EN)",
        personal: true,
      },
    ]);
  });

  it("given a stored name that does not split into Thai and English > then the one Account name line is personal (#5862 round 3 M-1)", () => {
    const line = payToLines(awaitingBank).find(
      (l) => l.label === "Account name",
    );
    expect(line).toEqual({
      label: "Account name",
      value: "Nicha Wongsa",
      copyLabel: "Copy account name",
      personal: true,
    });
  });

  it("given a crypto payout > then network, token and the whole wallet", () => {
    expect(payToLines(manualCrypto).map((line) => line.value)).toEqual([
      "CELO",
      "USDC",
      RECIPIENT,
    ]);
    expect(payToSummary(manualCrypto)).toEqual({
      name: "MiniPay · USDC on CELO",
      reference: "0x7a3f…a2c91",
      copyValue: RECIPIENT,
      manual: true,
    });
  });
});

describe("orderLine (the Withdraw board's Transfer cell)", () => {
  it("given GoGoCash money with conversions > then the source and its IDs", () => {
    expect(orderLine({ ...approvedBank, conversion_id: [48211, 48230] })).toBe(
      "Order: GGC · Conversion IDs: 48211, 48230",
    );
  });

  it("given both wallets and no conversions > then both sources, no IDs", () => {
    expect(orderLine(pendingBank)).toBe("Order: GGC + MCB · No Conversion IDs");
  });

  it("given MyCashback money only > then MCB", () => {
    expect(
      orderLine({
        ...approvedBank,
        amount_total: 0,
        mycashback_companion: { amount_total: 2320 },
      }),
    ).toBe("Order: MCB · No Conversion IDs");
  });
});

describe("withdrawBoardPill (the Withdraw board's pill colours)", () => {
  it.each([
    ["pending", "Pending", "warning"],
    ["approved", "Approved", "positive"],
    ["paid", "Paid", "positive"],
    ["returned", "Returned", "returned"],
  ])("given %s > then %s on %s", (raw, label, tone) => {
    expect(withdrawBoardPill(raw)).toEqual({ label, tone });
  });

  it.each([
    [
      "rejected",
      "Rejected",
      "danger",
      "bg-[#FDEDE6] dark:bg-ggc-danger-soft text-ggc-danger",
    ],
    [
      "awaiting_payout_details",
      "Awaiting details",
      "info",
      "bg-[#EAF0FB] dark:bg-ggc-info-soft text-ggc-info",
    ],
  ])(
    "given %s > then %s in the board's own fill, kept out of the shared tokens",
    (raw, label, tone, toneClass) => {
      expect(withdrawBoardPill(raw)).toEqual({ label, tone, toneClass });
    },
  );

  it("given a status the board does not draw > then its words, neutral", () => {
    expect(withdrawBoardPill("on_hold")).toEqual({
      label: "On hold",
      tone: "neutral",
    });
  });
});

describe("memberName", () => {
  it("uses the username (D3 / #3667); blank or missing means the cell shows the ID alone", () => {
    expect(memberName(pendingBank)).toBe("somchai.p");
    expect(
      memberName({
        user_id: { ...pendingBank.user_id, username: " " },
      }),
    ).toBe("");
    expect(
      memberName({
        user_id: { ...pendingBank.user_id, username: "" },
      }),
    ).toBe("");
  });
});

describe("memberWords", () => {
  it("names the member in a sentence: the username, else the user ID, else 'the member'; never the email (#5014 review F1)", () => {
    expect(memberWords(pendingBank)).toBe("somchai.p");
    expect(
      memberWords({ user_id: { ...pendingBank.user_id, username: " " } }),
    ).toBe("66f1c2a9e4b07d3a1c5e8f20");
    // A request whose member is gone: the list shows "Deleted member".
    const gone = { user_id: null } as unknown as Pick<
      DataWithdrawsList,
      "user_id"
    >;
    expect(memberWords(gone)).toBe("the member");
  });
});

describe("manualPayoutTuple", () => {
  it("given a valid manual CELO payout > then the tuple the API checks", () => {
    expect(manualPayoutTuple(manualCrypto)).toEqual({
      chain: "CELO",
      currency: "USDC",
      amount: 45,
      recipient: RECIPIENT,
    });
  });

  it.each([
    ["another chain", { chain: "ETH" }],
    ["an unknown token", { currency: "DAI" }],
    ["no amount", { amount_net: 0 }],
    ["a short wallet", { address: "0x1234" }],
  ])("given %s > then null, so it cannot be marked paid", (_, patch) => {
    expect(manualPayoutTuple({ ...manualCrypto, ...patch })).toBeNull();
  });
});

describe("withdrawDisplayStatus > the expiry job's rejection reads Expired (#3473, #4356)", () => {
  it("given rejected with payout_details_expired > then expired, and the pill reads Expired", () => {
    const row = {
      status: "rejected",
      rejection_code: "payout_details_expired",
    };
    expect(withdrawDisplayStatus(row)).toBe("expired");
    expect(withdrawBoardPill(withdrawDisplayStatus(row)).label).toBe("Expired");
  });

  it("given the stored word in another case > then still expired", () => {
    expect(
      withdrawDisplayStatus({
        status: " Rejected ",
        rejection_code: "payout_details_expired",
      }),
    ).toBe("expired");
  });

  it("given an admin's rejection > then rejected", () => {
    expect(withdrawDisplayStatus({ status: "rejected" })).toBe("rejected");
  });

  it("given the code on a request that is not rejected > then its own status", () => {
    expect(
      withdrawDisplayStatus({
        status: "pending",
        rejection_code: "payout_details_expired",
      }),
    ).toBe("pending");
  });
});

/**
 * #3473 / #4356: the payout-details countdown reads the deadline the daily
 * expiry job stored, never the ask plus 15 days. The job stamps it at its first
 * run after the ask (06:10 Bangkok), 15 days on and moved to the end of that
 * Bangkok day, so it stores the next Bangkok midnight (17:00Z). An ask at 20:10
 * on 13/10 is stamped on 14/10, so its last day is 29/10, a day later than the
 * ask plus 15 days.
 */
const ASKED = "2026-10-13T13:10:00.000Z"; // 20:10 in Bangkok
const DEADLINE = "2026-10-29T17:00:00.000Z"; // midnight starting 30/10 in Bangkok

describe("payoutExpiry > the stored deadline on Bangkok days (#3473, #4356)", () => {
  beforeEach(() => {
    vi.stubEnv("TZ", "Asia/Bangkok");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const awaiting = {
    payout_correction_requested_at: ASKED,
    payout_correction_expires_at: DEADLINE,
  };

  it("given a stored deadline > then the last day is the Bangkok day before it, and the countdown counts Bangkok days to it", () => {
    expect(
      payoutExpiry(awaiting, new Date("2026-10-14T03:00:00.000Z")),
    ).toEqual({
      countdown: "Expires in 15 days",
      lastDay: "29/10/2026",
      askedAt: "13/10/2026 20:10",
    });
  });

  it.each([
    [
      "the day before the last day",
      "2026-10-28T03:00:00.000Z",
      "Expires in 1 day",
    ],
    ["the last day, at midnight", "2026-10-28T17:00:00.000Z", "Expires today"],
    [
      "the last day, at 23:59 in Bangkok",
      "2026-10-29T16:59:00.000Z",
      "Expires today",
    ],
    [
      "the first instant after it",
      "2026-10-29T17:00:00.000Z",
      "Deadline passed",
    ],
    ["a week after it", "2026-11-05T03:00:00.000Z", "Deadline passed"],
  ])("given %s > then %s", (_, now, countdown) => {
    expect(payoutExpiry(awaiting, new Date(now))?.countdown).toBe(countdown);
  });

  it("given no stored deadline > then the ask alone, with no countdown and no date, never one computed from the ask", () => {
    const now = new Date("2026-10-14T03:00:00.000Z");
    expect(
      payoutExpiry({ payout_correction_requested_at: ASKED }, now),
    ).toEqual({ countdown: null, lastDay: null, askedAt: "13/10/2026 20:10" });
    expect(
      payoutExpiry(
        {
          payout_correction_requested_at: ASKED,
          payout_correction_expires_at: null,
        },
        now,
      ),
    ).toEqual({ countdown: null, lastDay: null, askedAt: "13/10/2026 20:10" });
  });

  it("given neither date > then null, so nothing is drawn", () => {
    expect(payoutExpiry({})).toBeNull();
  });

  it.each(["Asia/Tokyo", "America/Los_Angeles", "UTC"])(
    "given a viewer in %s > then the same last day and countdown the member was told",
    (zone) => {
      vi.stubEnv("TZ", zone);
      expect(
        payoutExpiry(awaiting, new Date("2026-10-29T16:30:00.000Z")),
      ).toMatchObject({ countdown: "Expires today", lastDay: "29/10/2026" });
    },
  );
});

describe("awaitingStatusLines > the list's Status lines (#3473, #4356)", () => {
  beforeEach(() => {
    vi.stubEnv("TZ", "Asia/Bangkok");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const now = new Date("2026-10-14T03:00:00.000Z");

  it("given an awaiting request with a stored deadline > then the countdown, then the day the member was asked", () => {
    expect(
      awaitingStatusLines(
        { ...awaitingBank, payout_correction_expires_at: DEADLINE },
        now,
      ),
    ).toEqual(["Expires in 15 days", "Asked 13/10/2026"]);
  });

  it("given an awaiting request with no stored deadline > then the ask day alone", () => {
    expect(
      awaitingStatusLines(
        { ...awaitingBank, payout_correction_expires_at: undefined },
        now,
      ),
    ).toEqual(["Asked 13/10/2026"]);
  });

  it("given an awaiting request with neither date > then no lines", () => {
    expect(
      awaitingStatusLines(
        {
          ...awaitingBank,
          payout_correction_requested_at: undefined,
          payout_correction_expires_at: undefined,
        },
        now,
      ),
    ).toEqual([]);
  });

  it.each([
    ["pending (the member fixed their details)", { status: "pending" }],
    ["approved", { status: "approved" }],
    ["rejected by an admin", { status: "rejected" }],
    [
      "ended by the expiry job",
      {
        status: "rejected",
        rejection_code: "payout_details_expired" as const,
      },
    ],
  ])("given a request %s that keeps both dates > then no lines", (_, patch) => {
    expect(
      awaitingStatusLines(
        {
          ...awaitingBank,
          ...patch,
          payout_correction_expires_at: DEADLINE,
        },
        now,
      ),
    ).toEqual([]);
  });
});
