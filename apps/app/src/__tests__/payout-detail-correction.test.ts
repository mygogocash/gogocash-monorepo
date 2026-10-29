import { describe, expect, it } from "vitest";

import {
  isAwaitingPayoutDetailsStatus,
  payoutCorrectionLastDay,
  selectAwaitingPayoutCorrections,
} from "@mobile/withdraw/payoutDetailCorrection";
import { translateCopy } from "@mobile/i18n/messages";

describe("selectAwaitingPayoutCorrections", () => {
  it("returns bank-transfer rows waiting on identifier correction", () => {
    const rows = selectAwaitingPayoutCorrections({
      withdrawList: [
        {
          _id: "w1",
          method: "bank_transfer",
          status: "awaiting_payout_details",
          account_number: "piriyatanaseth",
          account_name: "mr.kanapuchr",
          bank_name: "Krungthai",
          amount_net: 97.87,
          currency: "THB",
          payout_correction_fields: ["account_number"],
          payout_correction_note: "Use digits.",
        },
        {
          _id: "w2",
          method: "bank_transfer",
          status: "pending",
          account_number: "123",
        },
      ],
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: "w1",
      accountNumber: "piriyatanaseth",
      fields: ["account_number"],
      note: "Use digits.",
    });
  });

  it("ignores malformed payloads rather than throwing", () => {
    expect(selectAwaitingPayoutCorrections(null)).toEqual([]);
    expect(selectAwaitingPayoutCorrections({ withdrawList: [null] })).toEqual(
      [],
    );
  });
});

describe("isAwaitingPayoutDetailsStatus", () => {
  it("canonicalises padding and case", () => {
    expect(isAwaitingPayoutDetailsStatus("  Awaiting_Payout_Details ")).toBe(
      true,
    );
    expect(isAwaitingPayoutDetailsStatus("pending")).toBe(false);
  });
});

describe("payout-details deadline (#3473)", () => {
  const hold = {
    _id: "w1",
    method: "bank_transfer",
    status: "awaiting_payout_details",
    payout_correction_fields: ["account_number"],
    payout_correction_expires_at: "2026-11-24T17:00:00.000Z",
  };

  it("a hold carries its stored deadline; a returned transfer and an unstamped hold do not", () => {
    const rows = selectAwaitingPayoutCorrections({
      withdrawList: [
        hold,
        {
          _id: "w2",
          method: "bank_transfer",
          status: "returned",
          return_fixed_at: null,
          payout_correction_expires_at: "2026-11-24T17:00:00.000Z",
        },
        {
          _id: "w3",
          method: "bank_transfer",
          status: "awaiting_payout_details",
        },
      ],
    });

    expect(rows.map((row) => [row.id, row.expiresAt])).toEqual([
      ["w1", "2026-11-24T17:00:00.000Z"],
      ["w2", undefined],
      ["w3", undefined],
    ]);
  });

  it("the last day is the Bangkok day 1 ms before the earliest deadline", () => {
    const rows = selectAwaitingPayoutCorrections({
      withdrawList: [
        {
          ...hold,
          _id: "late",
          payout_correction_expires_at: "2026-11-30T17:00:00.000Z",
        },
        hold,
      ],
    });

    // 25 Nov 00:00 Bangkok is the first instant after 24 Nov.
    expect(payoutCorrectionLastDay(rows)).toBe("2026-11-24");
  });

  it("a deadline that is not a Bangkok midnight is read on the Bangkok calendar, not the UTC date", () => {
    // 20:00 UTC on 24 Nov is 03:00 on 25 Nov in Bangkok. A deadline at 17:00
    // UTC reads the same day with or without the +7 hours, so only an hour
    // like this one shows the offset is applied, and in the right direction.
    const rows = selectAwaitingPayoutCorrections({
      withdrawList: [
        { ...hold, payout_correction_expires_at: "2026-11-24T20:00:00.000Z" },
      ],
    });

    expect(payoutCorrectionLastDay(rows)).toBe("2026-11-25");
  });

  it("no usable deadline gives no last day", () => {
    expect(payoutCorrectionLastDay([])).toBeNull();
    expect(
      payoutCorrectionLastDay(
        selectAwaitingPayoutCorrections({
          withdrawList: [
            { ...hold, payout_correction_expires_at: "not-a-date" },
          ],
        }),
      ),
    ).toBeNull();
  });

  it("the deadline line is translated to Thai and Vietnamese and keeps its date", () => {
    const english =
      "Update your bank details by {date}. If they are not updated in time, the request ends and the full amount, including the fee, goes back to your balance.";

    expect(translateCopy(english, "th")).toBe(
      "โปรดอัปเดตข้อมูลบัญชีธนาคารภายในวันที่ {date} หากไม่อัปเดตทันเวลา คำขอจะสิ้นสุดลง และยอดเต็มจำนวน รวมค่าธรรมเนียม จะถูกคืนเข้ายอดเงินของคุณ",
    );
    expect(translateCopy(english, "vi")).toBe(
      "Hãy cập nhật thông tin ngân hàng chậm nhất vào ngày {date}. Nếu không cập nhật kịp thời, yêu cầu sẽ kết thúc và toàn bộ số tiền, kể cả phí, sẽ được hoàn vào số dư của bạn.",
    );
    expect(translateCopy(english, "th", { date: "24 พ.ย. 2569" })).toContain(
      "24 พ.ย. 2569",
    );
  });
});
