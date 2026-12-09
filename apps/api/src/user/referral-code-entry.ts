import { Types } from 'mongoose';

import { normalizeReferralCode } from '../common/referral-code';
import type { ReferralPort } from './referral.port';

/**
 * Keep the code a friend typed, right or wrong (owner call 2026-09-17).
 *
 * The owner's words were "wrong typing is their problem" — and then the half
 * that matters here: record it as evidence anyway. A friend who types `K7M2QQ`
 * when a real code is `K7M2QX` is one character away from an invitation that
 * genuinely happened. Dropping it, which is what the signup path did, loses the
 * inviter their credit AND loses us any way of explaining it afterwards.
 *
 * So every attempt is written down, and the FAILED ones are the valuable rows.
 * A resolved code has already done its job by crediting somebody.
 *
 * NOTHING HERE CREDITS ANYBODY, including a near miss. Guessing which real
 * code somebody meant would move money on a similarity score; the rows exist so
 * a person can see the pattern, not so a rule can act on it.
 */

/**
 * Where the app asked "Did a friend invite you?" (owner-approved 2026-09-29):
 * the card shown after sign-up, and the row on the Referral page. A caller
 * that says neither is recorded as `named_after`, as before.
 */
export const NAME_MY_INVITER_SOURCES = [
  'post_signup',
  'referral_page',
] as const;

export type NameMyInviterSource = (typeof NAME_MY_INVITER_SOURCES)[number];

export const REFERRAL_CODE_ENTRY_SOURCES = [
  'signup',
  'named_after',
  ...NAME_MY_INVITER_SOURCES,
] as const;

export type ReferralCodeEntrySource =
  (typeof REFERRAL_CODE_ENTRY_SOURCES)[number];

export interface ReferralCodeEntryDeps {
  /**
   * #6467 Part 6: the entry is written through this port. There is no
   * fallback over the model here: the entry schema imports this file, so
   * this file cannot import the MongoDB adapter.
   */
  referrals: Pick<ReferralPort, 'recordCodeEntry'>;
}

export interface ReferralCodeEntryInput {
  userId: Types.ObjectId;
  /** Exactly what they typed; normalised here, never by the caller. */
  typed: string;
  resolvedInviterId?: string | null;
  source: ReferralCodeEntrySource;
}

/**
 * Never throws. A member is signing up or answering one question; no part of
 * that may fail because an evidence row did.
 */
export async function recordReferralCodeEntry(
  deps: ReferralCodeEntryDeps,
  input: ReferralCodeEntryInput,
): Promise<void> {
  /*
   * Normalised on the way IN rather than at search time, so a near-miss query
   * compares like with like. `k7m2-qq` and `K7M2QQ` are one typo between two
   * people, not two different ones.
   */
  const typed = normalizeReferralCode(input.typed);
  if (!typed) return;

  const resolved =
    typeof input.resolvedInviterId === 'string' &&
    Types.ObjectId.isValid(input.resolvedInviterId.trim())
      ? new Types.ObjectId(input.resolvedInviterId.trim())
      : null;

  try {
    await deps.referrals.recordCodeEntry({
      resolved_inviter_id: resolved,
      source: input.source,
      typed,
      user_id: input.userId,
    });
  } catch {
    // Deliberately silent: see the contract above.
  }
}
