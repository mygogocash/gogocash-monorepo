/**
 * "Someone invited me, and it was not counted" (C3/A3).
 *
 * An invitation is lost more often than it looks: a friend opens the link in
 * one browser and signs up in another, or taps through an app that strips the
 * code. The invitation happened; we simply never saw it.
 *
 * A claim is a REQUEST, never a payment. Nothing here credits anybody. An
 * approved claim only writes `User.referred_by`, which is the field the bonus
 * engine already reads at conversion time — so the inviter starts earning from
 * the friend's NEXT approved conversion, exactly as they would have if the link
 * had worked. Purchases already settled are not reopened: money that has been
 * paid out is not recalculated here or anywhere else.
 *
 * Every claim is decided by a person in the admin queue. There is deliberately
 * no automatic approval: the whole reason a claim exists is that the evidence
 * is missing, and a rule that could settle it without evidence would settle the
 * fraudulent ones too.
 */

/**
 * How long after signing up a claim can still be filed.
 *
 * A window rather than forever. An invitation is a thing that happened at
 * sign-up; a claim filed a year later is a request to rewrite history, and
 * nobody — operator or member — can check it by then.
 */
export const REFERRAL_CLAIM_WINDOW_DAYS = 30;

export const REFERRAL_CLAIM_STATUSES = [
  'pending',
  'approved',
  'rejected',
] as const;

export type ReferralClaimRefusal =
  | 'already_pending'
  | 'already_referred'
  | 'self_referral'
  | 'unknown_code'
  | 'window_closed';

export type ReferralClaimDecision =
  { ok: true } | { ok: false; reason: ReferralClaimRefusal };

export interface ReferralClaimEligibilityInput {
  claimantId: string;
  /** When the claimant's own account was created. */
  claimantJoinedAt?: Date | null;
  /** Their current inviter, if the system already knows one. */
  claimantReferredBy?: string | null;
  hasPendingClaim?: boolean;
  /** The member the typed code resolves to, or null when it resolves to none. */
  inviterId?: string | null;
  now: Date;
}

function daysBetween(from: Date, to: Date): number {
  return (to.getTime() - from.getTime()) / 86_400_000;
}

/**
 * Whether this member may file this claim at all.
 *
 * The ORDER of the checks is the message the member reads, so it runs from the
 * answer that settles the question to the one that merely blocks today's
 * attempt. Someone who already has an inviter should hear that rather than "we
 * cannot read your join date" — the first is the real answer, the second sends
 * them to support for nothing.
 *
 * Pure: no database, no clock. Every rule below is a sentence somebody can
 * check, and a rule that needed a fixture to read would not be.
 */
export function decideReferralClaimEligibility(
  input: ReferralClaimEligibilityInput,
): ReferralClaimDecision {
  /*
   * The rule that protects the money, and the reason it is first. A member who
   * already has an inviter is already earning somebody a bonus; letting a claim
   * move that would turn this screen into a way to take another member's
   * earnings.
   */
  const existing =
    typeof input.claimantReferredBy === 'string'
      ? input.claimantReferredBy.trim()
      : '';
  if (existing) return { ok: false, reason: 'already_referred' };

  const inviterId =
    typeof input.inviterId === 'string' ? input.inviterId.trim() : '';
  if (!inviterId) return { ok: false, reason: 'unknown_code' };
  if (inviterId === input.claimantId?.trim()) {
    return { ok: false, reason: 'self_referral' };
  }

  // No join date means the window cannot be checked, and an unverifiable claim
  // is refused rather than waved through.
  const joined =
    input.claimantJoinedAt instanceof Date &&
    !Number.isNaN(input.claimantJoinedAt.getTime())
      ? input.claimantJoinedAt
      : null;
  if (!joined || daysBetween(joined, input.now) > REFERRAL_CLAIM_WINDOW_DAYS) {
    return { ok: false, reason: 'window_closed' };
  }

  if (input.hasPendingClaim === true) {
    return { ok: false, reason: 'already_pending' };
  }

  return { ok: true };
}
