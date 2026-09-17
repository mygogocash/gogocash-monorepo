import { Types } from 'mongoose';

/**
 * An operator settling one missing-inviter claim (A3).
 *
 * This is the only place in the referral system where a human decision changes
 * who earns from whom, so the rules are narrow and stated once:
 *
 * NOTHING IS PAID HERE. Approval writes `User.referred_by` and stops. That is
 * the field the bonus engine already reads at conversion time, so the inviter
 * starts earning from the friend's NEXT approved conversion. Purchases already
 * settled are not reopened; paid money is never recalculated.
 *
 * AN EXISTING INVITER IS NEVER OVERWRITTEN. Between filing and approval the
 * friend may have gained one by the ordinary route, and an approval that
 * replaced it would move a bonus from one member to another with no record of
 * why. The condition is carried in the update filter as well as checked before
 * it, so a race cannot slip between the read and the write.
 *
 * THE MEMBER WRITE GOES FIRST. If stamping the claim afterwards fails, an
 * operator sees a claim still waiting and tries again — and the retry finds the
 * friend already referred and refuses, which is the safe end state. The
 * opposite order would mark a claim approved with no inviter written, and
 * nothing would ever notice.
 */

export type ReferralClaimSettlement =
  | { settled: true; status: 'approved' | 'rejected' }
  | {
      settled: false;
      status: 'already_referred' | 'not_found' | 'not_pending';
    };

export interface ReferralClaimSettleDeps {
  claimModel: {
    findOne(filter: Record<string, unknown>): {
      lean(): { exec(): Promise<Record<string, unknown> | null> };
    };
    updateOne(
      filter: Record<string, unknown>,
      update: Record<string, unknown>,
    ): Promise<unknown>;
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
}

export interface ReferralClaimSettleInput {
  adminId: string;
  approve: boolean;
  claimId: string;
  now: Date;
  reason?: string | null;
}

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
  if (claim.status !== 'pending') {
    return { settled: false, status: 'not_pending' };
  }

  const claimantId = claim.claimant_id as Types.ObjectId;
  const inviterId = String(claim.inviter_id ?? '');

  if (input.approve) {
    const claimant = await deps.userModel
      .findById(claimantId)
      .select('referred_by')
      .lean()
      .exec();

    const existing =
      typeof claimant?.referred_by === 'string'
        ? claimant.referred_by.trim()
        : '';
    if (existing) return { settled: false, status: 'already_referred' };

    const written = await deps.userModel.updateOne(
      { $or: NO_INVITER_YET, _id: claimantId },
      { $set: { referred_by: inviterId } },
    );
    // Zero modified means somebody won the race between the read above and this
    // write. The claim stays waiting, which is the state an operator can act on.
    if (!Number(written?.modifiedCount ?? 0)) {
      return { settled: false, status: 'already_referred' };
    }
  }

  const status = input.approve ? 'approved' : 'rejected';
  await deps.claimModel.updateOne(
    { _id: claim._id, status: 'pending' },
    {
      $set: {
        decided_at: input.now,
        decided_by: input.adminId,
        ...(input.reason ? { decided_reason: input.reason } : {}),
        status,
      },
    },
  );

  return { settled: true, status };
}

export interface CreditReferralClaimDeps {
  claimModel: {
    create(doc: Record<string, unknown>): Promise<unknown>;
  };
  userModel: {
    updateOne(
      filter: Record<string, unknown>,
      update: Record<string, unknown>,
    ): Promise<{ modifiedCount?: number } | null>;
  };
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
   */
  evidence?: string;
}

/**
 * Crediting an inviter the moment their friend is found (owner call 2026-09-17).
 *
 * The same write the operator queue performs, on the filing path instead of
 * behind a person. It lives beside `settleReferralClaim` rather than inside the
 * service because it moves money, and money writes should be readable — and
 * testable — without standing a Nest module up around them.
 *
 * Every invariant the settle path states holds here, for the same reasons:
 *
 * AN EXISTING INVITER IS NEVER OVERWRITTEN, and the condition travels in the
 * update filter rather than only in a read before it, so nothing can slip in
 * between. `NO_INVITER_YET` is shared with the settle path: one definition of
 * who may be credited.
 *
 * THE MEMBER WRITE GOES FIRST. If the record afterwards fails, the credit
 * stands and a retry reads `already_referred` — the safe end state. The
 * opposite order would file an approval that never moved anything.
 *
 * NOTHING IS PAID HERE either. It writes `referred_by`, which is what the bonus
 * engine reads at the friend's NEXT approved conversion. Settled purchases are
 * not reopened.
 */
export async function creditReferralClaimNow(
  deps: CreditReferralClaimDeps,
  input: CreditReferralClaimInput,
): Promise<{ credited: boolean }> {
  const written = await deps.userModel.updateOne(
    { $or: NO_INVITER_YET, _id: input.friendId },
    { $set: { referred_by: input.inviterId } },
  );
  if (!Number(written?.modifiedCount ?? 0)) return { credited: false };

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
      named_by: input.namedBy,
      status: 'approved',
    })
    .catch(() => null);

  return { credited: true };
}
