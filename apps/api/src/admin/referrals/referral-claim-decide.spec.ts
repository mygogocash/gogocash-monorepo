import { Types } from 'mongoose';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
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
    // What Mongoose answers a stamp that matched the claim (#5225).
    updateOne: jest
      .fn()
      .mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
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
      service.decideReferralClaim(
        CLAIM_ID,
        {
          adminId: 'ops@gogocash.co',
          approve: true,
        },
        HQ_ACCESS,
      ),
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

    await service.decideReferralClaim(
      CLAIM_ID,
      {
        adminId: 'ops@gogocash.co',
        approve: false,
        reason: 'No evidence of an invitation.',
      },
      HQ_ACCESS,
    );

    expect(outbox.updateOne).not.toHaveBeenCalled();
  });

  it('given the queue fails > then the approval still stands', async () => {
    const outbox = {
      updateOne: jest.fn().mockRejectedValue(new Error('mongo down')),
    };
    const { claimModel, service } = makeService(outbox);

    await expect(
      service.decideReferralClaim(
        CLAIM_ID,
        {
          adminId: 'ops@gogocash.co',
          approve: true,
        },
        HQ_ACCESS,
      ),
    ).resolves.toEqual({ settled: true, status: 'approved' });

    expect(claimModel.updateOne).toHaveBeenCalledTimes(1);
  });

  it('given no queue registered > then an approval settles exactly as before', async () => {
    const { service, userModel } = makeService();

    await expect(
      service.decideReferralClaim(
        CLAIM_ID,
        {
          adminId: 'ops@gogocash.co',
          approve: true,
        },
        HQ_ACCESS,
      ),
    ).resolves.toEqual({ settled: true, status: 'approved' });

    expect(userModel.updateOne).toHaveBeenCalledTimes(1);
  });
});

/**
 * #3672 — every missing-friend report waits for a person, including one that
 * matched no account (`unmatched`). The Waiting tab shows both kinds, and an
 * operator approves an unmatched one by naming the account found by hand.
 */
describe('ReferralsService missing-friend review queue (#3672)', () => {
  function listService(rows: Record<string, unknown>[]) {
    const find = jest.fn(() => {
      const query = {
        exec: jest.fn().mockResolvedValue(rows),
        lean: jest.fn(),
        limit: jest.fn(),
        skip: jest.fn(),
        sort: jest.fn(),
      };
      for (const step of ['lean', 'limit', 'skip', 'sort'] as const) {
        query[step].mockReturnValue(query);
      }
      return query;
    });
    const countDocuments = jest.fn(() => ({
      exec: jest.fn().mockResolvedValue(rows.length),
    }));
    const userModel = {
      find: jest.fn(() => chain([{ _id: INVITER, username: 'inviter' }])),
    };
    const service = new ReferralsService(
      userModel as never,
      {} as never,
      {} as never,
      undefined,
      undefined,
      undefined,
      { countDocuments, find } as never,
    );
    return { countDocuments, find, service };
  }

  it('given the Waiting tab > then it lists held reports with and without an account', async () => {
    const { countDocuments, find, service } = listService([
      {
        _id: new Types.ObjectId(CLAIM_ID),
        createdAt: new Date('2026-10-20T01:00:00.000Z'),
        evidence: 'route',
        inviter_id: new Types.ObjectId(INVITER),
        masked: 'friend•••',
        named_by: 'email',
        status: 'unmatched',
      },
    ]);

    const result = await service.listReferralClaims(
      { status: 'pending' },
      HQ_ACCESS,
    );

    const waiting = { status: { $in: ['pending', 'unmatched'] } };
    expect(find).toHaveBeenCalledWith(waiting);
    expect(countDocuments).toHaveBeenCalledWith(waiting);
    expect(result.items[0]).toMatchObject({
      claimant_id: '',
      evidence: 'route',
      inviter_name: 'inviter',
      masked: 'friend•••',
      status: 'unmatched',
    });
  });

  it('given a settled tab > then it lists only that status', async () => {
    const { find, service } = listService([]);

    await service.listReferralClaims({ status: 'rejected' }, HQ_ACCESS);

    expect(find).toHaveBeenCalledWith({ status: 'rejected' });
  });

  it('given an unmatched report and the account found by hand > then the approval credits that account', async () => {
    const userModel = {
      findById: jest.fn(() => chain({ referred_by: '' })),
      updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
    };
    const claimModel = {
      findOne: jest.fn(() =>
        chain({
          _id: new Types.ObjectId(CLAIM_ID),
          inviter_id: new Types.ObjectId(INVITER),
          status: 'unmatched',
        }),
      ),
      updateOne: jest
        .fn()
        .mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
    };
    const service = new ReferralsService(
      userModel as never,
      {} as never,
      {} as never,
      undefined,
      undefined,
      undefined,
      claimModel as never,
    );

    await expect(
      service.decideReferralClaim(
        CLAIM_ID,
        {
          adminId: 'ops@gogocash.co',
          approve: true,
          friendId: FRIEND,
        },
        HQ_ACCESS,
      ),
    ).resolves.toEqual({ settled: true, status: 'approved' });

    expect(userModel.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ _id: new Types.ObjectId(FRIEND) }),
      { $set: { referred_by: INVITER } },
    );
  });
});
