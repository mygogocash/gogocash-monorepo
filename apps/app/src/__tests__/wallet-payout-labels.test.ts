import { describe, expect, it } from "vitest";

import {
  formatWalletTxBrand,
  mapListCheckToWalletTxRows,
} from "@mobile/api/walletTransactions";

/**
 * A referral bonus and a quest prize reach the wallet as real approved
 * conversions, minted by us rather than earned at a shop. They carry a
 * reserved `offer_name` and join no offer, so the brand column has nothing to
 * fall back on but that raw sentinel — and the customer sees
 * "referral_bonus_conversion" where a shop name belongs.
 *
 * These rows are ours to name. Everything else keeps the shop's own name,
 * untranslated, exactly as before.
 */

const conv = (o: Record<string, unknown>) => ({
  conversion_id: 1,
  offer_name: "Nike",
  payoutNew: 120,
  currency: "THB",
  conversion_status: "approved",
  datetime_conversion: "2026-03-28T00:00:00.000Z",
  ...o,
});

const rowsFor = (o: Record<string, unknown>) =>
  mapListCheckToWalletTxRows({ allConversions: [conv(o)], withdrawList: [] });

describe("wallet brand > given a payout we minted > then it reads as a payout", () => {
  it("names a referral bonus instead of printing the database sentinel", () => {
    const [row] = rowsFor({ offer_name: "referral_bonus_conversion" });
    expect(row.brand).toBe("Referral bonus");
    expect(row.brandIsLabel).toBe(true);
  });

  it("names a quest prize instead of printing the database sentinel", () => {
    const [row] = rowsFor({ offer_name: "reward_conversion_quest" });
    expect(row.brand).toBe("GoGoQuest prize");
    expect(row.brandIsLabel).toBe(true);
  });

  it("names a quest prize carrying only the marker, with no reserved name", () => {
    const [row] = rowsFor({
      offer_name: "",
      quest_synthetic_reward: true,
    });
    expect(row.brand).toBe("GoGoQuest prize");
    expect(row.brandIsLabel).toBe(true);
  });
});

describe("wallet brand > given real shopping cashback > then nothing changes", () => {
  it("keeps the shop's own name and does not mark it translatable", () => {
    const [row] = rowsFor({});
    expect(row.brand).toBe("Nike");
    expect(row.brandIsLabel).toBe(false);
  });

  it("still prefers the admin catalogue name over the network name", () => {
    const [row] = rowsFor({
      offer_name: "nike-th-cps",
      offer_name_display: "Nike Thailand",
    });
    expect(row.brand).toBe("Nike Thailand");
    expect(row.brandIsLabel).toBe(false);
  });

  it("still falls back to Cashback when a real conversion has no name at all", () => {
    const [row] = rowsFor({ offer_name: "" });
    expect(row.brand).toBe("Cashback");
    expect(row.brandIsLabel).toBe(true);
  });
});

describe("formatWalletTxBrand", () => {
  const tc = (english: string) => `TH:${english}`;

  it("translates a label we wrote", () => {
    expect(
      formatWalletTxBrand({ brand: "Referral bonus", brandIsLabel: true }, tc),
    ).toBe("TH:Referral bonus");
  });

  it("leaves a real shop name alone", () => {
    // Translating a merchant name would turn "Nike" into a lookup miss.
    expect(
      formatWalletTxBrand({ brand: "Nike", brandIsLabel: false }, tc),
    ).toBe("Nike");
  });
});

describe("wallet minted payouts > what the row shows beneath the name", () => {
  /*
   * A payout we mint carries a NEGATIVE conversion id — a deterministic hash
   * (legacySyntheticConversionId in the API returns `-(value || 1)`), used to
   * keep the row idempotent across retries. It is an internal key: it matches
   * nothing a member or support agent can look up, and rendered in the wallet's
   * ID block it reads as "Conversion ID : -140737488355328" beside their money.
   *
   * A real shop's row keeps its ids exactly as before — those are the ones
   * support actually uses.
   */

  it("shows no ID block on a referral bonus", () => {
    const [row] = rowsFor({
      offer_name: "referral_bonus_conversion",
      conversion_id: -140737488355328,
    });
    expect(row.identifiers).toEqual([]);
  });

  it("shows no ID block on a quest prize", () => {
    const [row] = rowsFor({
      offer_name: "reward_conversion_quest",
      conversion_id: -987654321098765,
    });
    expect(row.identifiers).toEqual([]);
  });

  it("still shows the ID block on a real shop's cashback", () => {
    const [row] = rowsFor({ conversion_id: 799865501 });
    expect(row.identifiers).toEqual([
      { title: "Conversion ID", value: "799865501" },
    ]);
  });

  it("still shows both ids when the shop sent an order id too", () => {
    const [row] = rowsFor({ conversion_id: 796470530, adv_sub1: "MSR358685" });
    expect(row.identifiers).toEqual([
      { title: "Conversion ID", value: "796470530" },
      { title: "Order ID", value: "MSR358685" },
    ]);
  });

  it("says where a referral bonus came from, not the generic status word", () => {
    const [row] = rowsFor({ offer_name: "referral_bonus_conversion" });
    expect(row.info).toBe("From a friend's purchase");
    expect(row.infoIsStatusFallback).toBe(true);
  });

  it("says where a quest prize came from", () => {
    const [row] = rowsFor({ offer_name: "reward_conversion_quest" });
    expect(row.info).toBe("GoGoQuest reward");
    expect(row.infoIsStatusFallback).toBe(true);
  });

  it("leaves a real shop's product line alone", () => {
    const [row] = rowsFor({ affiliate_remarks: "Vitamin C Serum 30ml" });
    expect(row.info).toBe("Vitamin C Serum 30ml");
  });
});

describe("wallet referral bonus > the friend's conversion is the useful reference", () => {
  /*
   * The bonus's OWN conversion id is a negative internal hash and is suppressed.
   * But the bonus exists because of a friend's purchase, and THAT purchase has a
   * real, positive, lookupable id — the one support can trace. It is a
   * transaction reference, not a person: no user id, no name, nothing that
   * singles out the friend.
   *
   * The API writes it explicitly and also leaves the older
   * `referral_bonus:source_conversion:<id>` form on adv_sub1, so rows written
   * before the explicit field still resolve.
   */

  it("shows the friend's conversion id from the explicit field", () => {
    const [row] = rowsFor({
      offer_name: "referral_bonus_conversion",
      conversion_id: -140737488355328,
      referral_bonus_source_conversion_id: 771733281,
    });
    expect(row.identifiers).toEqual([
      { title: "Friend's Conversion ID", value: "771733281" },
    ]);
  });

  it("falls back to the adv_sub1 form for rows written before that field", () => {
    const [row] = rowsFor({
      offer_name: "referral_bonus_conversion",
      conversion_id: -140737488355328,
      adv_sub1: "referral_bonus:source_conversion:799865501",
    });
    expect(row.identifiers).toEqual([
      { title: "Friend's Conversion ID", value: "799865501" },
    ]);
  });

  it("never shows the bonus's own negative id", () => {
    const [row] = rowsFor({
      offer_name: "referral_bonus_conversion",
      conversion_id: -140737488355328,
      referral_bonus_source_conversion_id: 771733281,
    });
    expect(JSON.stringify(row.identifiers)).not.toContain("-140737488355328");
  });

  it("shows nothing when the source conversion is missing", () => {
    const [row] = rowsFor({
      offer_name: "referral_bonus_conversion",
      conversion_id: -140737488355328,
    });
    expect(row.identifiers).toEqual([]);
  });

  it("keeps the quest prize without an ID block — it has no source purchase", () => {
    const [row] = rowsFor({
      offer_name: "reward_conversion_quest",
      conversion_id: -987654321098765,
    });
    expect(row.identifiers).toEqual([]);
  });

  it("exposes no user id or name anywhere on the row", () => {
    const [row] = rowsFor({
      offer_name: "referral_bonus_conversion",
      referral_bonus_source_conversion_id: 771733281,
      aff_sub1: "user_id:64f0c2a1b9e4d7c3a8f21b05",
    });
    expect(JSON.stringify(row)).not.toContain("user_id");
    expect(JSON.stringify(row)).not.toContain("64f0c2a1b9e4d7c3a8f21b05");
  });
});

describe("wallet quest prize > the round and the place it was won", () => {
  /*
   * The prize row carries its quest window on adv_sub1 ("2026-09-01 -
   * 2026-09-30") and the winner's rank on adv_sub5, both already projected to
   * the app. Without them the line just says "GoGoQuest reward", which does not
   * tell a member WHICH month's board this ฿1,200 came from — and they may have
   * placed in several.
   *
   * The month stays English, as every other date on this screen already is.
   * The rank part is a template so Thai and Vietnamese can order it their way.
   */

  const prize = (o: Record<string, unknown> = {}) =>
    rowsFor({
      offer_name: "reward_conversion_quest",
      adv_sub1: "2026-09-01 - 2026-09-30",
      adv_sub5: "1",
      ...o,
    })[0];

  it("names the month and the place", () => {
    expect(prize().info).toBe("{month} · {rank}{suffix} place");
    expect(prize().infoValues).toMatchObject({
      month: "September 2026",
      rank: 1,
      suffix: "st",
    });
  });

  it("gets the ordinal right for 2nd and 3rd", () => {
    expect(prize({ adv_sub5: "2" }).infoValues).toMatchObject({
      rank: 2,
      suffix: "nd",
    });
    expect(prize({ adv_sub5: "3" }).infoValues).toMatchObject({
      rank: 3,
      suffix: "rd",
    });
  });

  it("gets the awkward teens right — 11th, 12th, 13th", () => {
    for (const n of [11, 12, 13]) {
      expect(prize({ adv_sub5: String(n) }).infoValues).toMatchObject({
        rank: n,
        suffix: "th",
      });
    }
  });

  it("handles 21st and 22nd, not 21th", () => {
    expect(prize({ adv_sub5: "21" }).infoValues).toMatchObject({ suffix: "st" });
    expect(prize({ adv_sub5: "22" }).infoValues).toMatchObject({ suffix: "nd" });
  });

  it("takes the month from the window's START, not its end", () => {
    // A quest that closes on the 1st of the next month is still that month's
    // board.
    expect(
      prize({ adv_sub1: "2026-09-01 - 2026-10-01" }).infoValues,
    ).toMatchObject({ month: "September 2026" });
  });

  it("falls back to the plain label when the rank is missing", () => {
    const row = prize({ adv_sub5: "" });
    expect(row.info).toBe("GoGoQuest reward");
    expect(row.infoValues).toBeUndefined();
  });

  it("falls back when the window is unparseable", () => {
    expect(prize({ adv_sub1: "Reward Quest" }).info).toBe("GoGoQuest reward");
  });

  it("leaves the referral bonus line untouched", () => {
    const [row] = rowsFor({ offer_name: "referral_bonus_conversion" });
    expect(row.info).toBe("From a friend's purchase");
  });
});
