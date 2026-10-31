import { describe, expect, it } from "vitest";

import {
  formatWalletTxBrand,
  formatWalletTxInfo,
  formatWalletTxListInfo,
  mapListCheckToWalletTxRows,
} from "@mobile/api/walletTransactions";
import { translateCopy } from "@mobile/i18n/messages";

/**
 * 18B (#4812) slice 3: the inviter's referral bonus taken back or given back
 * (`subject: "referral_bonus"` on a `partnerReversalLines` entry) is its own
 * wallet row, worded as the bonus: "Referral bonus", "Referral bonus taken back"
 * or "Referral bonus given back", and the friend's conversion id. No shop and
 * no "<Brand> notice: <reason>" wording.
 */

const TAKEN = {
  _id: "adj9",
  kind: "take_back",
  amount: 10.5,
  currency: "THB",
  brand: "Referral bonus",
  subject: "referral_bonus",
  conversion_id: "701",
  createdAt: "2026-11-03T17:00:05.000Z",
};
const GIVEN = {
  ...TAKEN,
  _id: "adj10",
  kind: "restore",
  createdAt: "2026-11-04T17:00:05.000Z",
};
const rowsOf = (lines: unknown[]) =>
  mapListCheckToWalletTxRows({
    allConversions: [],
    withdrawList: [],
    partnerReversalLines: lines,
  });
const tcIn =
  (locale: "en" | "th" | "vi") =>
  (english: string, values?: Readonly<Record<string, string | number>>) =>
    translateCopy(english, locale, values);

const WORDS = {
  en: {
    brand: "Referral bonus",
    taken: "Referral bonus taken back",
    given: "Referral bonus given back",
  },
  th: {
    brand: "โบนัสแนะนำเพื่อน",
    taken: "โบนัสแนะนำเพื่อนถูกเรียกคืน",
    given: "โบนัสแนะนำเพื่อนได้รับคืนแล้ว",
  },
  vi: {
    brand: "Thưởng giới thiệu",
    taken: "Thưởng giới thiệu đã bị thu hồi",
    given: "Thưởng giới thiệu đã được trả lại",
  },
} as const;

describe("18B (#4812) wallet rows: a referral bonus taken back or given back", () => {
  it("given a take-back line for a referral bonus > then its own row: Referral bonus, taken back, the friend's conversion id, no partner notice", () => {
    const [row] = rowsOf([TAKEN]);
    expect(row).toEqual({
      amount: "-10.50",
      brand: "Referral bonus",
      brandIsLabel: true,
      currency: "THB",
      dateLabel: expect.any(String),
      id: "adj-adj9",
      identifiers: [{ title: "Friend's Conversion ID", value: "701" }],
      info: "Referral bonus taken back",
      infoIsOrderId: false,
      infoIsStatusFallback: true,
      kind: "adjustment",
      status: "success",
      statusLabel: expect.any(String),
      ts: Date.parse("2026-11-03T17:00:05.000Z"),
    });
  });

  it("given a give-back line > then a plus row worded given back", () => {
    const [row] = rowsOf([GIVEN]);
    expect(row).toMatchObject({
      amount: "+10.50",
      brand: "Referral bonus",
      info: "Referral bonus given back",
      identifiers: [{ title: "Friend's Conversion ID", value: "701" }],
    });
    expect(row).not.toHaveProperty("partnerNotice");
  });

  it.each(["en", "th", "vi"] as const)(
    "in %s > the brand and the info line come from the catalog, never the notice wording",
    (locale) => {
      const [given, taken] = rowsOf([TAKEN, GIVEN]);
      const tc = tcIn(locale);
      expect(formatWalletTxBrand(taken, tc)).toBe(WORDS[locale].brand);
      expect(formatWalletTxInfo(taken, tc)).toBe(WORDS[locale].taken);
      expect(formatWalletTxListInfo(given, tc)).toBe(WORDS[locale].given);
      expect(formatWalletTxInfo(taken, tc)).not.toBe(
        translateCopy("{brand} notice: {reason}", locale, {
          brand: "Referral bonus",
          reason: translateCopy("The store did not confirm this order", locale),
        }),
      );
    },
  );

  it.each(["th", "vi"] as const)(
    "translateCopy > %s has its own text for both new lines",
    (locale) => {
      for (const english of [
        "Referral bonus taken back",
        "Referral bonus given back",
      ]) {
        expect(translateCopy(english, locale)).not.toBe(english);
      }
    },
  );

  it("given an older API with no subject > then the partner wording, as before", () => {
    const { subject: _subject, ...older } = TAKEN;
    const [row] = rowsOf([older]);
    expect(row.partnerNotice).toEqual({
      brand: "Referral bonus",
      reason: "The store did not confirm this order",
    });
    expect(row.identifiers).toEqual([{ title: "Conversion ID", value: "701" }]);
  });
});
