import { Types } from 'mongoose';
import {
  creditReferralClaimNow,
  NO_INVITER_YET,
  settleReferralClaim,
} from './referral-claim-settle';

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

describe('creditReferralClaimNow', () => {
  const FRIEND = new Types.ObjectId();
  const INVITER = '6a78a0fa0b79a708a0801115';
  const NOW = new Date('2026-09-17T03:00:00.000Z');

  function deps(modifiedCount: number) {
    const create = jest.fn().mockResolvedValue({});
    const updateOne = jest.fn().mockResolvedValue({ modifiedCount });
    return {
      create,
      updateOne,
      deps: { claimModel: { create }, userModel: { updateOne } },
    };
  }

  const input = {
    friendId: FRIEND,
    inviterId: INVITER,
    masked: 'friend•••',
    namedBy: 'email',
    now: NOW,
  };

  /*
   * The owner chose to credit a report AND to record which ones were proven,
   * so abuse of the trusted kind would be visible instead of invisible. The
   * label is only establishable at the moment of crediting — afterwards the
   * row looks identical either way.
   */
  it('given the funnel confirmed the invite > then the credit records it as proven', async () => {
    const { deps: d, create } = deps(1);

    await creditReferralClaimNow(d, { ...input, evidence: 'route' });

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ evidence: 'route' }),
    );
  });

  it('given only the inviter word > then the credit records that instead', async () => {
    const { deps: d, create } = deps(1);

    await creditReferralClaimNow(d, {
      ...input,
      evidence: 'inviter_reported',
    });

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ evidence: 'inviter_reported' }),
    );
  });

  /*
   * Rows written before the label existed must stay readable, so an absent
   * evidence is absent rather than an empty string the enum would refuse.
   */
  it('given no evidence given > then the field is left off entirely', async () => {
    const { deps: d, create } = deps(1);

    await creditReferralClaimNow(d, input);

    expect(create).toHaveBeenCalledWith(
      expect.not.objectContaining({ evidence: expect.anything() }),
    );
  });

  it('given a friend with no inviter > then they are credited and it is recorded', async () => {
    const { deps: d, create } = deps(1);

    await expect(creditReferralClaimNow(d, input)).resolves.toEqual({
      credited: true,
    });
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        claimant_id: FRIEND,
        decided_by: 'auto',
        inviter_id: INVITER,
        masked: 'friend•••',
        status: 'approved',
      }),
    );
  });

  /*
   * The money rule, and the reason it is a FILTER rather than a read before the
   * write: between any read and any write another request can arrive. A test
   * that only checked a prior read would pass on code that could double-credit.
   */
  it('given the write > then the no-inviter condition travels in the filter itself', async () => {
    const { deps: d, updateOne } = deps(1);

    await creditReferralClaimNow(d, input);

    const [filter, update] = updateOne.mock.calls[0];
    expect(filter).toEqual({ $or: NO_INVITER_YET, _id: FRIEND });
    expect(update).toEqual({ $set: { referred_by: INVITER } });
  });

  it('given somebody won the race > then nobody is credited and nothing is recorded', async () => {
    const { deps: d, create } = deps(0);

    await expect(creditReferralClaimNow(d, input)).resolves.toEqual({
      credited: false,
    });
    expect(create).not.toHaveBeenCalled();
  });

  /*
   * Order matters more than either write. Recording first and crediting second
   * would leave an approval that moved nothing, and nothing would notice.
   */
  it('given both writes > then the member is credited before the record is made', async () => {
    const order: string[] = [];
    const updateOne = jest.fn().mockImplementation(() => {
      order.push('credit');
      return Promise.resolve({ modifiedCount: 1 });
    });
    const create = jest.fn().mockImplementation(() => {
      order.push('record');
      return Promise.resolve({});
    });

    await creditReferralClaimNow(
      { claimModel: { create }, userModel: { updateOne } },
      input,
    );

    expect(order).toEqual(['credit', 'record']);
  });

  /* The credit is the thing that matters; a failed record must not undo it. */
  it('given the record fails > then the credit still stands', async () => {
    const updateOne = jest.fn().mockResolvedValue({ modifiedCount: 1 });
    const create = jest.fn().mockRejectedValue(new Error('mongo down'));

    await expect(
      creditReferralClaimNow(
        { claimModel: { create }, userModel: { updateOne } },
        input,
      ),
    ).resolves.toEqual({ credited: true });
  });

  /* Never the typed address — the mask is the only form that is stored. */
  it('given the record > then it holds the mask, never a contact detail', async () => {
    const { deps: d, create } = deps(1);

    await creditReferralClaimNow(d, {
      ...input,
      masked: 'friend•••',
    });

    const [doc] = create.mock.calls[0];
    expect(JSON.stringify(doc)).not.toContain('@');
  });
});
