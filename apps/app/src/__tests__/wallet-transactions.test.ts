import { describe, expect, it } from "vitest";

import {
  formatWalletTxInfo,
  isListCheckResponse,
  looksLikeOrderId,
  looksLikeProductTitle,
  mapListCheckToWalletTxRows,
  resolveConversionOrderId,
  resolveConversionProductTitle,
  resolveEarnInfo,
} from "@mobile/api/walletTransactions";

const conv = (o: Record<string, unknown>) => ({
  conversion_id: 1,
  offer_name: "Nike",
  payoutNew: 120,
  currency: "THB",
  conversion_status: "approved",
  datetime_conversion: "2026-03-28T00:00:00.000Z",
  ...o,
});

const wd = (o: Record<string, unknown>) => ({
  _id: "w1",
  amount_net: 500,
  currency: "THB",
  status: "pending",
  method: "bank",
  bank_name: "SCB",
  account_number: "1234567890",
  createdAt: "2026-03-26T00:00:00.000Z",
  ...o,
});

describe("isListCheckResponse", () => {
  it("accepts a payload with allConversions or withdrawList arrays", () => {
    expect(isListCheckResponse({ allConversions: [], withdrawList: [] })).toBe(true);
    expect(isListCheckResponse({ allConversions: [conv({})] })).toBe(true);
  });
  it("rejects non-list-check payloads", () => {
    expect(isListCheckResponse(null)).toBe(false);
    expect(isListCheckResponse([])).toBe(false);
    expect(isListCheckResponse({ netAmountTHB: 5 })).toBe(false);
  });
});

describe("resolveConversionProductTitle / resolveEarnInfo (#991)", () => {
  it("looksLikeProductTitle > rejects order ids and country codes", () => {
    expect(looksLikeProductTitle("order-abc")).toBe(false);
    expect(looksLikeProductTitle("TH")).toBe(false);
    expect(looksLikeProductTitle("12345")).toBe(false);
    expect(looksLikeProductTitle("QXK680118")).toBe(false);
    expect(looksLikeProductTitle("CPTH7021801875")).toBe(false);
    expect(looksLikeProductTitle("Wireless Earbuds Pro")).toBe(true);
  });

  it("looksLikeOrderId > accepts merchant order codes, rejects titles", () => {
    expect(looksLikeOrderId("QXK680118")).toBe(true);
    expect(looksLikeOrderId("CPTH7021801875")).toBe(true);
    expect(looksLikeOrderId("order-abc")).toBe(true);
    expect(looksLikeOrderId("Wireless Earbuds Pro")).toBe(false);
    expect(looksLikeOrderId("TH")).toBe(false);
  });

  it("resolveConversionOrderId > given adv_sub order code > then returns it", () => {
    expect(resolveConversionOrderId({ adv_sub1: "QXK680118", adv_sub2: "TH" })).toBe(
      "QXK680118",
    );
  });

  it("resolveEarnInfo > given product title present > prefers title over status prose", () => {
    expect(
      resolveEarnInfo(
        { affiliate_remarks: "Nike Air Max 90", adv_sub1: "order-1" },
        "pending",
      ),
    ).toEqual({
      info: "Nike Air Max 90",
      infoIsOrderId: false,
      infoIsStatusFallback: false,
    });
  });

  it("resolveEarnInfo > given only an order id > then leaves info empty for identifier slots (#1019)", () => {
    expect(resolveEarnInfo({ adv_sub1: "QXK680118", adv_sub2: "TH" }, "pending")).toEqual({
      info: "",
      infoIsOrderId: false,
      infoIsStatusFallback: false,
    });
  });

  it("resolveEarnInfo > given no product title and no order id > falls back to status prose", () => {
    expect(resolveEarnInfo({ adv_sub1: "TH" }, "pending")).toEqual({
      info: "Awaiting store confirmation",
      infoIsOrderId: false,
      infoIsStatusFallback: true,
    });
  });

  it("resolveEarnInfo > given quarantined leftover without identifiers > then uses review fallback", () => {
    expect(
      resolveEarnInfo(
        { conversion_status: "quarantined", original_conversion_status: "pending" },
        "failed",
      ),
    ).toEqual({
      info: "Cashback under review",
      infoIsOrderId: false,
      infoIsStatusFallback: true,
    });
  });

  it("resolveEarnInfo > given quarantined leftover whose original was rejected > then uses cancelled fallback", () => {
    expect(
      resolveEarnInfo(
        {
          conversion_status: "quarantined",
          original_conversion_status: "declined",
        },
        "failed",
      ),
    ).toEqual({
      info: "Order cancelled",
      infoIsOrderId: false,
      infoIsStatusFallback: true,
    });
  });

  it("resolveEarnInfo > given quarantined leftover whose original was reversed > then uses cancelled fallback", () => {
    expect(
      resolveEarnInfo(
        {
          conversion_status: "quarantined",
          original_conversion_status: "reversed",
        },
        "failed",
      ),
    ).toEqual({
      info: "Order cancelled",
      infoIsOrderId: false,
      infoIsStatusFallback: true,
    });
  });

  it("resolveConversionProductTitle > prefers affiliate_remarks over adv_sub", () => {
    expect(
      resolveConversionProductTitle({
        affiliate_remarks: "Ceramic Vase Set",
        adv_sub1: "Some Other Title Here",
      }),
    ).toBe("Ceramic Vase Set");
  });

  it("formatWalletTxInfo > given order id row > then prefixes with Order ID label", () => {
    expect(
      formatWalletTxInfo(
        {
          info: "QXK680118",
          infoIsOrderId: true,
          infoIsStatusFallback: false,
        },
        (s) => s,
      ),
    ).toBe("Order ID: QXK680118");
  });
});

describe("mapListCheckToWalletTxRows", () => {
  it("maps an approved earning conversion to a positive earn row", () => {
    const [row] = mapListCheckToWalletTxRows({ allConversions: [conv({})], withdrawList: [] });
    expect(row).toMatchObject({
      kind: "earn",
      brand: "Nike",
      amount: "+120.00",
      currency: "THB",
      status: "success",
      statusLabel: "Success",
      // conversion_id present → identifier slot; status prose only when no IDs (#1019).
      info: "",
      infoIsOrderId: false,
      infoIsStatusFallback: false,
      identifiers: [{ title: "Conversion ID", value: "1" }],
    });
    expect(row.dateLabel).toContain("2026");
    expect(row.id).toBe("conv-1");
  });

  it("#3106 > shows a line cut to 2 decimals, never rounded up", () => {
    const [row] = mapListCheckToWalletTxRows({
      allConversions: [conv({ payoutNew: 35.659 })],
      withdrawList: [],
    });
    expect(row.amount).toBe("+35.65");
    const [noisy] = mapListCheckToWalletTxRows({
      allConversions: [conv({ payoutNew: 9.1 * 0.7 })],
      withdrawList: [],
    });
    expect(noisy.amount).toBe("+6.37");
  });

  it("prefers admin offer_name_display over Involve offer_name for brand", () => {
    const [row] = mapListCheckToWalletTxRows({
      allConversions: [
        conv({
          offer_name: "Klook Travel - CPS",
          offer_name_display: "Klook Travel",
        }),
      ],
      withdrawList: [],
    });
    expect(row.brand).toBe("Klook Travel");
  });

  it("maps a pending earn with product title into the info line (#991)", () => {
    const [row] = mapListCheckToWalletTxRows({
      allConversions: [
        conv({
          conversion_status: "pending",
          affiliate_remarks: "Wireless Earbuds Pro",
        }),
      ],
      withdrawList: [],
    });
    expect(row).toMatchObject({
      status: "pending",
      statusLabel: "Pending",
      info: "Wireless Earbuds Pro",
      infoIsOrderId: false,
      infoIsStatusFallback: false,
    });
  });

  it("maps earn with merchant order code into labeled identifier slots (#1019)", () => {
    const [row] = mapListCheckToWalletTxRows({
      allConversions: [
        conv({
          conversion_status: "pending",
          offer_name: "Klook Travel - CPS",
          offer_name_display: "Klook Travel",
          adv_sub1: "QXK680118",
        }),
      ],
      withdrawList: [],
    });
    expect(row).toMatchObject({
      brand: "Klook Travel",
      info: "",
      infoIsOrderId: false,
      infoIsStatusFallback: false,
      identifiers: [
        { title: "Conversion ID", value: "1" },
        { title: "Order ID", value: "QXK680118" },
      ],
    });
  });

  it("maps a bank withdrawal to a negative withdraw row with a masked account", () => {
    const [row] = mapListCheckToWalletTxRows({ allConversions: [], withdrawList: [wd({})] });
    // Restructured 2026-09-09: the destination left the headline for its own
    // line, so the headline is one translatable word and "Bank transfer" — which
    // said nothing the account line does not — is gone.
    expect(row).toMatchObject({
      kind: "withdraw",
      amount: "-500.00",
      status: "pending",
      info: "SCB · ***7890",
    });
    expect(row.brand).toBe("Withdraw");
  });

  it('treats method "bank_transfer" (real prod value) as a bank transfer', () => {
    const [row] = mapListCheckToWalletTxRows({
      allConversions: [],
      withdrawList: [wd({ method: "bank_transfer", bank_name: "Kasikornbank", account_number: "0009", amount_net: 80 })],
    });
    expect(row.info).toBe("Kasikornbank · ***0009");
    expect(row.amount).toBe("-80.00");
    expect(row.brand).toBe("Withdraw");
  });

  it("maps statuses: approved/paid→success, pending→pending, rejected→failed", () => {
    const rows = mapListCheckToWalletTxRows({
      allConversions: [
        conv({ conversion_id: 1, conversion_status: "approved", datetime_conversion: "2026-03-05" }),
        conv({ conversion_id: 2, conversion_status: "pending", datetime_conversion: "2026-03-04" }),
        conv({ conversion_id: 3, conversion_status: "rejected", datetime_conversion: "2026-03-03" }),
        conv({ conversion_id: 4, conversion_status: "paid", datetime_conversion: "2026-03-02" }),
      ],
      withdrawList: [],
    });
    expect(rows.map((r) => r.status)).toEqual(["success", "pending", "failed", "success"]);
  });

  it("maps a network-reversed conversion to failed, never pending (UX-12-AC03)", () => {
    // A reversal means the money is gone — rendering "Awaiting store
    // confirmation" promises cashback that cannot arrive.
    const [row] = mapListCheckToWalletTxRows({
      allConversions: [conv({ conversion_status: "reversed" })],
      withdrawList: [],
    });
    expect(row.status).toBe("failed");
    expect(row.statusLabel).toBe("Failed");
    // #1019: with a Conversion ID present the info line stays empty and the
    // identifiers carry the reference — the pill carries the verdict.
    expect(row.identifiers).toEqual([{ title: "Conversion ID", value: "1" }]);
  });

  /**
   * #1874 leftover — quarantined rows used to fall through mapStatus to
   * pending, so the wallet promised cashback that can still become
   * withdrawable. They cannot. Keep the three-status vocabulary: Failed
   * filter, "On hold" pill, review fallback — unless the original network
   * status was already a rejection.
   */
  // Owner rule D1 (12 Nov 2026): members never see "On hold". A held order
  // the shop has not rejected is still in process, so it reads Pending.
  it("maps quarantined rows the shop did not reject to Pending, never On hold", () => {
    const [held] = mapListCheckToWalletTxRows({
      allConversions: [
        conv({
          conversion_id: 8,
          conversion_status: "quarantined",
          original_conversion_status: "pending",
          datetime_conversion: "2026-07-13",
        }),
      ],
      withdrawList: [],
    });
    expect(held.status).toBe("pending");
    expect(held.statusLabel).toBe("Pending");
  });

  it("maps quarantined leftover rows whose original was rejected to Failed", () => {
    const [row] = mapListCheckToWalletTxRows({
      allConversions: [
        conv({
          conversion_id: 9,
          conversion_status: "quarantined",
          original_conversion_status: "rejected",
          datetime_conversion: "2026-07-13",
        }),
      ],
      withdrawList: [],
    });
    expect(row.status).toBe("failed");
    expect(row.statusLabel).toBe("Failed");
  });

  it("maps quarantined leftover rows whose original was reversed to Failed", () => {
    const [row] = mapListCheckToWalletTxRows({
      allConversions: [
        conv({
          conversion_id: 10,
          conversion_status: "quarantined",
          original_conversion_status: "reversed",
          datetime_conversion: "2026-07-13",
        }),
      ],
      withdrawList: [],
    });
    expect(row.status).toBe("failed");
    expect(row.statusLabel).toBe("Failed");
  });

  // #1351. Every status assertion above is on a CONVERSION. Withdrawal rows go
  // through the same mapStatus but nothing pinned them, which is how the legacy
  // `completed` spelling — a payout that actually left — kept rendering as a
  // yellow "Pending" pill to the customer indefinitely, while admin showed it
  // settled. A withdrawal status must never render LESS settled than it is.
  describe("withdrawal row status (#1351)", () => {
    it.each([
      ["approved", "success"],
      ["paid", "success"],
      ["completed", "success"],
      ["  PAID  ", "success"],
      ["pending", "pending"],
      [" Pending ", "pending"],
      ["awaiting_payout_details", "pending"],
      ["rejected", "failed"],
    ])(
      "mapListCheckToWalletTxRows > given a withdrawal stored as %s > then the wallet row reads %s",
      (stored, expected) => {
        const [row] = mapListCheckToWalletTxRows({
          allConversions: [],
          withdrawList: [wd({ status: stored })],
        });
        expect(row.kind).toBe("withdraw");
        expect(row.status).toBe(expected);
      },
    );

    it("mapListCheckToWalletTxRows > given awaiting_payout_details > then the pill asks the member to update bank details", () => {
      const [row] = mapListCheckToWalletTxRows({
        allConversions: [],
        withdrawList: [wd({ status: "awaiting_payout_details" })],
      });
      expect(row.status).toBe("pending");
      expect(row.statusLabel).toBe("Update bank details");
    });

    it("mapListCheckToWalletTxRows > given an unrecognised withdrawal status > then it stays pending rather than claiming success", () => {
      // The safe default direction: never tell a customer money arrived on the
      // strength of a status we do not understand.
      const [row] = mapListCheckToWalletTxRows({
        allConversions: [],
        withdrawList: [wd({ status: "some_new_state" })],
      });
      expect(row.status).toBe("pending");
    });
  });

  it("sorts earnings and withdrawals together, newest first", () => {
    const rows = mapListCheckToWalletTxRows({
      allConversions: [conv({ conversion_id: 9, datetime_conversion: "2026-03-10" })],
      withdrawList: [wd({ _id: "wA", createdAt: "2026-03-20" })],
    });
    expect(rows.map((r) => r.kind)).toEqual(["withdraw", "earn"]);
  });

  it("formats thousands and never emits NaN for missing/garbage amounts", () => {
    const [big] = mapListCheckToWalletTxRows({ allConversions: [conv({ payoutNew: 1234.5 })], withdrawList: [] });
    expect(big.amount).toBe("+1,234.50");
    const [none] = mapListCheckToWalletTxRows({ allConversions: [conv({ payoutNew: undefined, payout: undefined, base_payout: undefined })], withdrawList: [] });
    expect(none.amount).toBe("+0.00");
  });

  it("returns [] for empty, malformed, or non-list-check payloads", () => {
    expect(mapListCheckToWalletTxRows({ allConversions: [], withdrawList: [] })).toEqual([]);
    expect(mapListCheckToWalletTxRows(null)).toEqual([]);
    expect(mapListCheckToWalletTxRows({ netAmountTHB: 5 })).toEqual([]);
  });
});
