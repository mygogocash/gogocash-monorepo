import { describe, expect, it } from "vitest";

import {
  formatWalletTxFailureReason,
  formatWalletTxInfo,
  formatWalletTxListInfo,
  mapListCheckToWalletTxRows,
  resolveFailedOrderReason,
} from "@mobile/api/walletTransactions";
import { translateCopy } from "@mobile/i18n/messages";

/**
 * #3052 — a failed Shopee order showed Involve's own note on the conversion,
 * "Not match with advertiser report", where the product name goes, in English
 * for a Thai member. The note is partner jargon (and, on a conversion an admin
 * added, an internal remark), so it must never reach the screen: the row says
 * why it failed in the member's language instead: the short form in the
 * design-guide Wallet list, the full reason on its detail sheet and on the
 * legacy list.
 */

const ADVERTISER_REPORT_REASON =
  "The store did not confirm this order in its sales report (e.g. cancelled/returned, or another link was clicked before payment)";
const FALLBACK_REASON = "The store did not confirm this order";

// The row from the member's screenshot, as list-check returns it.
const rejectedShopee = (o: Record<string, unknown> = {}) => ({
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

const thai = (
  english: string,
  values?: Readonly<Record<string, string | number>>,
) => translateCopy(english, "th", values);

describe("failed order reason > the partner's note never renders as the product", () => {
  it("keeps the note out of the info line and says why in plain words", () => {
    const row = rowFor(rejectedShopee());
    expect(row.status).toBe("failed");
    expect(row.info).toBe("");
    expect(row.failureReason).toBe(ADVERTISER_REPORT_REASON);
    expect(formatWalletTxInfo(row, (s) => s)).not.toContain("advertiser");
    expect(formatWalletTxFailureReason(row, (s) => s)).toBe(
      ADVERTISER_REPORT_REASON,
    );
    // The compact list line is the short form, so the time still fits beside it.
    expect(formatWalletTxListInfo(row, (s) => s)).toBe(FALLBACK_REASON);
  });

  it("shows a Thai member the reason in Thai", () => {
    const row = rowFor(rejectedShopee());
    expect(formatWalletTxFailureReason(row, thai)).toBe(
      "ร้านค้าไม่พบคำสั่งซื้อนี้ในรายงานยอดขาย (เช่น ยกเลิก/คืนสินค้า หรือมีการคลิกลิงก์อื่นก่อนชำระเงิน)",
    );
    expect(formatWalletTxListInfo(row, thai)).toBe(
      "ร้านค้าไม่ยืนยันคำสั่งซื้อนี้",
    );
  });

  it("recognises the known note whatever its casing, spacing or trailing full stop", () => {
    for (const note of [
      "not match with advertiser report",
      "  Not  match with Advertiser   Report. ",
      "NOT MATCH WITH ADVERTISER REPORT",
    ]) {
      expect(
        resolveFailedOrderReason(rejectedShopee({ affiliate_remarks: note })),
      ).toBe(ADVERTISER_REPORT_REASON);
    }
  });

  it("falls back to a generic reason for a note it does not know, never the raw note", () => {
    const row = rowFor(
      rejectedShopee({
        affiliate_remarks: "Invalid transaction per advertiser",
      }),
    );
    expect(row.failureReason).toBe(FALLBACK_REASON);
    expect(row.info).toBe("");
    expect(formatWalletTxFailureReason(row, thai)).toBe(
      "ร้านค้าไม่ยืนยันคำสั่งซื้อนี้",
    );
  });

  it("treats an admin's internal remark on a rejected conversion as a note, not a product", () => {
    const row = rowFor(
      rejectedShopee({
        affiliate_remarks: "Duplicate of ticket 4512, customer complained",
      }),
    );
    expect(row.failureReason).toBe(FALLBACK_REASON);
    expect(
      `${row.info} ${formatWalletTxListInfo(row, (s) => s)} ${formatWalletTxFailureReason(row, (s) => s)}`,
    ).not.toContain("ticket");
  });

  it("covers every ended status: failed, cancelled, declined-then-quarantined and reversed", () => {
    for (const status of [
      "failed",
      "cancelled",
      "reversed",
      "Rejected",
      " REJECTED ",
    ]) {
      expect(
        rowFor(rejectedShopee({ conversion_status: status })).failureReason,
      ).toBe(ADVERTISER_REPORT_REASON);
    }
    const quarantinedRejected = rowFor(
      rejectedShopee({
        conversion_status: "quarantined",
        original_conversion_status: "declined",
      }),
    );
    expect(quarantinedRejected.statusLabel).toBe("Failed");
    expect(quarantinedRejected.failureReason).toBe(ADVERTISER_REPORT_REASON);
  });

  it("keeps the product title from adv_sub beside the reason", () => {
    const row = rowFor(
      rejectedShopee({ adv_sub3: "Thick 4-ply tissue paper" }),
    );
    expect(row.info).toBe("Thick 4-ply tissue paper");
    expect(formatWalletTxInfo(row, (s) => s)).toBe("Thick 4-ply tissue paper");
    expect(row.failureReason).toBe(ADVERTISER_REPORT_REASON);
    expect(formatWalletTxListInfo(row, (s) => s)).toBe(FALLBACK_REASON);
  });

  it("never passes the known note off as a product, even on a row that is not failed", () => {
    for (const status of ["pending", "approved", "declined"]) {
      const row = rowFor(rejectedShopee({ conversion_status: status }));
      expect(row.info, status).toBe("");
      expect(row.failureReason, status).toBeUndefined();
    }
  });
});

describe("failed order reason > rows that must not get one", () => {
  it("leaves a failed row with no note as it was", () => {
    const row = rowFor(rejectedShopee({ affiliate_remarks: "" }));
    expect(row.failureReason).toBeUndefined();
    expect(row.info).toBe("");
    expect(row.identifiers).toEqual([
      { title: "Conversion ID", value: "763322654" },
    ]);
  });

  it("does not invent a store rejection from an order code in the remark", () => {
    const row = rowFor(rejectedShopee({ affiliate_remarks: "CPTH7021801875" }));
    expect(row.failureReason).toBeUndefined();
    expect(row.identifiers).toContainEqual({
      title: "Order ID",
      value: "CPTH7021801875",
    });
  });

  it("never blames the store for a hold that is our own review, and keeps its product title (#991)", () => {
    for (const original of ["pending", "approved"]) {
      const row = rowFor(
        rejectedShopee({
          conversion_status: "quarantined",
          original_conversion_status: original,
          affiliate_remarks: "Samsung Galaxy S24 Ultra 256GB",
        }),
      );
      expect(row.statusLabel, original).toBe("Pending");
      expect(row.failureReason, original).toBeUndefined();
      expect(row.info, original).toBe("Samsung Galaxy S24 Ultra 256GB");
    }
  });

  it("hides the known note on a hold as well", () => {
    const row = rowFor(
      rejectedShopee({
        conversion_status: "quarantined",
        original_conversion_status: "pending",
      }),
    );
    expect(row.failureReason).toBeUndefined();
    expect(row.info).toBe("");
  });

  it("leaves pending and approved rows alone (#991 product titles still show)", () => {
    for (const status of ["pending", "approved"]) {
      const row = rowFor(
        rejectedShopee({
          conversion_status: status,
          affiliate_remarks: "Wireless Earbuds Pro",
        }),
      );
      expect(row.failureReason).toBeUndefined();
      expect(row.info).toBe("Wireless Earbuds Pro");
      expect(formatWalletTxListInfo(row, (s) => s)).toBe(
        "Wireless Earbuds Pro",
      );
    }
  });

  it("never gives a minted payout a store reason", () => {
    const row = rowFor(
      rejectedShopee({
        offer_name: "referral_bonus_conversion",
        offer_name_display: "",
      }),
    );
    expect(row.brand).toBe("Referral bonus");
    expect(row.failureReason).toBeUndefined();
    expect(row.info).toBe("From a friend's purchase");
  });
});

describe("failed order reason > translations", () => {
  const AUTHORED = [
    ADVERTISER_REPORT_REASON,
    FALLBACK_REASON,
    // The earn-row fallbacks sat in the same slot with no catalog entry, so
    // they printed English for every locale too.
    "Order cancelled",
    "Awaiting store confirmation",
  ] as const;

  for (const locale of ["th", "vi"] as const) {
    it(`resolves every reason and earn-row fallback in ${locale}`, () => {
      const untranslated = AUTHORED.filter(
        (english) => translateCopy(english, locale) === english,
      );
      expect(untranslated).toEqual([]);
    });
  }

  it("uses the reviewed Thai for the generic reason", () => {
    expect(translateCopy(FALLBACK_REASON, "th")).toBe(
      "ร้านค้าไม่ยืนยันคำสั่งซื้อนี้",
    );
  });
});
