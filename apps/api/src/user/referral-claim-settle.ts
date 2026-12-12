import { Types } from 'mongoose';

import { memberLogRef } from '../common/member-log-ref';
import {
  buildReferralAttributionRepairedOutboxDoc,
  parseReferredBy,
} from '../quest-task-engine/referral-phone-verified-recovery';
import { MergedAccountUnresolvedError } from './merged-account';
import { hasMergePointer, mergedAccountRefusal } from './merged-account-lock';
import {
  type ReferredByLookup,
  inviterChainReaches,
  inviterRows,
  keptInviterId,
  referredByReader,
  referredByReaderFrom,
} from './referral-chain';

/**
 * An operator settling one missing-inviter claim (A3).
 *
 * This is the only place in the referral system where a human decision changes
 * who earns from whom, so the rules are narrow and stated once:
 *
 * NOTHING IS PAID HERE. Approval writes `User.referred_by`, and queues the
 * inviter's quest join points for the consumer to decide on (#2819).
 * `referred_by` is the field the bonus engine already reads at conversion time,
 * so the inviter starts earning from the friend's NEXT approved conversion.
 * Purchases already settled are not reopened; paid money is never recalculated.
 *
 * AN EXISTING INVITER IS NEVER OVERWRITTEN. Between filing and approval the
 * friend may have gained one by the ordinary route, and an approval that
 * replaced it would move a bonus from one member to another with no record of
 * why. The condition is carried in the update filter as well as checked before
 * it, so a race cannot slip between the read and the write.
 *
 * THE STAMP GOES FIRST, AND ONLY THE CALL THAT WON IT WRITES (#5225). Two
 * decisions on one claim can both read it waiting: two admins, or one pressing
 * again after the panel reopened. The stamp is a compare-and-set on the status
 * the claim was read in, so exactly one of them matches it. That call alone
 * writes `referred_by` and queues points; the other answers `not_pending` and
 * writes nothing. The member write used to go first and the stamp's result was
 * never read, so an Approve could land its inviter, lose the stamp to a Reject
 * and still answer "approved": an inviter earning from a friend whose claim
 * reads Rejected, with join points queued for it.
 *
 * AN APPROVAL THE MEMBER WRITE THEN REFUSES PUTS THE CLAIM BACK. The refusals
 * above (`already_referred`, `referral_cycle`) are decided on a read, and a
 * write landing beside this one can still turn an approval into one of them
 * after the stamp. The claim then returns to the status it was read in, with
 * nothing recorded on it, so it stays waiting for an operator as it always
 * did. The put-back matches only the stamp this call made, so it cannot undo
 * somebody else's decision, and it re-enters the one-open-claim index like any
 * waiting claim. A put-back that fails is an error, never "nothing was
 * changed": a claim stamped approved with no inviter written is the one state
 * nothing else would notice. It takes a crash or an outage between two writes
 * to leave one, or a report filed for the same friend while this claim was
 * stamped, which the index then keeps the put-back from re-entering. The
 * operator's add-only repair (#2608) is the way out.
 *
 * NO LOOPS (#2608). An approval whose inviter was themselves invited by the
 * friend, directly or further up, is refused as `referral_cycle` and the claim
 * keeps waiting, like `already_referred`, for the operator to reject. So is
 * one whose chain is too long to walk, or runs through a merge link the walk
 * cannot follow (#9000): neither has been shown loop-free.
 *
 * A FRIEND WHOSE ACCOUNT WAS MERGED INTO ANOTHER ONE IS REFUSED (#9000). The
 * walk follows each inviter it reads through merges before comparing it with
 * the friend, so it never meets a closed friend: a loop back through one
 * reads as clear, and the write would land on the closed row. An approval
 * naming one answers 409 `MEMBER_ACCOUNT_MERGED` before the stamp, so the
 * claim keeps waiting and nothing is written; a rejection still settles.
 * Following the pointer to the kept account (#4336 AC 10) is a separate
 * change. The check is a read, not a lock: it narrows the window, and a merge
 * landing between it and the write is not caught here.
 *
 * AN INVITER WHOSE ACCOUNT WAS MERGED INTO ANOTHER ONE IS THAT ACCOUNT
 * (#9096). An approval forwards the inviter the claim names to the kept
 * account before the self check and the loop walk, and the write and the
 * join points name the kept account, never the closed one. The claim keeps
 * the inviter it was filed with. An inviter whose own merge link cannot be
 * followed is refused as `referral_cycle`, like a broken link in its chain.
 *
 * A REPORT THAT MATCHED NOBODY (#3672) waits as `unmatched`, with no friend on
 * it. The operator approves it only by naming the account they found by hand
 * (`friendId`), and that account then meets every rule above: it must exist
 * (`no_account`), must not be the inviter (`self_referral`), must have no
 * inviter yet, and must not close a loop. The account is stamped on the claim
 * with the approval, so the trail says who was credited.
 */

export type ReferralClaimSettlement =
  | { settled: true; status: 'approved' | 'rejected' }
  | {
      settled: false;
      status:
        | 'already_referred'
        | 'no_account'
        | 'not_found'
        | 'not_pending'
        | 'referral_cycle'
        | 'self_referral';
    };

export interface ReferralClaimSettleDeps {
  claimModel: {
    findOne(filter: Record<string, unknown>): {
      lean(): { exec(): Promise<Record<string, unknown> | null> };
    };
    /**
     * Read for `matchedCount` only: it is how a decision learns whether it won
     * the claim (#5225). A result that says nothing counts as a loss.
     */
    updateOne(
      filter: Record<string, unknown>,
      update: Record<string, unknown>,
    ): Promise<{ matchedCount?: number } | null | undefined>;
  };
  userModel: {
    findById(id: unknown): {
      select(fields: string): {
        lean(): { exec(): Promise<Record<string, unknown> | null> };
      };
    };
    updateOne(
      filter: Record<string, unknown>,
      update: Record<string, unknown>,
    ): Promise<{ modifiedCount?: number } | null>;
  };
  /**
   * Where an approval queues the inviter's JOIN POINTS (#2819). An operator's
   * approval is evidence (owner decision D1), so it earns them. Optional so a
   * caller without it still settles claims exactly as before.
   */
  questOutboxModel?: ReferralJoinPointsOutbox;
  /** Where a credit that could not queue its points is reported, ids only. */
  warn?: (message: string) => void;
}

export interface ReferralClaimSettleInput {
  adminId: string;
  approve: boolean;
  claimId: string;
  /**
   * The friend's account, found by hand, for a report no account matched
   * (`unmatched`, #3672). Read only for that status: a `pending` claim already
   * names the friend the inviter meant, and an operator approves that person,
   * not somebody else.
   */
  friendId?: string | null;
  now: Date;
  reason?: string | null;
}

const ACCOUNT_ID = /^[a-f0-9]{24}$/i;

/**
 * The three shapes an unreferred member can be stored as.
 *
 * Exported so the automatic approval on the filing path uses THIS condition
 * rather than a second copy of it. Two copies of "who may be credited" is two
 * places to get the money wrong.
 */
export const NO_INVITER_YET = [
  { referred_by: { $exists: false } },
  { referred_by: '' },
  { referred_by: null },
];

/** What recording an inviter needs from the member collection. */
export interface InviterWriteUserModel extends ReferredByLookup {
  updateOne(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
  ): Promise<{ modifiedCount?: number } | null>;
}

export type InviterWriteOutcome =
  'written' | 'already_referred' | 'referral_cycle';

/**
 * Record `inviterId` as `friendId`'s inviter: only while the friend has none,
 * and never so that the two end up each other's inviter (#2608).
 *
 * Every write of `referred_by` on an existing member goes through here — the
 * inviter's report, the friend's own answer, the operator's approval and the
 * nightly matcher. (Sign-up writes it too, onto an account so new that no
 * chain can lead back to it. The admin repair writes inside its own
 * transaction and walks the same chain with the same helper.)
 *
 * CALLERS WALK THE CHAIN FIRST, so an ordinary loop is refused without a
 * write and in the caller's own words. That read cannot see a write landing at
 * the same moment on a DIFFERENT member: A naming B while B names A each walk
 * a clear chain, and the no-inviter filter cannot help because each writes a
 * different document. So once this write has landed the chain is walked
 * again. Of any writes that close a loop, the last to land sees all the
 * others when it re-walks, so a loop can never stand; at worst both sides are
 * refused and may simply try again.
 *
 * THE TAKE-BACK MATCHES ONLY ITS OWN VALUE (`referred_by` still this inviter),
 * so it can never remove an inviter somebody else recorded. It runs before any
 * join points are queued or any record is made, so a refused credit leaves
 * nothing behind. A re-walk that cannot read takes the write back too and
 * rethrows: fail closed.
 */
export async function recordInviterIfUnset(
  userModel: InviterWriteUserModel,
  input: { friendId: Types.ObjectId; inviterId: string },
): Promise<InviterWriteOutcome> {
  const friendHex = String(input.friendId).toLowerCase();
  if (String(input.inviterId).trim().toLowerCase() === friendHex) {
    return 'referral_cycle';
  }

  const written = await userModel.updateOne(
    { $or: NO_INVITER_YET, _id: input.friendId },
    { $set: { referred_by: input.inviterId } },
  );
  if (!Number(written?.modifiedCount ?? 0)) return 'already_referred';

  let loops = true;
  try {
    loops = await inviterChainReaches(
      referredByReader(userModel),
      input.inviterId,
      friendHex,
    );
  } finally {
    if (loops) {
      await userModel.updateOne(
        { _id: input.friendId, referred_by: input.inviterId },
        { $unset: { referred_by: '' } },
      );
    }
  }
  return loops ? 'referral_cycle' : 'written';
}

/** The one method of the quest outbox a join-points row needs. */
export interface ReferralJoinPointsOutbox {
  updateOne(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options: Record<string, unknown>,
  ): Promise<unknown>;
}

/**
 * Evidence that earns the inviter JOIN POINTS as well as the cash (owner
 * decision D1, #2819).
 *
 * Our own funnel watching the friend arrive, or the friend saying who invited
 * them, is evidence somebody can vouch for. The inviter's word alone is not:
 * the friend is never asked, so points for it would let an inviter farm quest
 * rank by naming members who have no inviter yet. Those credits still write
 * `referred_by`, and still earn cash, exactly as the owner decided.
 */
const JOIN_POINTS_EVIDENCE: ReadonlySet<string> = new Set([
  'route',
  'typed_code',
  'friend_named',
]);

function evidenceEarnsJoinPoints(evidence: unknown): boolean {
  return typeof evidence === 'string' && JOIN_POINTS_EVIDENCE.has(evidence);
}

/**
 * Queue the inviter's JOIN POINTS for a friend credited after sign-up (#2819).
 *
 * The cash needs nothing more than `referred_by`, which the bonus engine reads
 * at the friend's next purchase. The points settle from a quest outbox row, and
 * the row written at sign-up named nobody, so without this the inviter is paid
 * cash and silently scores nothing.
 *
 * THE SAME ROW THE NIGHTLY RECONCILER WRITES, event id and all. A repaired
 * attribution is one event whichever path repaired it: the insert-only upsert
 * collapses a second attempt into the first, where a fresh id at the same
 * transition version would collide in the contribution index and retry
 * forever. The consumer already refuses to pay one friend's join points twice
 * across every quest, so this row and the phone rescue can both exist.
 *
 * ONLY AFTER THE MEMBER WRITE LANDED. The consumer trusts the row's inviter
 * and never re-reads the member, so a row queued for a credit that lost its
 * race would pay whoever lost it. Callers invoke this only on a modified row.
 *
 * Best-effort: the credit already stands and must not be undone by a queue
 * that would not take the row. Answers whether the row is queued, and reports
 * a miss through `warn` with account ids only.
 */
export async function queueReferralJoinPoints(
  outbox: ReferralJoinPointsOutbox,
  input: { friendId: Types.ObjectId; inviterId: string; now: Date },
  warn?: (message: string) => void,
): Promise<boolean> {
  const friend = parseReferredBy(String(input.friendId ?? ''));
  const inviter = parseReferredBy(input.inviterId);
  if (!friend) return false;
  if (!inviter) {
    warn?.(
      `Referral join points not queued for friend=${friend.toHexString()}: the inviter id is not an account id`,
    );
    return false;
  }
  if (inviter.equals(friend)) return false;

  try {
    const doc = buildReferralAttributionRepairedOutboxDoc({
      userId: friend,
      referrerId: inviter,
      occurredAt: input.now,
    });
    await outbox.updateOne(
      { source_type: doc.source_type, source_event_id: doc.source_event_id },
      { $setOnInsert: doc },
      { upsert: true },
    );
    return true;
  } catch (error) {
    warn?.(
      `Referral join points not queued for friend=${friend.toHexString()} inviter=${inviter.toHexString()}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return false;
  }
}

/**
 * True when the only thing behind this friend's stored inviter is that
 * inviter's own unvouched report (owner decision D1, #2819).
 *
 * The phone rescue queues join points for whatever `referred_by` holds, so an
 * evidence gate on the claim path alone would be undone at the friend's next
 * phone sign-in. The claim rows are the one record of how an inviter was
 * established after sign-up: `creditReferralClaimNow` leaves an automatic,
 * approved row for every credit it makes, labelled with its evidence.
 *
 * An automatic row with no label is an inviter's report too. Every other
 * automatic writer always labels its rows; only the inviter route ran for a few
 * hours before the label existed. An operator's approval is never "only their
 * word" — a person looked. No rows at all means the inviter came from sign-up,
 * which is the link itself.
 *
 * `inviterId` may be a list: an inviter and every account merged into it
 * (#4336 slice B2 review M2, `mergeFamilyIds`). After a merge the friend's
 * `referred_by` names the kept account while the claim still names the
 * closed one, and both are the same inviter.
 */
export function attributionRestsOnInviterWord(
  claims: readonly Record<string, unknown>[],
  inviterId: string | readonly string[],
): boolean {
  const inviters = new Set(
    typeof inviterId === 'string' ? [inviterId] : inviterId,
  );
  const naming = claims.filter(
    (row) =>
      row.status === 'approved' && inviters.has(String(row.inviter_id ?? '')),
  );
  return (
    naming.length > 0 &&
    naming.every(
      (row) =>
        row.decided_by === 'auto' && !evidenceEarnsJoinPoints(row.evidence),
    )
  );
}

/**
 * The log line for an approval refused over a merge link the walk cannot
 * follow (#9000): the claim, the reason and the member's `memberLogRef`, never
 * the whole id the error's own message carries (P-L3, #5862).
 */
function unfollowableMergeLinkNote(
  claimId: unknown,
  error: MergedAccountUnresolvedError,
): string {
  return `Referral claim ${String(claimId)} not approved: the inviter chain runs through a merge link that cannot be followed (${error.reason} at userRef=${memberLogRef(error.at)}). The claim keeps waiting.`;
}

export async function settleReferralClaim(
  deps: ReferralClaimSettleDeps,
  input: ReferralClaimSettleInput,
): Promise<ReferralClaimSettlement> {
  if (!Types.ObjectId.isValid(input.claimId)) {
    return { settled: false, status: 'not_found' };
  }

  const claim = await deps.claimModel
    .findOne({ _id: new Types.ObjectId(input.claimId) })
    .lean()
    .exec();
  if (!claim) return { settled: false, status: 'not_found' };
  const waitingAs = claim.status;
  if (waitingAs !== 'pending' && waitingAs !== 'unmatched') {
    return { settled: false, status: 'not_pending' };
  }

  let claimantId = claim.claimant_id as Types.ObjectId;
  // The inviter the claim was filed with. An approval forwards it below to
  // the account it was merged into, if any (#9096).
  let inviterId = String(claim.inviter_id ?? '');

  if (input.approve) {
    if (waitingAs === 'unmatched') {
      const named =
        typeof input.friendId === 'string' ? input.friendId.trim() : '';
      if (!ACCOUNT_ID.test(named)) {
        return { settled: false, status: 'no_account' };
      }
      claimantId = new Types.ObjectId(named);
      if (claimantId.toHexString() === inviterId.toLowerCase()) {
        return { settled: false, status: 'self_referral' };
      }
    }

    const claimant = await deps.userModel
      .findById(claimantId)
      .select('referred_by merged_into_user_id')
      .lean()
      .exec();
    // A pending claim's friend was found when it was sent; an id typed by
    // hand has to be shown to be somebody before anything is written.
    if (waitingAs === 'unmatched' && !claimant) {
      return { settled: false, status: 'no_account' };
    }
    // A friend whose account was merged into another one (#9000): the walk
    // below never meets a closed friend, and the write would land on it. Any
    // stored pointer counts, a malformed one included.
    if (hasMergePointer(claimant)) throw mergedAccountRefusal();

    const existing =
      typeof claimant?.referred_by === 'string'
        ? claimant.referred_by.trim()
        : '';
    if (existing) return { settled: false, status: 'already_referred' };

    // The inviter may have been merged into another account while the claim
    // waited (#9096): the kept account is the inviter, so the self check,
    // the walk, the write and the join points name it. The walk reads
    // through the same rows: each account once.
    const rows = inviterRows(deps.userModel);
    try {
      inviterId = await keptInviterId(rows, inviterId);
    } catch (error) {
      if (!(error instanceof MergedAccountUnresolvedError)) throw error;
      deps.warn?.(unfollowableMergeLinkNote(claim._id, error));
      return { settled: false, status: 'referral_cycle' };
    }
    if (inviterId.toLowerCase() === String(claimantId).toLowerCase()) {
      return { settled: false, status: 'self_referral' };
    }

    // The claimant invited the inviter, directly or further up (#2608). A
    // merge link the walk cannot follow has not been shown loop-free, like a
    // chain too long to walk, so it is refused the same way (#9000).
    let loops: boolean;
    try {
      loops = await inviterChainReaches(
        referredByReaderFrom(rows),
        inviterId,
        String(claimantId),
      );
    } catch (error) {
      if (!(error instanceof MergedAccountUnresolvedError)) throw error;
      deps.warn?.(unfollowableMergeLinkNote(claim._id, error));
      loops = true;
    }
    if (loops) return { settled: false, status: 'referral_cycle' };
  }

  // The stamp decides who wins (#5225). It is a compare-and-set on the status
  // this call read, so of two decisions that both saw the claim waiting exactly
  // one matches it. Everything after it belongs to that call alone.
  const status = input.approve ? 'approved' : 'rejected';
  // The account found by hand, so the trail names who was credited.
  const namesTheFriend = input.approve && waitingAs === 'unmatched';
  const stamped = await deps.claimModel.updateOne(
    { _id: claim._id, status: waitingAs },
    {
      $set: {
        ...(namesTheFriend ? { claimant_id: claimantId } : {}),
        decided_at: input.now,
        decided_by: input.adminId,
        ...(input.reason ? { decided_reason: input.reason } : {}),
        status,
      },
    },
  );
  if (!Number(stamped?.matchedCount ?? 0)) {
    return { settled: false, status: 'not_pending' };
  }
  if (!input.approve) return { settled: true, status };

  // Back to the status the claim was read in, with nothing of this decision
  // left on it. The filter is this call's own stamp.
  const putBack = async (): Promise<void> => {
    try {
      await deps.claimModel.updateOne(
        {
          _id: claim._id,
          decided_at: input.now,
          decided_by: input.adminId,
          status,
        },
        {
          $set: { status: waitingAs },
          $unset: {
            decided_at: '',
            decided_by: '',
            decided_reason: '',
            ...(namesTheFriend ? { claimant_id: '' } : {}),
          },
        },
      );
    } catch (error) {
      deps.warn?.(
        `Referral claim ${String(claim._id)} is stamped ${status} but the approval did not land, and the claim could not be put back to waiting: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      throw error;
    }
  };

  let written: InviterWriteOutcome;
  try {
    written = await recordInviterIfUnset(deps.userModel, {
      friendId: claimantId,
      inviterId,
    });
  } catch (error) {
    if (!(error instanceof MergedAccountUnresolvedError)) {
      // The write failed, or took itself back and rethrew: that error is the
      // answer. A put-back that fails too has already been reported.
      await putBack().catch(() => undefined);
      throw error;
    }
    // A merge link that broke beside the write (#9000). The write has taken
    // itself back, so this is the loop refusal below: the claim is put back.
    deps.warn?.(unfollowableMergeLinkNote(claim._id, error));
    written = 'referral_cycle';
  }
  // Somebody won the race between the read above and this write, or a write
  // landing beside it closed a loop. Either way the claim goes back to
  // waiting, which is the state an operator can act on.
  if (written !== 'written') {
    await putBack();
    return { settled: false, status: written };
  }

  // Only the call that won the stamp and landed the member write gets here:
  // see queueReferralJoinPoints.
  if (deps.questOutboxModel) {
    await queueReferralJoinPoints(
      deps.questOutboxModel,
      { friendId: claimantId, inviterId, now: input.now },
      deps.warn,
    );
  }

  return { settled: true, status };
}

export interface CreditReferralClaimDeps {
  claimModel: {
    create(doc: Record<string, unknown>): Promise<unknown>;
  };
  /** Written through `recordInviterIfUnset`, which also walks the chain. */
  userModel: InviterWriteUserModel;
  /**
   * Where a credit backed by evidence queues the inviter's JOIN POINTS
   * (#2819). Optional so a caller without it still credits exactly as before.
   */
  questOutboxModel?: ReferralJoinPointsOutbox;
  /** Where a credit that could not queue its points is reported, ids only. */
  warn?: (message: string) => void;
}

export interface CreditReferralClaimInput {
  friendId: Types.ObjectId;
  inviterId: string;
  masked: string;
  namedBy: string;
  now: Date;
  /**
   * Why this attribution should be believed — `route` when our own funnel
   * watched the friend arrive on this inviter's invite, `inviter_reported`
   * when the only source is the inviter's own word.
   *
   * The owner chose to credit both and to record the difference, so that if
   * the trusted kind is ever abused the abuse is visible rather than
   * invisible. It is only recordable at the moment of crediting, which is
   * here.
   *
   * It also decides the join points (D1, #2819): `route` and `friend_named`
   * queue them, the inviter's word alone and a missing label do not.
   */
  evidence?: string;
}

/**
 * Crediting an inviter at once, with no person in between.
 *
 * Today that is the friend's own "Who invited you?" answer. The inviter's
 * missing-friend report used it from 2026-09-17 until #3672, and now waits
 * for an operator instead (`settleReferralClaim`).
 *
 * The same write the operator queue performs, on the filing path instead of
 * behind a person. It lives beside `settleReferralClaim` rather than inside the
 * service because it moves money, and money writes should be readable — and
 * testable — without standing a Nest module up around them.
 *
 * Every invariant the settle path states holds here, for the same reasons,
 * except the order of the two writes:
 *
 * AN EXISTING INVITER IS NEVER OVERWRITTEN, and the condition travels in the
 * update filter rather than only in a read before it, so nothing can slip in
 * between. `NO_INVITER_YET` is shared with the settle path: one definition of
 * who may be credited.
 *
 * THE MEMBER WRITE GOES FIRST here, unlike the settle path (#5225), because
 * there is no claim row to win: the record is created after the credit, so two
 * calls cannot meet on it, and the member filter already lets only one credit
 * land. If the record afterwards fails, the credit stands and a retry reads
 * `already_referred`, the safe end state. The opposite order would file an
 * approval that never moved anything.
 *
 * NOTHING IS PAID HERE either. It writes `referred_by`, which is what the bonus
 * engine reads at the friend's NEXT approved conversion, and, when the evidence
 * earns them, queues the inviter's quest join points (#2819). Settled purchases
 * are not reopened.
 *
 * NO LOOPS (#2608). Callers refuse a loop they can see before calling; the
 * write itself takes the credit back when one appears beside it, and then
 * nothing is queued or recorded (`recordInviterIfUnset`).
 */
export async function creditReferralClaimNow(
  deps: CreditReferralClaimDeps,
  input: CreditReferralClaimInput,
): Promise<
  | { credited: true }
  | { credited: false; reason: 'already_referred' | 'referral_cycle' }
> {
  const written = await recordInviterIfUnset(deps.userModel, {
    friendId: input.friendId,
    inviterId: input.inviterId,
  });
  if (written !== 'written') return { credited: false, reason: written };

  // Between the member write and the record: see queueReferralJoinPoints.
  if (deps.questOutboxModel && evidenceEarnsJoinPoints(input.evidence)) {
    await queueReferralJoinPoints(
      deps.questOutboxModel,
      { friendId: input.friendId, inviterId: input.inviterId, now: input.now },
      deps.warn,
    );
  }

  await deps.claimModel
    .create({
      claimant_id: input.friendId,
      decided_at: input.now,
      // Not an operator id: the trail has to say a rule did this, not a person,
      // or the next reader goes looking for who approved it.
      decided_by: 'auto',
      ...(input.evidence ? { evidence: input.evidence } : {}),
      inviter_id: input.inviterId,
      masked: input.masked,
      ...(input.namedBy ? { named_by: input.namedBy } : {}),
      status: 'approved',
    })
    .catch((err: unknown) => {
      deps.warn?.(
        `referral_claim_audit_write_failed friend=${String(input.friendId)} inviter=${input.inviterId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return null;
    });

  return { credited: true };
}
