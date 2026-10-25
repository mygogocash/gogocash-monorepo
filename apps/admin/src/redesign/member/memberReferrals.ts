import { cutMoney2 } from "@gogocash/contracts";

import { appLinks } from "@/lib/appLinks";
import type {
  AttributionRepairPreview,
  AttributionRepairRecord,
} from "@/lib/api/referralRepairApi";
import type { Referral } from "@/types/adminModules";

import { EMPTY_VALUE, formatDateTimeParts, formatMoney } from "../format";
import type { StatusTone } from "../ui/statusTones";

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

/** "40.00": the amount alone, its currency printed under it. */
const amount = (value: number) =>
  formatMoney(cutMoney2(value).toFixed(2), "").trim();

export type FriendLine = {
  id: string;
  name: string;
  friendId: string;
  joined: string;
  conversions: string;
  /** "of 5" under the count, or "no limit". */
  of: string;
  atCap: boolean;
  earn: string;
  earnMuted: boolean;
};

export function friendLines(
  rows: readonly Referral[],
  cap: number,
): FriendLine[] {
  return rows.map((row) => ({
    id: row.id,
    name: row.friendName.trim() || EMPTY_VALUE,
    friendId: row.friendId,
    joined: formatDateTimeParts(row.createdAt).date,
    conversions: String(row.conversions),
    of: cap > 0 ? `of ${cap}` : "no limit",
    atCap: cap > 0 && row.conversions >= cap,
    earn: amount(row.earned),
    earnMuted: row.earned <= 0,
  }));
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
        change: `${record.from_inviter || "Nobody"} → ${record.to_inviter || "Nobody"}`,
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
