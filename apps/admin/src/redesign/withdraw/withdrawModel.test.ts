import { describe, expect, it } from "vitest";

import type { DataWithdrawsList } from "@/types/api";

import {
  amountLines,
  isOpenRequest,
  manualPayoutTuple,
  memberName,
  memberWords,
  orderLine,
  payToLines,
  payToSummary,
  payoutKind,
  withdrawBoardPill,
  withdrawDisplayStatus,
  withdrawPill,
} from "./withdrawModel";
import {
  approvedBank,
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
    });
  });

  it("given a crypto row > then its own token, never THB", () => {
    const lines = amountLines(manualCrypto);
    expect(lines.transfer).toBe("45.00 USDC");
    expect(lines.feeWorking).toBe("");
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
      },
      {
        label: "Account name (TH)",
        value: "สมชาย ใจดี",
        copyLabel: "Copy account name (TH)",
      },
      {
        label: "Account name (EN)",
        value: "Somchai Jaidee",
        copyLabel: "Copy account name (EN)",
      },
    ]);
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
