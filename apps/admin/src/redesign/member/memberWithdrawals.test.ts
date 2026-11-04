import { describe, expect, it } from "vitest";

import type { WithdrawList, WithdrawMethod } from "@/types/withdraw";

import {
  filterRequests,
  payoutMethodLines,
  requestLines,
  withdrawStats,
} from "./memberWithdrawals";

const at = (y: number, m: number, d: number, h = 0, min = 0) =>
  new Date(y, m - 1, d, h, min);

// Stored as "Thai | English" (BILINGUAL_ACCOUNT_NAME_SEPARATOR).
const request = (
  patch: Omit<Partial<WithdrawList>, "status"> & { status?: string },
): WithdrawList =>
  ({
    _id: "w1",
    address: "",
    account_number: "0123456789",
    account_name: "สมชาย ใจดี | Somchai Jaidee",
    bank_name: "Kasikorn Bank",
    amount_total: 2000,
    amount_net: 1980,
    percent_fee: 1,
    status: "pending",
    method: "bank_transfer",
    tx_hash: "",
    tx_hash_record: "",
    user_id: "u1",
    conversion_id: [],
    currency: "THB",
    mycashback_id: [],
    createdAt: at(2026, 10, 14, 9, 12),
    updatedAt: at(2026, 10, 14, 9, 12),
    __v: 0,
    slip_file: "",
    ...patch,
  }) as WithdrawList;

const user = { _id: "u1", username: "somchai.p", email: "s@example.com" };

// A GGC + MCB request: the list-check read returns the MCB leg as its own row
// pointing at its GoGoCash parent.
const ggcLeg = request({
  amount_total: 1500,
  amount_net: 1480,
  withdraw_fee_final: 20,
});
const mcbLeg = request({
  _id: "w1-mcb",
  amount_total: 500,
  amount_net: 500,
  mycashback_id: ["m1"],
  parent_withdraw_id: "w1",
});

describe("withdrawal figures (board 5A, owner, 25 Oct 2026)", () => {
  it("figures > open, rejected, returned and paid out, net, with their counts", () => {
    const stats = withdrawStats([
      request({}),
      request({
        _id: "w2",
        status: "rejected",
        amount_total: 520,
        amount_net: 500,
      }),
      request({
        _id: "w3",
        status: "returned",
        amount_total: 320,
        amount_net: 300,
      }),
      request({
        _id: "w4",
        status: "approved",
        amount_total: 2500,
        amount_net: 2480,
      }),
      request({
        _id: "w5",
        status: "approved",
        amount_total: 6890,
        amount_net: 6870,
      }),
    ]);
    expect(stats).toEqual({
      requested: {
        value: "1,980.00 THB",
        sub: "1 request · asked 2,000.00 THB",
      },
      rejected: { value: "500.00 THB", sub: "1 request" },
      returned: { value: "300.00 THB", sub: "1 request · back to the wallet" },
      withdrawn: { value: "9,350.00 THB", sub: "2 requests" },
    });
  });

  it("crypto request > kept out of the baht figure, counted beside it", () => {
    const crypto = {
      _id: "w9",
      method: "crypto",
      currency: "USDT",
      amount_total: 500,
      amount_net: 475,
    };
    expect(withdrawStats([request({}), request(crypto)]).requested).toEqual({
      value: "1,980.00 THB",
      sub: "1 request · asked 2,000.00 THB · 1 in USDT",
    });
    expect(withdrawStats([request(crypto)]).requested).toEqual({
      value: "0.00 THB",
      sub: "No THB requests · 1 in USDT",
    });
  });

  it("two-wallet request > counted once, both legs in the figures", () => {
    expect(withdrawStats([ggcLeg, mcbLeg]).requested).toEqual({
      value: "1,980.00 THB",
      sub: "1 request · asked 2,000.00 THB",
    });
  });

  it("none > zero and no requests", () => {
    expect(withdrawStats([]).requested).toEqual({
      value: "0.00 THB",
      sub: "No requests",
    });
  });
});

describe("payout methods", () => {
  it("methods > the bank, both names, the number, its kind and Default", () => {
    const methods: WithdrawMethod[] = [
      {
        _id: "m1",
        account_no: "0123456789",
        account_name: "สมชาย ใจดี | Somchai Jaidee",
        bank_name: "Kasikorn Bank",
        method: "bank_transfer",
        is_default: true,
      },
      {
        _id: "m2",
        account_no: "0812345678",
        account_name: "Somchai Jaidee",
        bank_name: "PromptPay (Phone)",
        method: "bank_transfer",
        address: "0812345678",
      },
    ];
    expect(payoutMethodLines(methods)).toEqual([
      {
        id: "m1",
        n: "1",
        bank: "Kasikorn Bank",
        name: "Somchai Jaidee",
        thai: "สมชาย ใจดี",
        number: "0123456789",
        method: "Bank transfer",
        isDefault: true,
      },
      {
        id: "m2",
        n: "2",
        bank: "PromptPay (Phone)",
        name: "Somchai Jaidee",
        thai: "",
        number: "0812345678",
        method: "PromptPay",
        isDefault: false,
      },
    ]);
  });
});

describe("withdrawal requests", () => {
  it("rows > wallet, amounts, the board pill, method, where it goes, slip, date", () => {
    const [line] = requestLines([request({})], user);
    expect(line).toMatchObject({
      id: "w1",
      n: "1",
      wallet: "GGC",
      requested: "2,000.00 THB",
      net: "1,980.00 THB",
      pill: { label: "Pending", tone: "warning" },
      method: "Bank transfer",
      // What the admin types into the bank app, each with its copy button
      // (owner, 25 Oct 2026).
      details: [
        { value: "Kasikorn Bank", copyLabel: "Copy bank name" },
        { value: "0123456789", mono: true, copyLabel: "Copy account number" },
        { value: "สมชาย ใจดี", copyLabel: "Copy account name (TH)" },
        { value: "Somchai Jaidee", copyLabel: "Copy account name (EN)" },
      ],
      slip: "N/A",
      date: "14/10/2026",
      time: "09:12",
      action: "Update",
    });
    expect(line?.row.user_id).toEqual({
      _id: "u1",
      address: "",
      email: "s@example.com",
      username: "somchai.p",
    });
  });

  it("awaiting details > says the member re-checks their withdrawal method, no reason (owner, 25 Oct 2026)", () => {
    const [awaiting] = requestLines(
      [request({ status: "awaiting_payout_details" })],
      user,
    );
    expect(awaiting?.statusNote).toBe(
      "Member to re-check their withdrawal method",
    );
    // Any other state carries no note.
    expect(requestLines([request({})], user)[0]?.statusNote).toBe("");
  });

  it("given a request the expiry job ended > then its pill reads Expired (#3473, #4356)", () => {
    const expired = {
      ...request({ status: "rejected" }),
      rejection_code: "payout_details_expired",
    } as WithdrawList;
    expect(requestLines([expired], user)[0]?.pill.label).toBe("Expired");
    expect(
      requestLines([request({ status: "rejected" })], user)[0]?.pill.label,
    ).toBe("Rejected");
  });

  it("settled MyCashback request > MCB, Attached, View", () => {
    const [line] = requestLines(
      [
        request({
          status: "approved",
          mycashback_id: ["m1"],
          slip_file: "slip.png",
        }),
      ],
      user,
    );
    expect(line).toMatchObject({
      wallet: "MCB",
      slip: "Attached",
      action: "View",
    });
  });

  it("two-wallet request > one row, GGC + MCB, both legs added up (owner, 25 Oct 2026)", () => {
    const lines = requestLines([ggcLeg, mcbLeg], user);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      id: "w1",
      wallet: "GGC + MCB",
      requested: "2,000.00 THB",
      net: "1,980.00 THB",
      action: "Update",
    });
    // The review panel reads both legs from the one row.
    expect(lines[0]?.row.mycashback_companion).toMatchObject({
      amount_total: 500,
    });
  });

  it("token request > a USDC row keeps six decimals on both amounts, cut; a baht row stays at satang (#3106 owner call 3)", () => {
    const [token] = requestLines(
      [
        request({
          currency: "USDC",
          method: "crypto",
          amount_total: 10.5555,
          amount_net: 10.2205,
          withdraw_fee_final: 0.335,
        }),
      ],
      user,
    );
    expect(token).toMatchObject({
      requested: "10.5555 USDC",
      net: "10.2205 USDC",
    });

    const [baht] = requestLines(
      [request({ amount_total: 10.5555, amount_net: 10.2205 })],
      user,
    );
    expect(baht).toMatchObject({ requested: "10.55 THB", net: "10.22 THB" });
  });

  it("two-wallet token request > one row, both USDC legs added at six decimals (#3106 owner call 3)", () => {
    const ggc = request({
      currency: "USDC",
      method: "crypto",
      amount_total: 10.5555,
      amount_net: 10.2205,
      withdraw_fee_final: 0.335,
    });
    const mcb = request({
      _id: "w1-mcb",
      currency: "USDC",
      method: "crypto",
      amount_total: 0.5,
      amount_net: 0.5,
      mycashback_id: ["m1"],
      parent_withdraw_id: "w1",
    });
    const lines = requestLines([ggc, mcb], user);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      wallet: "GGC + MCB",
      requested: "11.0555 USDC",
      net: "10.7205 USDC",
    });
  });

  it("wallet filter > a two-wallet request shows under GGC and under MCB", () => {
    const lines = requestLines([ggcLeg, mcbLeg], user);
    const none = { status: "", wallet: "", method: "", search: "" };
    const ids = (wallet: string) =>
      filterRequests(lines, { ...none, wallet }).map((line) => line.id);
    expect(ids("GGC")).toEqual(["w1"]);
    expect(ids("MCB")).toEqual(["w1"]);
  });

  it("filters > status, wallet, method and a search on bank, number or amount", () => {
    const lines = requestLines(
      [
        request({}),
        request({
          _id: "w2",
          status: "approved",
          mycashback_id: ["m1"],
          bank_name: "SCB",
          account_number: "5550001112",
          amount_total: 2500,
          amount_net: 2480,
        }),
      ],
      user,
    );
    const none = { status: "", wallet: "", method: "", search: "" };
    expect(filterRequests(lines, { ...none, status: "Approved" })).toHaveLength(
      1,
    );
    expect(filterRequests(lines, { ...none, wallet: "MCB" })).toHaveLength(1);
    expect(
      filterRequests(lines, { ...none, search: "5550001112" }),
    ).toHaveLength(1);
    expect(filterRequests(lines, { ...none, search: "1,980" })).toHaveLength(1);
  });
});
