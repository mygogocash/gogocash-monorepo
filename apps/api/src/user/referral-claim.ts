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
 * EVERY REPORT WAITS FOR A PERSON (owner decision 2026-10-18, #3672). From
 * 2026-09-17 a found account was credited on the spot, on the inviter's word
 * alone: somebody who knew a member's email could name them and take a share
 * of their cashback, and the friend was never asked. Now a report that passes
 * the rules below is held as `pending` and settled in the admin queue, and a
 * report that matched nobody is held as `unmatched` so staff can look for the
 * account by hand. Only an operator's approval writes the inviter, through
 * `settleReferralClaim`. Reports credited before the change stay credited.
 *
 * The rules below still answer at once: a refusal that is settled the moment
 * it is read (your own details, an inviter already recorded, a loop, a
 * request already waiting) is an answer, not something to check.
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
   * Nobody was found, answered at once. Written by builds before #3672 and
   * kept so the inviter's own list still shows which details did not work.
   * Nothing new is written with it: a miss now waits as `unmatched`.
   */
  'not_found',
  /*
   * Held for a person with NO ACCOUNT ATTACHED (#3672): the typed detail
   * matched nobody when it was sent. A separate status rather than `pending`
   * because the one-open-claim index is a unique index over pending rows keyed
   * on the friend, and every row without a friend would share its null key.
   * An operator approves it only by naming the account they found by hand.
   */
  'unmatched',
] as const;

/** The stored states a person still has to decide (#3672). */
export const REFERRAL_CLAIM_WAITING = ['pending', 'unmatched'] as const;

/**
 * The three states the member's own list shows (#3672): Under review
 * (กำลังตรวจสอบ), Account found (พบบัญชีแล้ว) and Not found (ไม่พบบัญชี).
 */
export type ReferralReportStatus = 'pending' | 'approved' | 'not_found';

/**
 * What the member reads for a stored claim status.
 *
 * A rejection reads as Not found: the owner's drawing has three states and no
 * fourth for "a person said no", and the app shows anything it does not know
 * as Under review, which a decided report is not. Anything not yet decided,
 * or not recognised, reads as Under review.
 */
export function referralReportStatus(stored: unknown): ReferralReportStatus {
  if (stored === 'approved') return 'approved';
  if (stored === 'rejected' || stored === 'not_found') return 'not_found';
  return 'pending';
}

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
