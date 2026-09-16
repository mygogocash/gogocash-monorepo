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

/** The three shapes an unreferred member can be stored as. */
const NO_INVITER_YET = [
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
