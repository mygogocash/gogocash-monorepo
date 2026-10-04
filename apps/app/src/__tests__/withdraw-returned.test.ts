import { describe, expect, it } from "vitest";

import { ApiError } from "@mobile/api/client";
import {
  mapListCheckToWalletTxRows,
  type WalletTxRow,
} from "@mobile/api/walletTransactions";
import {
  PAYOUT_ACCOUNT_RETURNED_USER_COPY,
  userCopyForWithdrawFailure,
} from "@mobile/analytics/withdrawTelemetry";
import { translateCopy } from "@mobile/i18n/messages";
import {
  ACTIVITY_STATUS,
  buildActivityTimeline,
  resolveActivityStatus,
} from "@mobile/screens/v2/activity/activityModel";
import { supportSourceStatus } from "@mobile/screens/v2/activity/support/supportThreadModel";
import {
  PAYOUT_CORRECTION_METHOD_DUPLICATE_USER_COPY,
  isReturnedWithdrawStatus,
  payoutCorrectionErrorCopy,
  selectAwaitingPayoutCorrections,
} from "@mobile/withdraw/payoutDetailCorrection";

/*
 * #3113, founder decision Q2 (2026-10-03): when the bank sends a confirmed
 * transfer back, the member gets a full refund (fee included) and is asked to
 * fix the payout method. The server already puts the money back in Available;
 * these pin how the app shows the `returned` row and routes the member to the
 * existing correction panel.
 */

const returnedRow = (overrides: Record<string, unknown> = {}) => ({
  _id: "w-ret",
  method: "bank_transfer",
  status: "returned",
  account_number: "1234567890",
  account_name: "Somchai",
  bank_name: "KBank",
  amount_net: 500,
  currency: "THB",
  createdAt: "2026-10-01T03:00:00.000Z",
  payout_correction_fields: ["account_number"],
  ...overrides,
});

describe("wallet row for a returned transfer", () => {
  it.each(["returned", "  Returned  "])(
    "mapListCheckToWalletTxRows > given %p > then it is a Returned row in the Failed bucket, never success or pending",
    (status) => {
      const [row] = mapListCheckToWalletTxRows({
        allConversions: [],
        withdrawList: [returnedRow({ status })],
      });
      expect(row.kind).toBe("withdraw");
      expect(row.status).toBe("failed");
      expect(row.statusLabel).toBe("Returned");
    },
  );

  // Builds released before #3113 do not know `returned` and take this
  // unknown-status path: a plain Pending row, never a crash and never a claim
  // that the money arrived. The balance itself comes from the server, which
  // already counts the returned amount as Available.
  it("mapListCheckToWalletTxRows > given a withdraw status it does not know > then Pending, never Success", () => {
    const [row] = mapListCheckToWalletTxRows({
      allConversions: [],
      withdrawList: [returnedRow({ status: "some_future_status" })],
    });
    expect(row.kind).toBe("withdraw");
    expect(row.status).toBe("pending");
    expect(row.statusLabel).toBe("Pending");
    expect(
      selectAwaitingPayoutCorrections({
        withdrawList: [returnedRow({ status: "some_future_status" })],
      }),
    ).toEqual([]);
  });

  it("isReturnedWithdrawStatus > canonicalises padding and case", () => {
    expect(isReturnedWithdrawStatus(" RETURNED ")).toBe(true);
    expect(isReturnedWithdrawStatus("rejected")).toBe(false);
    expect(isReturnedWithdrawStatus(undefined)).toBe(false);
  });
});

describe("selectAwaitingPayoutCorrections with a returned transfer", () => {
  it("includes an unfixed returned bank transfer, marked as returned", () => {
    const rows = selectAwaitingPayoutCorrections({
      withdrawList: [
        returnedRow({ payout_correction_note: "Use an account in your name." }),
      ],
    });
    expect(rows).toEqual([
      {
        id: "w-ret",
        amountNet: 500,
        currency: "THB",
        accountNumber: "1234567890",
        accountName: "Somchai",
        bankName: "KBank",
        fields: ["account_number"],
        note: "Use an account in your name.",
        returned: true,
      },
    ]);
  });

  it("leaves out a returned transfer the member already fixed, and a non-bank one", () => {
    const rows = selectAwaitingPayoutCorrections({
      withdrawList: [
        returnedRow({ _id: "fixed", return_fixed_at: "2026-10-02T03:00:00.000Z" }),
        returnedRow({ _id: "crypto", method: "minipay_manual" }),
      ],
    });
    expect(rows).toEqual([]);
  });

  it("keeps an identifier hold as a hold, not a return", () => {
    const [row] = selectAwaitingPayoutCorrections({
      withdrawList: [
        { ...returnedRow(), _id: "hold", status: "awaiting_payout_details" },
      ],
    });
    expect(row.returned).toBe(false);
  });
});

describe("Activity v2 for a returned transfer", () => {
  const row = (partial: Partial<WalletTxRow>): WalletTxRow => ({
    amount: "-500.00",
    brand: "Withdraw",
    brandIsLabel: true,
    currency: "THB",
    dateLabel: "Oct 1, 2026",
    id: "wd-w-ret",
    identifiers: [],
    info: "KBank · ***7890",
    infoIsOrderId: false,
    infoIsStatusFallback: false,
    kind: "withdraw",
    status: "failed",
    statusLabel: "Returned",
    ts: Date.UTC(2026, 9, 1, 3),
    ...partial,
  });

  it("reads the mapper's Returned label as its own chip", () => {
    expect(resolveActivityStatus({ status: "failed", statusLabel: "Returned" })).toBe(
      "returned",
    );
    expect(ACTIVITY_STATUS.returned).toEqual({ label: "Returned", tone: "info" });
  });

  it("shows the payout, then the bank sending it back with the money in the balance", () => {
    expect(buildActivityTimeline(row({}))).toEqual([
      {
        id: "requested",
        title: "Withdrawal requested",
        state: "done",
        meta: { type: "date" },
      },
      { id: "paid", title: "Paid out", state: "done", meta: { type: "destination" } },
      {
        id: "returned",
        title: "Returned by your bank",
        state: "failed",
        meta: {
          type: "copy",
          english: "The full amount, including the fee, is back in your balance.",
        },
      },
    ]);
  });
});

describe("support context status for a returned transfer", () => {
  it("names it the way the API's status answer does, in Thai too", () => {
    const status = supportSourceStatus("withdrawal", " returned ");
    expect(status).toEqual({ label: "Returned by your bank", tone: "neutral" });
    // support-auto-reply.ts renders the same record as "ธนาคารตีกลับ".
    expect(translateCopy(status.label, "th")).toBe("ธนาคารตีกลับ");
  });
});

describe("withdraw refused because the account's last transfer came back", () => {
  it("maps PAYOUT_ACCOUNT_RETURNED to its own copy instead of the generic failure", () => {
    const refusal = new ApiError(
      "Your bank returned the last transfer to this account. Update your bank details in the GoGoCash app, or withdraw to a different account.",
      409,
      "PAYOUT_ACCOUNT_RETURNED",
    );
    expect(userCopyForWithdrawFailure(refusal)).toBe(PAYOUT_ACCOUNT_RETURNED_USER_COPY);
    // Any other 409 keeps the generic path.
    expect(userCopyForWithdrawFailure(new ApiError("Conflict", 409, "SOMETHING_ELSE"))).toBeNull();
  });
});

describe("payout correction refused for the corrected account", () => {
  it("maps the returned-account and duplicate-method refusals by code, and nothing else", () => {
    expect(
      payoutCorrectionErrorCopy(new ApiError("Conflict", 409, "PAYOUT_ACCOUNT_RETURNED")),
    ).toBe(PAYOUT_ACCOUNT_RETURNED_USER_COPY);
    expect(
      payoutCorrectionErrorCopy(new ApiError("Conflict", 409, "WITHDRAW_METHOD_DUPLICATE")),
    ).toBe(PAYOUT_CORRECTION_METHOD_DUPLICATE_USER_COPY);
    expect(payoutCorrectionErrorCopy(new ApiError("Conflict", 409, "SOMETHING_ELSE"))).toBeNull();
  });
});

describe("returned-transfer copy speaks Thai and Vietnamese (#3113)", () => {
  it.each([
    ["Returned", "ถูกตีกลับ", "Bị hoàn lại"],
    ["Returned by your bank", "ธนาคารตีกลับ", "Bị ngân hàng hoàn lại"],
    [
      "The full amount, including the fee, is back in your balance.",
      "ยอดเต็มจำนวน รวมค่าธรรมเนียม ได้คืนเข้ายอดเงินของคุณแล้ว",
      "Toàn bộ số tiền, kể cả phí, đã được hoàn vào số dư của bạn.",
    ],
    [
      "Your bank sent back a withdrawal. The full amount, including the fee, is back in your balance. Update your bank details before you withdraw again.",
      "ธนาคารตีกลับยอดถอนของคุณ ยอดเต็มจำนวน รวมค่าธรรมเนียม ได้คืนเข้ายอดเงินของคุณแล้ว อัปเดตข้อมูลบัญชีธนาคารก่อนถอนเงินอีกครั้ง",
      "Ngân hàng đã hoàn lại một khoản rút tiền của bạn. Toàn bộ số tiền, kể cả phí, đã được hoàn vào số dư của bạn. Hãy cập nhật thông tin ngân hàng trước khi rút tiền lại.",
    ],
    [
      "Bank details updated. You can withdraw again.",
      "อัปเดตข้อมูลบัญชีธนาคารแล้ว คุณถอนเงินได้อีกครั้ง",
      "Đã cập nhật thông tin ngân hàng. Bạn có thể rút tiền lại.",
    ],
    [
      "Transfers to more than one of your bank accounts came back. Fix each account in Payout Methods, or contact support.",
      "ธนาคารตีกลับยอดโอนไปยังบัญชีของคุณมากกว่าหนึ่งบัญชี แก้ไขแต่ละบัญชีได้ที่ช่องทางการรับเงิน หรือติดต่อฝ่ายสนับสนุน",
      "Ngân hàng đã hoàn lại khoản chuyển vào nhiều tài khoản ngân hàng của bạn. Hãy cập nhật từng tài khoản trong Phương thức nhận tiền, hoặc liên hệ bộ phận hỗ trợ.",
    ],
    [
      PAYOUT_ACCOUNT_RETURNED_USER_COPY,
      "ธนาคารตีกลับยอดโอนล่าสุดไปยังบัญชีนี้ อัปเดตข้อมูลบัญชีธนาคาร หรือถอนไปยังบัญชีอื่น",
      "Ngân hàng đã hoàn lại khoản chuyển gần nhất vào tài khoản này. Hãy cập nhật thông tin ngân hàng, hoặc rút tiền về một tài khoản khác.",
    ],
    [
      PAYOUT_CORRECTION_METHOD_DUPLICATE_USER_COPY,
      "ช่องทางรับเงินนี้ถูกบันทึกไว้แล้ว แก้ไขช่องทางเดิมหรือใช้บัญชีอื่น",
      "Phương thức rút tiền này đã được lưu. Hãy chỉnh sửa phương thức hiện có hoặc dùng tài khoản khác.",
    ],
  ])("pins Thai and Vietnamese for %s", (english, thai, vietnamese) => {
    expect(translateCopy(english, "th")).toBe(thai);
    expect(translateCopy(english, "vi")).toBe(vietnamese);
  });
});
