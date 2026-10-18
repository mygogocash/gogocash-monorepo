import type { ReferralPointRecord, ReferralPointUser } from "@mobile/api/referralTypes";

import type { QuestRound } from "./questGuideModel";

/**
 * GoGoQuest's share sheet (owner picked C and E for GoGoQuest, 2026-10-18):
 * one switch between "Invite a friend" (C: the referral, with this round's
 * invites) and "Share this quest" (E: the quest itself, with an opt-in rank).
 */
export type QuestShareMode = "invite" | "quest";

/** The attribution part of an invite link: `ref=<code>`, or the legacy `referral_id=<id>`. */
const INVITE_PARAM = /[?&](ref|referral_id)=([^&#]+)/i;
const CODE_PARAM = /[?&]ref=([0-9A-Za-z]+)(?:[&#]|$)/;

function trimBase(base: string): string {
  return base.replace(/\/+$/, "");
}

/**
 * The invite as a short smart link, `/i/<CODE>`, whose preview card says a
 * friend invited them. Only a member whose link carries a code gets one; the
 * legacy id link and the demo link go out as they are, since `/i/` takes a
 * code and nothing else.
 */
export function questInviteShareLink({ base, inviteUrl }: { base: string; inviteUrl: string }): string {
  const code = CODE_PARAM.exec(inviteUrl)?.[1];
  return code ? `${trimBase(base)}/i/${code}` : inviteUrl;
}

/**
 * The quest as a smart link, `/q/<questId>`, carrying the member's invite (so a
 * friend who joins from it is still theirs). No live quest id: the Quest page
 * itself, with the same invite.
 */
export function questShareLink({ base, inviteUrl, questId }: { base: string; inviteUrl: string; questId: string | null }): string {
  const page = questId ? `${trimBase(base)}/q/${encodeURIComponent(questId)}` : `${trimBase(base)}/quest`;
  const invite = INVITE_PARAM.exec(inviteUrl);
  return invite ? `${page}?${invite[1]}=${invite[2]}` : page;
}

/** What the live quest pays for one friend (its friend_referral task); null when it pays nothing for invites. */
export function questInvitePoints(rows: ReadonlyArray<{ pointsValue: number; taskType?: string }>): number | null {
  const task = rows.find((row) => row.taskType === "friend_referral" && row.pointsValue > 0);
  return task ? task.pointsValue : null;
}

/** "12th" → "12"; "-" or anything without a rank → null (no chip then). */
export function questRankNumber(rankValue: string | null | undefined): string | null {
  const match = /^#?(\d+)/.exec((rankValue ?? "").trim());
  return match && Number(match[1]) > 0 ? match[1] : null;
}

export type QuestRoundFriend = { key: string; name: string; step: "joined" | "shopped" };

/**
 * A friend as the tracker names them: the first letter of their username, or
 * the last four of their id. Never a whole name: the sheet is one screenshot
 * away from a group chat.
 */
export function maskQuestFriend(referred: ReferralPointRecord["referral_id"]): string {
  const user = typeof referred === "string" ? { _id: referred } : ((referred ?? {}) as ReferralPointUser);
  const first = Array.from(user.username?.trim() ?? "")[0];
  if (first) return `${first.toUpperCase()}***`;
  const id = typeof user._id === "string" ? user._id : "";
  return `***${id.slice(-4).padStart(4, "*")}`;
}

function personKey(referred: ReferralPointRecord["referral_id"]): string | null {
  if (typeof referred === "string") return referred || null;
  const id = (referred as ReferralPointUser | null | undefined)?._id;
  return typeof id === "string" && id ? id : null;
}

/**
 * This round's invites, one row per friend, newest first: who joined through
 * the member's link between the round's first and last day, and whether they
 * have shopped yet. A friend whose invite was reversed in the round is left
 * out (it no longer counts); records with no friend attached cannot be shown.
 */
export function questRoundFriends(records: readonly ReferralPointRecord[], round: QuestRound): QuestRoundFriend[] {
  const from = new Date(round.start.getFullYear(), round.start.getMonth(), round.start.getDate()).getTime();
  const to = new Date(round.end.getFullYear(), round.end.getMonth(), round.end.getDate() + 1).getTime();
  const people = new Map<string, { latest: number; name: string; reversed: boolean; shopped: boolean }>();
  for (const record of records) {
    const key = personKey(record.referral_id);
    const at = record.createdAt ? new Date(record.createdAt).getTime() : Number.NaN;
    if (!key || !Number.isFinite(at) || at < from || at >= to) continue;
    const person = people.get(key) ?? { latest: at, name: maskQuestFriend(record.referral_id), reversed: false, shopped: false };
    person.latest = Math.max(person.latest, at);
    if (record.type === "remove") person.reversed = true;
    if (record.has_shopped === true) person.shopped = true;
    people.set(key, person);
  }
  return [...people.entries()]
    .filter(([, person]) => !person.reversed)
    .sort((a, b) => b[1].latest - a[1].latest)
    .map(([key, person]) => ({ key, name: person.name, step: person.shopped ? ("shopped" as const) : ("joined" as const) }));
}

/** The preview build's tracker (fixtures), as drawn on the canvas. */
export const QUEST_SAMPLE_ROUND_FRIENDS: readonly QuestRoundFriend[] = [
  { key: "sample:a", name: "A***", step: "shopped" },
  { key: "sample:m", name: "M***", step: "joined" },
];
