import type { QuestTaskRow } from "@mobile/quest/questTaskMapper";

/**
 * #2586 decision D18 (founder, 25 Oct 2026): an invited friend is asked to
 * verify their phone, because under the approved referral rules
 * (REFERRAL_V2_ENABLED) the inviter's join points wait for it.
 *
 * Each rule mirrors the API:
 * - Invited: `referred_by` holds a 24-hex inviter id that is not the member's
 *   own, the form `parseReferredBy` accepts before the phone-verified rescue
 *   is queued (apps/api/src/user/user.service.ts).
 * - No verified phone: `verified_phone_e164` is not a non-blank string, as
 *   `friendHasVerifiedPhone` reads it
 *   (apps/api/src/quest-task-engine/referral-v2.ts). `mobile` proves nothing.
 * - The approved rules run: GET /point/quest-progress puts
 *   `referral_rules: "v2"` on a live referral task only while the switch is
 *   on.
 * - Joined inside that quest: the join points answer to the quest that was
 *   live on the day the friend joined, so a friend who joined before the
 *   live quest started would be promised points it never pays.
 *
 * Anything unreadable answers "no card".
 */

/** The 24-hex inviter id the API's parseReferredBy accepts. */
const INVITER_ID = /^[a-f0-9]{24}$/i;

export type InviteeMember = {
  /** The member's own account id, from the profile. */
  readonly accountId: string;
  /** When the account was created, in ms since the epoch. */
  readonly joinedAtMs: number;
};

type PromptRow = Pick<
  QuestTaskRow,
  "taskType" | "pointsValue" | "referralRules" | "questStartsAt"
>;

/**
 * The member, when their GET /user/profile document says they were invited
 * and have no verified phone; otherwise null.
 */
export function readInviteeMember(profile: unknown): InviteeMember | null {
  if (!profile || typeof profile !== "object" || Array.isArray(profile)) {
    return null;
  }
  const record = profile as Record<string, unknown>;
  const accountId = typeof record._id === "string" ? record._id.trim() : "";
  if (!accountId) return null;
  const inviter =
    typeof record.referred_by === "string" ? record.referred_by.trim() : "";
  if (!INVITER_ID.test(inviter)) return null;
  if (inviter.toLowerCase() === accountId.toLowerCase()) return null;
  const phone = record.verified_phone_e164;
  if (typeof phone === "string" && phone.trim() !== "") return null;
  if (typeof record.createdAt !== "string") return null;
  const joinedAtMs = Date.parse(record.createdAt);
  if (!Number.isFinite(joinedAtMs)) return null;
  return { accountId, joinedAtMs };
}

/**
 * Whether the card shows now. `snoozedUntilMs` is undefined while the device
 * memory is still being read, and null when the card was never dismissed.
 */
export function inviteePhonePromptVisible(input: {
  member: InviteeMember | null;
  rows: readonly PromptRow[];
  snoozedUntilMs: number | null | undefined;
  nowMs: number;
}): boolean {
  const { member, snoozedUntilMs } = input;
  if (!member) return false;
  if (snoozedUntilMs === undefined) return false;
  if (snoozedUntilMs !== null && snoozedUntilMs > input.nowMs) return false;
  return input.rows.some((row) => {
    if (row.taskType !== "friend_referral") return false;
    if (row.referralRules !== "v2") return false;
    if (!(Number.isFinite(row.pointsValue) && row.pointsValue > 0)) {
      return false;
    }
    const startsAt =
      typeof row.questStartsAt === "string"
        ? Date.parse(row.questStartsAt)
        : Number.NaN;
    return Number.isFinite(startsAt) && startsAt <= member.joinedAtMs;
  });
}
