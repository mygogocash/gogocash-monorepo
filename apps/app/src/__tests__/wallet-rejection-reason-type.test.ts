import { describe, expect, it } from "vitest";

import {
  formatWalletTxFailureReason,
  formatWalletTxListInfo,
  mapListCheckToWalletTxRows,
  resolveFailedOrderReason,
} from "@mobile/api/walletTransactions";
import { translateCopy } from "@mobile/i18n/messages";

/**
 * #3131 — list-check now carries the server's reason type for a rejected
 * order. The wallet's #3052 reason reads it first, so a member is told why in
 * their own language without the app ever reading the partner's note; an API
 * from before #3131 still gets the #3052 note mapping.
 */

const ADVERTISER_REPORT_REASON =
  "The store did not confirm this order in its sales report (e.g. cancelled/returned, or another link was clicked before payment)";
const FALLBACK_REASON = "The store did not confirm this order";

const rejected = (o: Record<string, unknown> = {}) => ({
  conversion_id: 763322654,
  offer_name: "Shopee TH - CPS",
  offer_name_display: "Shopee",
  payoutNew: 170.13,
  currency: "THB",
  conversion_status: "rejected",
  affiliate_remarks: "Not match with advertiser report",
  datetime_conversion: "2026-06-06T00:00:00.000Z",
  ...o,
});

const rowFor = (conversion: Record<string, unknown>) => {
  const [row] = mapListCheckToWalletTxRows({
    allConversions: [conversion],
    withdrawList: [],
  });
  return row;
};

describe("failed order reason > the server's reason type (#3131)", () => {
  it.each([
    ["cancelled_or_returned", "Order was cancelled or returned"],
    ["another_link", "Bought through another link or not tracked to us"],
    ["item_no_earn", "This item does not earn cashback"],
    ["repeat", "Repeat order"],
    // #5455 (owner wording B, 12 Nov 2026): the shop's own check, never named.
    ["shop_decided", "The store decided this order is outside its cashback terms"],
    // The type of the Involve note #3052 was written for keeps its reason.
    ["shop_cant_find", ADVERTISER_REPORT_REASON],
    ["other", FALLBACK_REASON],
  ] as const)(
    "says why for %s, whatever the partner's note says",
    (type, reason) => {
      const conversion = rejected({
        rejection_reason_type: type,
        affiliate_remarks: "Some other partner wording entirely",
      });
      expect(resolveFailedOrderReason(conversion)).toBe(reason);
      const row = rowFor(conversion);
      expect(row.failureReason).toBe(reason);
      // The compact list keeps the short form, as in #3052.
      expect(formatWalletTxListInfo(row, (s) => s)).toBe(FALLBACK_REASON);
    },
  );

  it("gives a type this build does not know the plain fallback", () => {
    expect(
      resolveFailedOrderReason(
        rejected({ rejection_reason_type: "added_next_year" }),
      ),
    ).toBe(FALLBACK_REASON);
  });

  it("says why even when the remark is an order code, because the server typed the order", () => {
    expect(
      resolveFailedOrderReason(
        rejected({
          affiliate_remarks: "QXK680118",
          rejection_reason_type: "cancelled_or_returned",
        }),
      ),
    ).toBe("Order was cancelled or returned");
  });

  it("falls back to the #3052 note mapping when the API sends no type", () => {
    expect(resolveFailedOrderReason(rejected())).toBe(ADVERTISER_REPORT_REASON);
    expect(
      resolveFailedOrderReason(rejected({ rejection_reason_type: null })),
    ).toBe(ADVERTISER_REPORT_REASON);
    expect(
      resolveFailedOrderReason(
        rejected({ affiliate_remarks: "Brand-new partner wording" }),
      ),
    ).toBe(FALLBACK_REASON);
  });

  it("gives an open order, a plain hold or a minted payout no reason, whatever the type", () => {
    for (const conversion of [
      rejected({
        conversion_status: "pending",
        rejection_reason_type: "repeat",
      }),
      rejected({
        conversion_status: "quarantined",
        original_conversion_status: "pending",
        rejection_reason_type: "repeat",
      }),
      rejected({
        offer_name: "referral_bonus_conversion",
        rejection_reason_type: "repeat",
      }),
    ]) {
      expect(resolveFailedOrderReason(conversion)).toBeNull();
    }
  });

  it.each([
    [
      "Order was cancelled or returned",
      "คำสั่งซื้อถูกยกเลิกหรือคืนสินค้า",
      "Đơn hàng đã bị hủy hoặc trả lại",
    ],
    [
      "Bought through another link or not tracked to us",
      "ซื้อผ่านลิงก์อื่น หรือระบบติดตามไม่ถึงเรา",
      "Mua qua liên kết khác hoặc không theo dõi được về chúng tôi",
    ],
    [
      "This item does not earn cashback",
      "รายการนี้ไม่มีแคชแบ็ก",
      "Mặt hàng này không được hoàn tiền",
    ],
    ["Repeat order", "คำสั่งซื้อซ้ำ", "Đơn hàng trùng"],
  ] as const)(
    "translates %s for Thai and Vietnamese members",
    (english, th, vi) => {
      expect(translateCopy(english, "th")).toBe(th);
      expect(translateCopy(english, "vi")).toBe(vi);
      expect(translateCopy(english, "en")).toBe(english);
    },
  );

  it("renders the typed reason in Thai on the row", () => {
    const row = rowFor(rejected({ rejection_reason_type: "item_no_earn" }));
    expect(
      formatWalletTxFailureReason(row, (s) => translateCopy(s, "th")),
    ).toBe("รายการนี้ไม่มีแคชแบ็ก");
  });
});
