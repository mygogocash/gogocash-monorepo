import type { ReferralPointRecord, ReferralPointUser } from "@mobile/api/referralTypes";

// View-model row for the referral invitation table — same shape as the
// screen's fixture rows so the panel renders either source unchanged.
export type ReferralInviteRow = {
  category: "account" | "shop";
  date: string;
  point: string;
  status: string;
  user: string;
};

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
function resolveIdentity(referredUser: ReferralPointRecord["referral_id"]): string {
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
  points: ReferralPointRecord[]
): ReferralInviteRow[] {
  return points.map((record) => ({
    // Referral signup rewards are account-category in the invitation tabs.
    category: "account" as const,
    date: formatRowDate(record.createdAt),
    /*
     * A "remove" record carries the point value that was TAKEN BACK, so echoing it would
     * tell a member they earned points from an invite that paid nothing — the number would
     * contradict the Reversed tag beside it. Report what they actually netted.
     */
    point:
      record.type === "remove" || record.type === "pending"
        ? "0 points"
        : `${record.point ?? 0} points`,
    /*
     * "pending" is a friend who joined but has not verified a phone, so the
     * reward is genuinely withheld rather than lost. Naming the wait is the
     * honest read — and it tells the member the one thing that unblocks it,
     * which "Success" beside 0 points would not.
     */
    status:
      record.type === "remove"
        ? "Reversed"
        : record.type === "pending"
          ? "Waiting for phone"
          : "Success",
    user: resolveIdentity(record.referral_id),
  }));
}
