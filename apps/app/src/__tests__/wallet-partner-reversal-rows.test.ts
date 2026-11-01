import { describe, expect, it } from "vitest";

import {
  formatWalletTxInfo,
  formatWalletTxListInfo,
  mapListCheckToWalletTxRows,
} from "@mobile/api/walletTransactions";
import { normalizeCheckWithdrawResponse } from "@mobile/api/walletTypes";
import {
  AMOUNT_STILL_OWED_NOTICE,
  amountStillOwedFrom,
  formatAmountStillOwed,
} from "@mobile/account/amountStillOwed";
import { translateCopy } from "@mobile/i18n/messages";
import { walletRowKind } from "@mobile/screens/guide/wallet/walletGuideModel";
import { selectLatestCashbackRow } from "@mobile/widgets/widgetSnapshot";

/**
 * #3107 D3-B: the partner take-back and restore lines that
 * `POST /withdraw/list-check` sends as `partnerReversalLines` become their own
 * wallet rows, worded "<Brand> notice: <reason>" in en, th and vi, and the
 * balance-still-owed figure from `POST /withdraw/check` is shown cut to 2 decimals.
 */

const TAKE_BACK = {
  _id: "adj1",
  kind: "take_back",
  amount: 50,
  currency: "THB",
  brand: "Lazada",
  reason_type: "cancelled_or_returned",
  conversion_id: "9100",
  createdAt: "2026-10-29T03:00:00.000Z",
};
const RESTORE = {
  _id: "adj2",
  kind: "restore",
  amount: 50,
  currency: "THB",
  brand: "Lazada",
  conversion_id: "9100",
  createdAt: "2026-10-30T03:00:00.000Z",
};
const EARN = {
  _id: "c1",
  conversion_id: "9100",
  conversion_status: "approved",
  offer_name_display: "Lazada",
  currency: "THB",
  payoutNew: 50,
  datetime_conversion: "2026-10-01T03:00:00.000Z",
};

const payload = (lines: unknown) => ({
  allConversions: [EARN],
  withdrawList: [],
  partnerReversalLines: lines,
});

const rowFor = (id: string, lines: unknown) =>
  mapListCheckToWalletTxRows(payload(lines)).find((row) => row.id === id);

const en = (s: string, v?: Readonly<Record<string, string | number>>) =>
  translateCopy(s, "en", v);

describe("#3107 D3-B wallet rows: partner take-back and restore lines", () => {
  describe("mapListCheckToWalletTxRows", () => {
    it('given a take-back line > then its own row: kind adjustment, "-50.00", THB, the brand as data, the order id, Success', () => {
      const row = rowFor("adj-adj1", [TAKE_BACK]);
      expect(row).toBeDefined();
      expect(row).toMatchObject({
        amount: "-50.00",
        brand: "Lazada",
        brandIsLabel: false,
        currency: "THB",
        identifiers: [{ title: "Conversion ID", value: "9100" }],
        kind: "adjustment",
        partnerNotice: {
          brand: "Lazada",
          reason: "Order was cancelled or returned",
        },
        status: "success",
        ts: Date.parse(TAKE_BACK.createdAt),
      });
    });

    it('given a restore line > then a "+50.00" row worded Confirmed again', () => {
      const row = rowFor("adj-adj2", [RESTORE]);
      expect(row).toBeDefined();
      expect(row).toMatchObject({
        amount: "+50.00",
        kind: "adjustment",
        partnerNotice: { brand: "Lazada", reason: "Confirmed again" },
      });
    });

    it("then lines sit by their own written time among the other rows", () => {
      const ids = mapListCheckToWalletTxRows(payload([TAKE_BACK, RESTORE])).map(
        (row) => row.id,
      );
      expect(ids).toEqual(["adj-adj2", "adj-adj1", "conv-9100"]);
    });

    it("given malformed lines > then no row and no crash", () => {
      const idsOf = (lines: unknown) =>
        mapListCheckToWalletTxRows(payload(lines)).map((row) => row.id);
      expect(
        idsOf([
          null,
          "x",
          7,
          [],
          { kind: "other", amount: 5 },
          { kind: "take_back", amount: 0 },
          { kind: "take_back", amount: -1 },
          { kind: "restore", amount: "abc" },
        ]),
      ).toEqual(["conv-9100"]);
      expect(idsOf("nope")).toEqual(["conv-9100"]);
      expect(
        mapListCheckToWalletTxRows({
          allConversions: [EARN],
          withdrawList: [],
        }).map((row) => row.id),
      ).toEqual(["conv-9100"]);
      expect(idsOf([TAKE_BACK])).toEqual(["adj-adj1", "conv-9100"]);
    });
  });

  describe("formatWalletTxInfo", () => {
    it.each([
      ["cancelled_or_returned", "Order was cancelled or returned"],
      ["another_link", "Bought through another link or not tracked to us"],
      ["item_no_earn", "This item does not earn cashback"],
      ["shop_cant_find", "The store did not confirm this order"],
      ["repeat", "Repeat order"],
      ["other", "The store did not confirm this order"],
      ["made_up", "The store did not confirm this order"],
      [undefined, "The store did not confirm this order"],
    ])(
      'given a take-back with reason type %s > then "<Brand> notice: <reason>", the sentence the API stores',
      (reasonType, reason) => {
        const row = rowFor("adj-adj1", [
          { ...TAKE_BACK, reason_type: reasonType },
        ]);
        expect(row ? formatWalletTxInfo(row, en) : null).toBe(
          `Lazada notice: ${reason}`,
        );
        expect(row ? formatWalletTxListInfo(row, en) : null).toBe(
          `Lazada notice: ${reason}`,
        );
      },
    );

    it.each(["th", "vi"] as const)(
      "given %s > then the line and its reason are both translated and the brand stays as is",
      (locale) => {
        const tc = (s: string, v?: Readonly<Record<string, string | number>>) =>
          translateCopy(s, locale, v);
        const takeBackRow = rowFor("adj-adj1", [TAKE_BACK]);
        const text = takeBackRow ? formatWalletTxInfo(takeBackRow, tc) : "";
        expect(text).toContain("Lazada");
        expect(text).toContain(
          translateCopy("Order was cancelled or returned", locale),
        );
        expect(text).not.toContain("notice:");
        expect(text).not.toContain("Order was cancelled");

        const restoreRow = rowFor("adj-adj2", [RESTORE]);
        const restoreText = restoreRow
          ? formatWalletTxInfo(restoreRow, tc)
          : "";
        expect(restoreText).toContain(translateCopy("Confirmed again", locale));
        expect(translateCopy("Confirmed again", locale)).not.toBe(
          "Confirmed again",
        );
      },
    );
  });

  describe("translateCopy", () => {
    it.each(["th", "vi"] as const)(
      "given each new English string > then %s has its own text with the same placeholders",
      (locale) => {
        for (const english of [
          "{brand} notice: {reason}",
          "Confirmed again",
          "Balance adjustment",
          AMOUNT_STILL_OWED_NOTICE,
        ]) {
          expect(translateCopy(english, locale)).not.toBe(english);
        }
        expect(translateCopy("{brand} notice: {reason}", locale)).toContain(
          "{brand}",
        );
        expect(translateCopy("{brand} notice: {reason}", locale)).toContain(
          "{reason}",
        );
        expect(translateCopy(AMOUNT_STILL_OWED_NOTICE, locale)).toContain(
          "{amount}",
        );
      },
    );
  });

  describe("amountStillOwedFrom", () => {
    it("given the server's figure > then it, cut; given 0, below 0, a non-number, nothing, or not a wallet answer > then null", () => {
      const base = {
        netAmount: 0,
        netAmountTHB: 0,
        totalPayoutTHB: -93.64,
        totalPayoutUSD: 0,
      };
      expect(amountStillOwedFrom({ ...base, amountStillOwedTHB: 93.64 })).toBe(
        93.64,
      );
      expect(amountStillOwedFrom({ ...base, amountStillOwedTHB: 93.649 })).toBe(
        93.64,
      );
      expect(
        amountStillOwedFrom({ ...base, amountStillOwedTHB: 0.004 }),
      ).toBeNull();
      expect(
        amountStillOwedFrom({ ...base, amountStillOwedTHB: 0 }),
      ).toBeNull();
      expect(
        amountStillOwedFrom({ ...base, amountStillOwedTHB: -5 }),
      ).toBeNull();
      expect(
        amountStillOwedFrom({ ...base, amountStillOwedTHB: "abc" }),
      ).toBeNull();
      expect(amountStillOwedFrom(base)).toBeNull();
      expect(amountStillOwedFrom(null)).toBeNull();
      expect(amountStillOwedFrom([])).toBeNull();
      expect(
        normalizeCheckWithdrawResponse({ ...base, amountStillOwedTHB: 93.64 })
          ?.amountStillOwedTHB,
      ).toBe(93.64);
      expect(
        normalizeCheckWithdrawResponse({ ...base, amountStillOwedTHB: 0 })
          ?.amountStillOwedTHB,
      ).toBeUndefined();
    });
  });

  describe("formatAmountStillOwed", () => {
    it("then the wallet's THB format, cut not rounded", () => {
      expect(formatAmountStillOwed(1234.5)).toBe("฿1,234.50");
      expect(formatAmountStillOwed(93.649)).toBe("฿93.64");
    });
  });

  describe("walletRowKind", () => {
    it('given an adjustment row > then "adjustment"', () => {
      expect(
        walletRowKind({
          id: "adj-x",
          ts: 0,
          dateLabel: "",
          brand: "Lazada",
          brandIsLabel: false,
          info: "",
          infoIsOrderId: false,
          infoIsStatusFallback: true,
          identifiers: [],
          kind: "adjustment",
          amount: "-50.00",
          currency: "THB",
          status: "success",
          statusLabel: "Success",
        }),
      ).toBe("adjustment");
    });
  });

  describe("selectLatestCashbackRow", () => {
    // pin: passes on main; fails if a take-back line were kind "earn".
    it("given a take-back line newer than the earning > then the earning is still the latest cashback", () => {
      expect(
        selectLatestCashbackRow(
          mapListCheckToWalletTxRows(payload([TAKE_BACK])),
        )?.id,
      ).toBe("conv-9100");
    });
  });
});
