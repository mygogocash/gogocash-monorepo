import { cutMoney2 } from "@gogocash/contracts";

import { appLinks } from "@/lib/appLinks";
import type {
  AttributionRepairPreview,
  AttributionRepairRecord,
} from "@/lib/api/referralRepairApi";
import type {
  FriendConversionBand,
  Referral,
  ReferralFriendsQuery,
} from "@/types/adminModules";

import { EMPTY_VALUE, formatDateTimeParts, formatMoney } from "../format";
import type { StatusTone } from "../ui/statusTones";
import { ACTIVITY_PERIODS, periodStartDay } from "./memberActivity";

/**
 * Board 8A, "Referrals" (MemberC, referrals view): the invite, the friends
 * this member invited (the same rows as the Referrals list, #2604), and the
 * inviter repair (#2608). Earn is baht: the list is Thailand only.
 */

/** The invite link as the board prints it, and the full address to copy. */
export function inviteLink(
  code: string,
): { shown: string; full: string } | null {
  if (!code) return null;
  const full = appLinks.invite(code);
  return { shown: full.replace(/^https?:\/\//i, ""), full };
}

/**
 * "40.00": the amount alone, its currency printed under it. The friend's Earn
 * column and the referral receipt (#5468) both print through this, so the two
 * always agree: two decimals, cut, never rounded up.
 */
export const referralAmount = (value: number) =>
  formatMoney(cutMoney2(value).toFixed(2), "").trim();

export type FriendLine = {
  id: string;
  /** The friend's username (D3); empty when the account has none. */
  name: string;
  friendId: string;
  joined: string;
  conversions: string;
  /** "of 5" under the count, or "no limit". */
  of: string;
  atCap: boolean;
  earn: string;
  earnMuted: boolean;
  /** Money still waiting for the partner ("12.50"); empty when none (#3484). */
  pending: string;
};

export function friendLines(
  rows: readonly Referral[],
  cap: number,
): FriendLine[] {
  return rows.map((row) => ({
    id: row.id,
    name: row.friendName.trim(),
    friendId: row.friendId,
    joined: formatDateTimeParts(row.createdAt).date,
    conversions: String(row.conversions),
    of: cap > 0 ? `of ${cap}` : "no limit",
    atCap: cap > 0 && row.conversions >= cap,
    earn: referralAmount(row.earned),
    earnMuted: row.earned <= 0,
    pending: row.pending > 0 ? referralAmount(row.pending) : "",
  }));
}

/**
 * The Conversions filter (#4067): each choice names a band of the count the
 * table prints, against the limit printed under it ("3 of 10").
 */
export const FRIEND_CONVERSION_OPTIONS: readonly {
  label: string;
  band: FriendConversionBand;
}[] = [
  { label: "No conversions", band: "none" },
  { label: "Under the limit", band: "under_limit" },
  { label: "Reached the limit", band: "at_limit" },
];

/** The Joined filter's windows; "All time" is the select's own first option. */
export const FRIEND_JOINED_PERIODS = ACTIVITY_PERIODS.filter(
  (period) => period !== "All time",
);

type FriendsFilter = { search: string; conversions: string; joined: string };

/** The friends read's own query for the filters as picked (#4067). */
export function friendsQuery(
  filter: FriendsFilter,
  paging: { page: number; limit: number },
  now: Date,
): ReferralFriendsQuery {
  const search = filter.search.trim();
  const band = FRIEND_CONVERSION_OPTIONS.find(
    (option) => option.label === filter.conversions,
  )?.band;
  const joinedFrom = periodStartDay(filter.joined, now);
  return {
    page: paging.page,
    limit: paging.limit,
    ...(search ? { search } : {}),
    ...(band ? { conversions: band } : {}),
    ...(joinedFrom ? { joined_from: joinedFrom } : {}),
  };
}

export type RepairLine = {
  id: string;
  date: string;
  time: string;
  change: string;
  reason: string;
  status: { label: string; tone: StatusTone };
  statusSub: string;
  by: string;
  /** A repair still in place can be taken back (with a reason). */
  canUndo: boolean;
};

/** A name when the server gave one, else the id, else "Nobody" (#4067). */
const inviterShown = (id: string | null, name: string | undefined) =>
  name?.trim() || id || "Nobody";

/**
 * One row per repair, newest first. An undo is not a row of its own: it is
 * the repair's status, with the day and reason it was taken back.
 */
export function repairHistoryLines(
  records: readonly AttributionRepairRecord[],
): RepairLine[] {
  const undoOf = new Map(
    records
      .filter((record) => record.action === "undo" && record.reverts)
      .map((record) => [record.reverts, record]),
  );
  return records
    .filter((record) => record.action === "set")
    .sort((a, b) => b.seq - a.seq)
    .map((record) => {
      const when = formatDateTimeParts(record.occurred_at);
      const undo = undoOf.get(record.id);
      const undoneOn = undo ? formatDateTimeParts(undo.occurred_at).date : "";
      return {
        id: record.id,
        date: when.date,
        time: when.time,
        change: `${inviterShown(record.from_inviter, record.from_inviter_name)} → ${inviterShown(record.to_inviter, record.to_inviter_name)}`,
        reason: record.reason.trim() || EMPTY_VALUE,
        status:
          undo || record.undone
            ? { label: "Undone", tone: "neutral" }
            : { label: "In place", tone: "positive" },
        statusSub: undo
          ? [undoneOn, undo.reason.trim()].filter(Boolean).join(" · ")
          : "",
        by: record.actor_label.trim() || EMPTY_VALUE,
        canUndo: !undo && !record.undone,
      };
    });
}

const person = (who: { id: string; username: string } | null) =>
  who ? [who.username.trim(), who.id].filter(Boolean).join(" · ") : "";

export function repairPreviewLines(preview: AttributionRepairPreview): {
  current: string;
  proposed: string;
  credited: string;
  after: string;
  blocked: string | null;
} {
  return {
    current: person(preview.current_inviter) || "Nobody",
    proposed: person(preview.proposed_inviter) || EMPTY_VALUE,
    credited: formatMoney(cutMoney2(preview.credited.total).toFixed(2)),
    after: preview.effects.summary.join(" "),
    blocked: preview.blocked?.message ?? null,
  };
}
