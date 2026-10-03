/**
 * "I invited this friend, and it was never counted" (C3/A3).
 *
 * An invitation is lost more often than it looks: a friend opens the link in
 * one browser and signs up in another, or taps through an app that strips the
 * code. The invitation happened; we simply never saw it.
 *
 * THE INVITER FILES IT, not the friend (owner call 2026-09-17). The earlier
 * shape had the friend naming their own inviter, which put the form in front of
 * the one person who gains nothing by filling it in. The inviter is the one
 * whose earnings went missing, so the inviter is the one who reports it — in
 * the owner's words, "their earning = their effort".
 *
 * THE INVITER LEARNS NOTHING ABOUT THE FRIEND THEY DID NOT ALREADY KNOW. They
 * name the friend by a detail the friend handed them — an email, a phone
 * number, or the User ID shown on the friend's own profile page. We answer only
 * whether that resolves to an account this claim can act on. Nothing about the
 * friend is read back.
 *
 * A claim is a REQUEST, never a payment. Nothing here credits anybody. An
 * approved claim only writes `User.referred_by`, which is the field the bonus
 * engine already reads at conversion time — so the inviter starts earning from
 * the friend's NEXT approved conversion, exactly as they would have if the link
 * had worked. Purchases already settled are not reopened: money that has been
 * paid out is not recalculated here or anywhere else.
 *
 * APPROVAL IS AUTOMATIC once the account is found (owner call 2026-09-17).
 * Finding the account IS the check: the details came from the friend, and an
 * account that already has an inviter is refused by the rules below rather than
 * overwritten. The admin queue stays wired for the rows that predate this and
 * for a future route that needs a person, but nothing new waits in it.
 *
 * The owner was told, twice, what that costs: somebody who knows a member's
 * email can name them and take a share of their cashback, and the friend is
 * never asked. They chose it knowingly, and this comment is here so the next
 * person to read the rules does not have to rediscover the trade.
 *
 * NO TIME LIMIT (owner call 2026-09-17). The friend-side form had a 30-day
 * window from sign-up, which worked while the friend filed it at the moment
 * they noticed. An inviter notices much later — weeks on, reviewing a list — so
 * the same window would have closed the door before almost anybody reached it.
 * A person judges every claim regardless of age.
 */

export const REFERRAL_CLAIM_STATUSES = [
  'pending',
  'approved',
  'rejected',
  /*
   * Nobody was found. Stored rather than discarded so the inviter's own list
   * can show which details did not work — the one reason a row exists for an
   * attempt that credited nobody. Never reaches the admin queue: there is
   * nothing for an operator to decide about an account that does not exist.
   */
  'not_found',
] as const;

/**
 * How the inviter named their friend.
 *
 * Three, because no single one reaches everybody: a member who signed up
 * through LINE may never have verified a phone, and one who signed up by phone
 * may have no email on file. The User ID is the fallback that always exists —
 * the friend can read it off their own profile page.
 */
export const REFERRAL_CLAIM_METHODS = ['email', 'phone', 'user_id'] as const;

export type ReferralClaimMethod = (typeof REFERRAL_CLAIM_METHODS)[number];

/**
 * `referral_cycle` (#2608): the friend already sits above the inviter in the
 * inviter's own chain — they invited the inviter, directly or through people
 * in between — so recording the claim would make each the other's inviter and
 * both would earn on each other. Also answered, fail closed, when the chain is
 * too long to walk to the top (`referral-chain.ts`).
 */
export type ReferralClaimRefusal =
  | 'already_pending'
  | 'already_referred'
  | 'not_found'
  | 'referral_cycle'
  | 'self_referral';

export type ReferralClaimDecision =
  { ok: true } | { ok: false; reason: ReferralClaimRefusal };

export interface ReferralClaimEligibilityInput {
  /** The member the typed detail resolves to, or null when it resolves to none. */
  friendId?: string | null;
  /** That friend's current inviter, if the system already knows one. */
  friendReferredBy?: string | null;
  /** Whether a claim about this friend is already waiting, from anybody. */
  hasPendingClaim?: boolean;
  /** The member filing it — always the caller, never the body. */
  inviterId: string;
  /**
   * Whether the inviter's own chain (`referred_by` upwards) reaches the friend
   * — see `inviterChainReaches`. Omitted means not known to.
   */
  inviterChainReachesFriend?: boolean;
}

/**
 * Whether this inviter may file this claim at all.
 *
 * The ORDER of the checks is the message the inviter reads, so it runs from the
 * answer that settles the question to the one that merely blocks today's
 * attempt.
 *
 * Pure: no database, no clock. Every rule below is a sentence somebody can
 * check, and a rule that needed a fixture to read would not be.
 */
export function decideReferralClaimEligibility(
  input: ReferralClaimEligibilityInput,
): ReferralClaimDecision {
  /*
   * First, because nothing below it is knowable without it. Every other rule is
   * a statement about a particular friend, and we have not found one yet.
   */
  const friendId =
    typeof input.friendId === 'string' ? input.friendId.trim() : '';
  if (!friendId) return { ok: false, reason: 'not_found' };

  const inviterId =
    typeof input.inviterId === 'string' ? input.inviterId.trim() : '';
  if (!inviterId) return { ok: false, reason: 'not_found' };

  if (friendId === inviterId) return { ok: false, reason: 'self_referral' };

  /*
   * The rule that protects the money. A friend who already has an inviter is
   * already earning somebody a bonus; letting a claim move that would turn this
   * screen into a way to take another member's earnings.
   */
  const existing =
    typeof input.friendReferredBy === 'string'
      ? input.friendReferredBy.trim()
      : '';
  if (existing) return { ok: false, reason: 'already_referred' };

  // Because it is the only one that may be different tomorrow.
  if (input.hasPendingClaim === true) {
    return { ok: false, reason: 'already_pending' };
  }

  /*
   * Last on purpose, as on the friend's own path (`decideNameInviter`). It is
   * the only rule that needs reads beyond the friend's own row, so the service
   * walks the chain only once every cheaper answer has said yes.
   */
  if (input.inviterChainReachesFriend === true) {
    return { ok: false, reason: 'referral_cycle' };
  }

  return { ok: true };
}
