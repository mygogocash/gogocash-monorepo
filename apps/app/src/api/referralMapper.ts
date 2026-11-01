import type {
  ReferralPointRecord,
  ReferralPointUser,
} from "@mobile/api/referralTypes";

// View-model row for the referral invitation table — same shape as the
// screen's fixture rows so the panel renders either source unchanged.
export type ReferralInviteRow = {
  category: "account" | "shop";
  date: string;
  point: string;
  status: string;
  user: string;
  /** Purchases of theirs that paid the inviter. Drives the row's dots. */
  bonusConversionCount: number;
  /** What those purchases paid the inviter, added up. */
  bonusEarned: number;
  /** 18B (#4812): paid bonuses taken back; the row says "Taken back". */
  bonusTakenBackCount?: number;
  /** Currency of `bonusEarned`; empty until the first bonus is paid. */
  bonusCurrency: string;
};


/** Money and counts render straight onto the screen, so a bad value reads as 0. */
function nonNegative(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : 0;
}

function str(value: string | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

function maskReferredId(id: string | undefined): string {
  if (!id) {
    return "***????";
  }
  return `***${id.slice(-4).padStart(4, "*")}`;
}

// Identity rule: username when set, else the masked id.
//
// Defence in depth since #2211 moved the real boundary into the API, which now
// projects the populate to `_id username`. Kept because a second consumer, or a
// future widening of that projection, should not be one line away from putting
// a contact detail on screen.
function resolveIdentity(
  referredUser: ReferralPointRecord["referral_id"],
): string {
  if (typeof referredUser === "string") {
    return maskReferredId(referredUser);
  }
  const populated = referredUser as ReferralPointUser | null | undefined;
  return populated?.username?.trim() || maskReferredId(populated?._id);
}

// Matches the fixture rows' M/D/YYYY format ("3/28/2026").
function formatRowDate(createdAt: string | undefined): string {
  const parsed = createdAt ? new Date(createdAt) : null;
  if (!parsed || Number.isNaN(parsed.getTime())) {
    return "";
  }
  return `${parsed.getMonth() + 1}/${parsed.getDate()}/${parsed.getFullYear()}`;
}

/**
 * How many DISTINCT people the member has invited.
 *
 * Counted by referred user rather than by record: a reversal is a second record for a
 * referral that already has an "add", so counting records would report two invites for one
 * friend. Records with no attributable referral are skipped — they cannot be counted as a
 * person without inventing one.
 */
export function countReferralInvites(points: ReferralPointRecord[]): number {
  const people = new Set<string>();
  for (const record of points) {
    const referred = record.referral_id;
    const id =
      typeof referred === "string"
        ? referred
        : (referred as ReferralPointUser | null | undefined)?._id;
    if (id) people.add(id);
  }
  return people.size;
}

export function mapReferralPointsToInviteRows(
  points: ReferralPointRecord[],
): ReferralInviteRow[] {
  return points.map((record) => ({
    /*
     * Which tab this friend belongs in. The server decides — it is the only
     * side that can see whether the friend has an approved purchase.
     *
     * This was `"account"` for every live row, unconditionally, which is why
     * "Shopped with Us" was empty on real data for every member. A missing
     * field means an older server, and falls back to "account": never invent a
     * purchase the server did not report.
     */
    category: record.has_shopped === true ? ("shop" as const) : ("account" as const),
    bonusConversionCount: nonNegative(record.bonus_conversion_count),
    bonusEarned: nonNegative(record.bonus_earned),
    bonusTakenBackCount: nonNegative(record.bonus_taken_back_count),
    bonusCurrency: str(record.bonus_currency),
    date: formatRowDate(record.createdAt),
    /*
     * A "remove" record carries the point value that was TAKEN BACK, so echoing it would
     * tell a member they earned points from an invite that paid nothing — the number would
     * contradict the Reversed tag beside it. Report what they actually netted.
     */
    point:
      record.type === "remove" ||
      record.type === "joined" ||
      record.type === "pending"
        ? "0 points"
        : `${record.point ?? 0} points`,
    /*
     * "joined" is a friend who signed up through this member's link. Signing up
     * pays nothing since #2352 — referral points come from a live quest's
     * friend_referral task — so this row records the invitation, not a reward.
     * "Success" beside 0 points would read as a broken payout.
     *
     * "pending" is the same row from an API that predates the rename, kept so a
     * client running ahead of the server does not fall through to "Success".
     */
    status:
      record.type === "remove"
        ? "Reversed"
        : record.type === "joined" || record.type === "pending"
          ? "Joined"
          : "Success",
    user: resolveIdentity(record.referral_id),
  }));
}
