import { REFERRAL_BONUS_FRIEND_PURCHASE_LIMIT } from "@mobile/referral/referralRewardCards";
import { cutMoney2 } from "@gogocash/contracts";

/**
 * One row of the referral invitation list, as the screen needs it.
 *
 * An invitation is two stages — the friend made an account, then the friend
 * started buying — and the second stage is also a counter, because the cash
 * bonus pays on their first ten approved purchases and nothing after that.
 *
 * Quest points are deliberately not here. They are a separate system and the
 * owner removed them from this row.
 */

export type ReferralInviteLabel = {
  /** English. Resolved through `tc()` by the screen, never pre-translated. */
  text: string;
  /**
   * Substituted AFTER the lookup, so a number never lands inside the key.
   * `tc()` resolves by the English string: "3 of 10" is a key no catalogue has,
   * and the line would render English to every Thai reader.
   */
  values?: Readonly<Record<string, string | number>>;
};

export type ReferralInviteProgress = {
  /** null when the friend has not shopped — the row shows a pill instead. */
  dots: { filled: number; total: number } | null;
  label: ReferralInviteLabel;
};

/**
 * The most dots a row draws. Ten fit beside the name on the smallest phone with
 * room to spare and twenty still fit; past that the row says the count in words
 * instead, because the ceiling is an admin setting (#2598) with no upper bound.
 */
export const REFERRAL_INVITE_DOTS_MAX = 20;

/**
 * 18B (#4812): whether the friend row says "Taken back" beside what was
 * earned. The amount stays as earned; a member is never told "final".
 */
export function referralInviteTakenBack(row: {
  bonusTakenBackCount?: number;
}): boolean {
  return (row.bonusTakenBackCount ?? 0) > 0;
}

export function referralInviteProgress(
  row: {
    category: "account" | "shop";
    bonusConversionCount: number;
  },
  /** The live purchase ceiling; the shipped default when absent. */
  limit: number = REFERRAL_BONUS_FRIEND_PURCHASE_LIMIT,
): ReferralInviteProgress {
  const total = limit;

  /*
   * No dots for a friend who has only joined. The owner's call, and the right
   * one: an empty line of ten reads as a target they are failing to hit, and a
   * friend who signed up has done exactly what was asked of them.
   */
  if (row.category !== "shop") {
    return { dots: null, label: { text: "Not shopped" } };
  }

  const count = Number.isFinite(row.bonusConversionCount)
    ? Math.max(0, Math.floor(row.bonusConversionCount))
    : 0;

  const drawn = total <= REFERRAL_INVITE_DOTS_MAX;

  if (count >= total) {
    return { dots: drawn ? { filled: total, total } : null, label: { text: "Completed" } };
  }

  /*
   * `count` can be 0 here for a friend who HAS shopped: their eleventh purchase
   * onwards pays nothing, and one made while the bonus was switched off pays
   * nothing either. "Not shopped" would be a lie; an empty ten says honestly
   * that this friend shops without earning.
   */
  return {
    dots: drawn ? { filled: count, total } : null,
    label: { text: "{count} of {limit}", values: { count, limit: total } },
  };
}

/**
 * The money, written the way every other screen writes it.
 *
 * The wallet prints "120.00 THB" two taps away, so a ฿ symbol here would be a
 * second convention for the same thing. Two decimals always: a bonus of 4.5
 * shown as "4.5" invites reading the 5 as satang.
 */
export function formatReferralEarned(amount: number, currency: string): string {
  // #3106: cut to 2 decimals, never rounded.
  const safe = Number.isFinite(amount) && amount > 0 ? cutMoney2(amount) : 0;
  const money = safe.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const suffix = currency.trim();
  return suffix ? `${money} ${suffix}` : money;
}

export type ReferralFriendTally = { invited: number; shopped: number };

/**
 * The two numbers above the invitation list.
 *
 * The owner's call on 2026-09-18: invited friends and shopped friends, and
 * nothing about link opens. Dropping opens made this honest as well as smaller
 * — an open was counted per device, so one friend on a phone and a laptop read
 * as two people. Both numbers here are rows the member can already scroll to.
 *
 * Count the WHOLE list, never the filtered page. A summary that moved when
 * somebody switched tabs or typed a search would be reporting the filter rather
 * than the programme.
 *
 * "Shopped" is the row's own category, not its earnings. A friend past their
 * tenth purchase, or one who shopped while the bonus was off, earns nothing and
 * has still shopped — the row already refuses to call that "Not shopped".
 */
export function referralFriendTally(
  rows: readonly { category: "account" | "shop" }[],
): ReferralFriendTally {
  return {
    invited: rows.length,
    shopped: rows.reduce((count, row) => count + (row.category === "shop" ? 1 : 0), 0),
  };
}
