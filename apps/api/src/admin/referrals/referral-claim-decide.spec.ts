import { Types } from 'mongoose';
import { ReferralsService } from './referrals.service';

const CLAIM_ID = '507f1f77bcf86cd799439044';
const FRIEND = '507f1f77bcf86cd799439022';
const INVITER = '507f1f77bcf86cd799439011';

function chain(result: unknown) {
  const query = {
    exec: jest.fn().mockResolvedValue(result),
    lean: jest.fn(),
    select: jest.fn(),
  };
  query.lean.mockReturnValue(query);
  query.select.mockReturnValue(query);
  return query;
}

/**
 * #2819 — an operator approving a missing-inviter claim (A3) is evidence
 * (owner decision D1), and it was the third writer of `referred_by` that paid
 * the inviter cash and scored them no join points. The queue it needs is
 * injected optionally, so a module without it still settles claims.
 */
function makeService(outbox?: { updateOne: jest.Mock }) {
  const userModel = {
    findById: jest.fn(() => chain({ referred_by: '' })),
    updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
  };
  const claimModel = {
    findOne: jest.fn(() =>
      chain({
        _id: new Types.ObjectId(CLAIM_ID),
        claimant_id: new Types.ObjectId(FRIEND),
        inviter_id: new Types.ObjectId(INVITER),
        status: 'pending',
      }),
    ),
    updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
  };
  const service = new ReferralsService(
    userModel as never,
    {} as never,
    {} as never,
    undefined,
    undefined,
    undefined,
    claimModel as never,
    undefined,
    undefined,
    outbox as never,
  );
  return { claimModel, service, userModel };
}

describe('ReferralsService.decideReferralClaim join points (#2819)', () => {
  it('given an approval > then the inviter join points are queued for the friend', async () => {
    const outbox = { updateOne: jest.fn().mockResolvedValue({}) };
    const { service } = makeService(outbox);

    await expect(
      service.decideReferralClaim(CLAIM_ID, {
        adminId: 'ops@gogocash.co',
        approve: true,
      }),
    ).resolves.toEqual({ settled: true, status: 'approved' });

    expect(outbox.updateOne).toHaveBeenCalledWith(
      {
        source_type: 'account_registration',
        source_event_id: `account:${FRIEND}:attribution_repaired:v1`,
      },
      {
        $setOnInsert: expect.objectContaining({
          payload: {
            user_id: FRIEND,
            referrer_id: INVITER,
            base_referral_reconciliation_required: true,
          },
        }),
      },
      { upsert: true },
    );
  });

  it('given a rejection > then nothing is queued', async () => {
    const outbox = { updateOne: jest.fn().mockResolvedValue({}) };
    const { service } = makeService(outbox);

    await service.decideReferralClaim(CLAIM_ID, {
      adminId: 'ops@gogocash.co',
      approve: false,
      reason: 'No evidence of an invitation.',
    });

    expect(outbox.updateOne).not.toHaveBeenCalled();
  });

  it('given the queue fails > then the approval still stands', async () => {
    const outbox = {
      updateOne: jest.fn().mockRejectedValue(new Error('mongo down')),
    };
    const { claimModel, service } = makeService(outbox);

    await expect(
      service.decideReferralClaim(CLAIM_ID, {
        adminId: 'ops@gogocash.co',
        approve: true,
      }),
    ).resolves.toEqual({ settled: true, status: 'approved' });

    expect(claimModel.updateOne).toHaveBeenCalledTimes(1);
  });

  it('given no queue registered > then an approval settles exactly as before', async () => {
    const { service, userModel } = makeService();

    await expect(
      service.decideReferralClaim(CLAIM_ID, {
        adminId: 'ops@gogocash.co',
        approve: true,
      }),
    ).resolves.toEqual({ settled: true, status: 'approved' });

    expect(userModel.updateOne).toHaveBeenCalledTimes(1);
  });
});
