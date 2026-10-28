/**
 * Sample withdrawal rows for the Page 2 tests: the guide's sample members,
 * example.com emails and the board's amounts. Test-only.
 */
import type { DataWithdrawsList, WithdrawSummary } from "@/types/api";

const base = {
  address: "",
  amount_net: 0,
  percent_fee: 0,
  tx_hash: "",
  conversion_id: [],
  updatedAt: new Date("2026-10-14T03:00:00.000Z"),
  __v: 0,
  slip_file: "",
  market: "TH",
};

export const pendingBank: DataWithdrawsList = {
  ...base,
  _id: "w-pending",
  user_id: {
    _id: "66f1c2a9e4b07d3a1c5e8f20",
    username: "somchai.p",
    email: "somchai@example.com",
    address: "",
  },
  account_number: "0123456789",
  account_name: "สมชาย ใจดี | Somchai Jaidee",
  bank_name: "Kasikorn Bank",
  amount_total: 1500,
  mycashback_companion: { amount_total: 500 },
  withdraw_fee_base: 30,
  withdraw_fee_discount: 10,
  withdraw_fee_final: 20,
  coupon_code: "WDFEE10",
  currency: "THB",
  status: "pending",
  method: "bank_transfer",
  createdAt: new Date("2026-10-14T02:12:00.000Z"),
};

export const awaitingBank: DataWithdrawsList = {
  ...base,
  _id: "w-awaiting",
  user_id: {
    _id: "670a8b13c2d94e5f6a7b8c90",
    username: "nicha.w",
    email: "nicha@example.com",
    address: "",
  },
  account_number: "1357913579",
  account_name: "Nicha Wongsa",
  bank_name: "SCB",
  amount_total: 820,
  withdraw_fee_final: 20,
  currency: "THB",
  status: "awaiting_payout_details",
  method: "bank_transfer",
  payout_correction_fields: ["account_name"],
  payout_correction_note: "The bank shows another name.",
  payout_correction_requested_at: "2026-10-13T13:10:00.000Z",
  createdAt: new Date("2026-10-13T11:05:00.000Z"),
};

export const RECIPIENT = "0x7a3f9b2c4d5e6f708192a3b4c5d6e7f8091a2c91";

export const manualCrypto: DataWithdrawsList = {
  ...base,
  _id: "w-crypto",
  user_id: {
    _id: "6702f4d1a8b3c6e9d0f1a2b3",
    username: "arthit.k",
    email: "arthit@example.com",
    address: "",
  },
  address: RECIPIENT,
  account_number: "",
  account_name: "",
  bank_name: "",
  amount_total: 46,
  amount_net: 45,
  withdraw_fee_final: 1,
  currency: "USDC",
  chain: "CELO",
  withdraw_mode: "manual",
  status: "pending",
  method: "minipay_manual",
  createdAt: new Date("2026-10-12T14:33:00.000Z"),
};

export const approvedBank: DataWithdrawsList = {
  ...base,
  _id: "w-approved",
  user_id: {
    _id: "66e9a0b1c2d3e4f5a6b7c8d9",
    username: "mali.t",
    email: "mali@example.com",
    address: "",
  },
  account_number: "0812345678",
  account_name: "Mali Thongdee",
  bank_name: "PromptPay (Phone)",
  amount_total: 1200,
  withdraw_fee_final: 20,
  currency: "THB",
  status: "approved",
  method: "bank_transfer",
  slip_file: "slips/transfer-slip.jpg",
  createdAt: new Date("2026-10-11T07:20:00.000Z"),
};

export const rejectedBank: DataWithdrawsList = {
  ...base,
  _id: "w-rejected",
  user_id: {
    _id: "66d8b7a6c5d4e3f2a1b0c9d8",
    username: "krit.n",
    email: "krit@example.com",
    address: "",
  },
  account_number: "5550001112",
  account_name: "Somsak Nakorn",
  bank_name: "SCB",
  amount_total: 520,
  withdraw_fee_final: 20,
  currency: "THB",
  status: "rejected",
  method: "bank_transfer",
  rejection_reason: "Account name does not match the member's name.",
  createdAt: new Date("2026-10-10T01:02:00.000Z"),
};

export const PAID_TX = `0x${"5f2c8a1e".repeat(8)}`;

export const paidCrypto: DataWithdrawsList = {
  ...base,
  _id: "w-paid",
  user_id: {
    _id: "66c7a6b5c4d3e2f1a0b9c8d7",
    username: "ton.c",
    email: "ton@example.com",
    address: "",
  },
  address: "0x19c4e7a2b5d8f0a3c6e9b2d5f8a1c4e7b0d3f6a9",
  account_number: "",
  account_name: "",
  bank_name: "",
  amount_total: 31,
  amount_net: 30,
  withdraw_fee_final: 1,
  currency: "USDT",
  chain: "CELO",
  withdraw_mode: "manual",
  status: "paid",
  method: "minipay_manual",
  tx_hash: PAID_TX,
  createdAt: new Date("2026-10-09T05:40:00.000Z"),
};

export const returnedBank: DataWithdrawsList = {
  ...base,
  _id: "w-returned",
  user_id: {
    _id: "66b6a5b4c3d2e1f0a9b8c7d6",
    username: "dao.r",
    email: "dao@example.com",
    address: "",
  },
  account_number: "0011223344",
  account_name: "Dao Rungrot",
  bank_name: "Kasikorn Bank",
  amount_total: 2320,
  withdraw_fee_final: 20,
  currency: "THB",
  status: "returned",
  method: "bank_transfer",
  return_reason: "Bank reported the account as closed.",
  return_evidence_file: "returns/kbank-return.jpg",
  createdAt: new Date("2026-10-08T03:15:00.000Z"),
};

export const expiredBank: DataWithdrawsList & {
  payout_correction_expires_at?: string;
} = {
  ...base,
  _id: "w-expired",
  user_id: {
    _id: "66a5b4c3d2e1f0a9b8c7d6e5",
    username: "arun.w",
    email: "arun@example.com",
    address: "",
  },
  account_number: "4455667788",
  account_name: "Arun Wongsa",
  bank_name: "Bangkok Bank",
  amount_total: 660,
  withdraw_fee_final: 20,
  currency: "THB",
  status: "rejected",
  rejection_code: "payout_details_expired",
  method: "bank_transfer",
  payout_correction_fields: ["account_name"],
  payout_correction_requested_at: "2026-09-29T04:20:00.000Z",
  // The API's stored shape: midnight starting the next Bangkok day, so this is
  // the deadline the member was told, 14/10/2026.
  payout_correction_expires_at: "2026-10-14T17:00:00.000Z",
  createdAt: new Date("2026-09-28T09:00:00.000Z"),
};

export const summary: WithdrawSummary = {
  pending: {
    count: 3,
    totalThb: 7095,
    approx: true,
    oldestAt: "2026-10-12T14:33:00.000Z",
  },
  transferred: { count: 28, totalThb: 54920, approx: true },
  byMethod: [
    { key: "bank", count: 18, totalThb: 36420, approx: false },
    { key: "promptpay", count: 8, totalThb: 16520, approx: false },
    { key: "crypto", count: 2, totalThb: 1980, approx: true },
  ],
};
