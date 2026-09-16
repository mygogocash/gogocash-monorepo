import { Types } from 'mongoose';
import { settleReferralClaim } from './referral-claim-settle';

const CLAIM_ID = '507f1f77bcf86cd799439044';
const CLAIMANT = '507f1f77bcf86cd799439022';
const INVITER = '507f1f77bcf86cd799439011';
const NOW = new Date('2026-09-16T00:00:00.000Z');

function deps(
  claim: Record<string, unknown> | null = {
    _id: new Types.ObjectId(CLAIM_ID),
    claimant_id: new Types.ObjectId(CLAIMANT),
    inviter_id: new Types.ObjectId(INVITER),
    status: 'pending',
  },
  claimant: Record<string, unknown> | null = { referred_by: '' },
) {
  return {
    claimModel: {
      findOne: jest.fn().mockReturnValue({
        lean: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue(claim),
        }),
      }),
      updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
    },
    userModel: {
      findById: jest.fn().mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockReturnValue({
            exec: jest.fn().mockResolvedValue(claimant),
          }),
        }),
      }),
      updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
    },
  };
}

describe('settleReferralClaim', () => {
  it('given an approval > then the friend gains the inviter the claim named', async () => {
    const d = deps();

    await expect(
      settleReferralClaim(d, {
        adminId: 'ops@gogocash.co',
        approve: true,
        claimId: CLAIM_ID,
        now: NOW,
      }),
    ).resolves.toEqual({ settled: true, status: 'approved' });

    const [filter, update] = d.userModel.updateOne.mock.calls[0];
    expect(filter._id).toEqual(new Types.ObjectId(CLAIMANT));
    expect(update.$set.referred_by).toBe(INVITER);
  });

  /*
   * The check that cannot be skipped. Between filing and approval the friend
   * may have gained an inviter by the ordinary route, and an approval that
   * overwrote it would silently move a bonus from one member to another. The
   * filter carries the condition too, so a race cannot slip between the read
   * and the write.
   */
  it('given the friend gained an inviter while waiting > then nothing is overwritten', async () => {
    const d = deps(undefined, { referred_by: '507f1f77bcf86cd799439099' });

    await expect(
      settleReferralClaim(d, {
        adminId: 'ops@gogocash.co',
        approve: true,
        claimId: CLAIM_ID,
        now: NOW,
      }),
    ).resolves.toEqual({ settled: false, status: 'already_referred' });

    expect(d.userModel.updateOne).not.toHaveBeenCalled();
  });

  it('given an approval > then the write only lands on a friend still without an inviter', async () => {
    const d = deps();
    await settleReferralClaim(d, {
      adminId: 'ops@gogocash.co',
      approve: true,
      claimId: CLAIM_ID,
      now: NOW,
    });

    const [filter] = d.userModel.updateOne.mock.calls[0];
    expect(filter.$or).toEqual([
      { referred_by: { $exists: false } },
      { referred_by: '' },
      { referred_by: null },
    ]);
  });

  it('given a rejection > then no member record is touched at all', async () => {
    const d = deps();

    await expect(
      settleReferralClaim(d, {
        adminId: 'ops@gogocash.co',
        approve: false,
        claimId: CLAIM_ID,
        now: NOW,
        reason: 'No evidence of an invitation.',
      }),
    ).resolves.toEqual({ settled: true, status: 'rejected' });

    expect(d.userModel.updateOne).not.toHaveBeenCalled();
    const [, update] = d.claimModel.updateOne.mock.calls[0];
    expect(update.$set.decided_reason).toBe('No evidence of an invitation.');
  });

  it('given a claim somebody already settled > then it is not settled twice', async () => {
    const d = deps({
      _id: new Types.ObjectId(CLAIM_ID),
      claimant_id: new Types.ObjectId(CLAIMANT),
      inviter_id: new Types.ObjectId(INVITER),
      status: 'approved',
    });

    await expect(
      settleReferralClaim(d, {
        adminId: 'ops@gogocash.co',
        approve: true,
        claimId: CLAIM_ID,
        now: NOW,
      }),
    ).resolves.toEqual({ settled: false, status: 'not_pending' });

    expect(d.userModel.updateOne).not.toHaveBeenCalled();
  });

  it('given a claim that does not exist > then nothing happens', async () => {
    const d = deps(null);

    await expect(
      settleReferralClaim(d, {
        adminId: 'ops@gogocash.co',
        approve: true,
        claimId: CLAIM_ID,
        now: NOW,
      }),
    ).resolves.toEqual({ settled: false, status: 'not_found' });
  });

  /*
   * The member write is the one that moves future money, so it goes FIRST. If
   * stamping the claim then fails, an operator sees a claim still waiting and
   * tries again — and the second attempt finds the friend already referred and
   * refuses. The opposite order would mark a claim approved with no inviter
   * written, and nothing would ever notice.
   */
  it('given the member write fails > then the claim stays waiting', async () => {
    const d = deps();
    d.userModel.updateOne.mockResolvedValue({ modifiedCount: 0 });

    await expect(
      settleReferralClaim(d, {
        adminId: 'ops@gogocash.co',
        approve: true,
        claimId: CLAIM_ID,
        now: NOW,
      }),
    ).resolves.toEqual({ settled: false, status: 'already_referred' });

    expect(d.claimModel.updateOne).not.toHaveBeenCalled();
  });
});
