import mongoose, { Types } from 'mongoose';
import { buildReferralAttributionRepairedOutboxDoc } from '../quest-task-engine/referral-phone-verified-recovery';
import { ReferralClaimSchema } from './schemas/referral-claim.schema';
import {
  attributionRestsOnInviterWord,
  creditReferralClaimNow,
  NO_INVITER_YET,
  queueReferralJoinPoints,
  recordInviterIfUnset,
  settleReferralClaim,
} from './referral-claim-settle';
import { REFERRAL_CHAIN_WALK_LIMIT } from './referral-chain';

const CLAIM_ID = '507f1f77bcf86cd799439044';
const CLAIMANT = '507f1f77bcf86cd799439022';
const INVITER = '507f1f77bcf86cd799439011';
const NOW = new Date('2026-09-16T00:00:00.000Z');

/**
 * A member collection where nobody has an inviter: every chain walk tops out
 * on its first read. For the tests below that are about something else.
 */
function nobodyAbove() {
  return jest.fn(() => ({
    select: () => ({ lean: () => ({ exec: () => Promise.resolve(null) }) }),
  }));
}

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
      // What Mongoose answers a stamp that matched the claim (#5225).
      updateOne: jest
        .fn()
        .mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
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
   * The stamp goes first now (#5225), so an approval the member write refuses
   * has already stamped the claim. It puts the claim back as it found it, so
   * an operator still sees a claim waiting. The put-back matches only the
   * stamp this call made; the race spec runs the whole sequence.
   */
  it('given the member write is refused > then the claim is put back to waiting', async () => {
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

    expect(d.claimModel.updateOne).toHaveBeenCalledTimes(2);
    const [stampFilter, stampUpdate] = d.claimModel.updateOne.mock.calls[0];
    expect(stampFilter).toEqual({
      _id: new Types.ObjectId(CLAIM_ID),
      status: 'pending',
    });
    expect(stampUpdate.$set.status).toBe('approved');
    const [putBackFilter, putBackUpdate] = d.claimModel.updateOne.mock.calls[1];
    expect(putBackFilter).toEqual({
      _id: new Types.ObjectId(CLAIM_ID),
      decided_at: NOW,
      decided_by: 'ops@gogocash.co',
      status: 'approved',
    });
    expect(putBackUpdate.$set).toEqual({ status: 'pending' });
    expect(putBackUpdate.$unset).toEqual({
      decided_at: '',
      decided_by: '',
      decided_reason: '',
    });
  });

  /*
   * The stamp is the arbiter (#5225). A claim that two decisions both read
   * waiting is matched by only one of their stamps, and the other writes
   * nothing: the read said pending, the stamp says it was not.
   */
  describe('a stamp that matched nothing', () => {
    it.each([
      ['an approval', true],
      ['a rejection', false],
    ])(
      'given %s that lost the claim > then not_pending, and no member or queue is touched',
      async (_label, approve) => {
        const d = deps();
        d.claimModel.updateOne.mockResolvedValue({
          matchedCount: 0,
          modifiedCount: 0,
        });
        const questOutboxModel = { updateOne: jest.fn() };

        await expect(
          settleReferralClaim(
            { ...d, questOutboxModel },
            {
              adminId: 'ops@gogocash.co',
              approve,
              claimId: CLAIM_ID,
              now: NOW,
            },
          ),
        ).resolves.toEqual({ settled: false, status: 'not_pending' });

        expect(d.userModel.updateOne).not.toHaveBeenCalled();
        expect(questOutboxModel.updateOne).not.toHaveBeenCalled();
        // Only the stamp itself: nothing to put back, it never held the claim.
        expect(d.claimModel.updateOne).toHaveBeenCalledTimes(1);
      },
    );

    it('given a stamp whose answer says nothing > then it counts as lost', async () => {
      const d = deps();
      d.claimModel.updateOne.mockResolvedValue(undefined);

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
  });

  /*
   * #3672 — a report that matched no account waits as `unmatched`, with no
   * friend on it. Only an operator who names the account they found by hand
   * can approve it, and the account is stamped on the claim with the decision.
   */
  describe('a report no account matched', () => {
    const OTHER = '507f1f77bcf86cd799439033';
    const unmatched = () => ({
      _id: new Types.ObjectId(CLAIM_ID),
      inviter_id: new Types.ObjectId(INVITER),
      masked: 'friend•••',
      status: 'unmatched',
    });

    it('given an approval naming the account found by hand > then that account gains the inviter and is stamped on the claim', async () => {
      const d = deps(unmatched());

      await expect(
        settleReferralClaim(d, {
          adminId: 'ops@gogocash.co',
          approve: true,
          claimId: CLAIM_ID,
          friendId: CLAIMANT,
          now: NOW,
        }),
      ).resolves.toEqual({ settled: true, status: 'approved' });

      const [memberFilter, memberUpdate] = d.userModel.updateOne.mock.calls[0];
      expect(memberFilter._id).toEqual(new Types.ObjectId(CLAIMANT));
      expect(memberFilter.$or).toEqual(NO_INVITER_YET);
      expect(memberUpdate.$set.referred_by).toBe(INVITER);

      const [claimFilter, claimUpdate] = d.claimModel.updateOne.mock.calls[0];
      expect(claimFilter).toEqual({
        _id: new Types.ObjectId(CLAIM_ID),
        status: 'unmatched',
      });
      expect(claimUpdate.$set).toMatchObject({
        claimant_id: new Types.ObjectId(CLAIMANT),
        decided_by: 'ops@gogocash.co',
        status: 'approved',
      });
    });

    it.each([
      ['no account at all', undefined],
      ['something that is not a User ID', 'friend@example.com'],
      ['a twelve-character string', 'aaaaaaaaaaaa'],
    ])(
      'given an approval naming %s > then no_account, and nothing is written',
      async (_label, friendId) => {
        const d = deps(unmatched());

        await expect(
          settleReferralClaim(d, {
            adminId: 'ops@gogocash.co',
            approve: true,
            claimId: CLAIM_ID,
            friendId,
            now: NOW,
          }),
        ).resolves.toEqual({ settled: false, status: 'no_account' });
        expect(d.userModel.updateOne).not.toHaveBeenCalled();
        expect(d.claimModel.updateOne).not.toHaveBeenCalled();
      },
    );

    it('given a User ID that names nobody > then no_account', async () => {
      const d = deps(unmatched(), null);

      await expect(
        settleReferralClaim(d, {
          adminId: 'ops@gogocash.co',
          approve: true,
          claimId: CLAIM_ID,
          friendId: OTHER,
          now: NOW,
        }),
      ).resolves.toEqual({ settled: false, status: 'no_account' });
      expect(d.userModel.updateOne).not.toHaveBeenCalled();
    });

    /*
     * #9000 (CodeRabbit on #9003, round 3): an account found by hand that was
     * merged into another one is refused like any write to a closed account.
     * The claim keeps waiting, with no friend stamped on it.
     */
    it('given a User ID for an account merged into another one > then 409 merged, and nothing is stamped or written', async () => {
      const d = deps(unmatched(), {
        referred_by: '',
        merged_into_user_id: new Types.ObjectId(OTHER),
      });

      await expect(
        settleReferralClaim(d, {
          adminId: 'ops@example.com',
          approve: true,
          claimId: CLAIM_ID,
          friendId: CLAIMANT,
          now: NOW,
        }),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'MEMBER_ACCOUNT_MERGED' },
      });
      expect(d.userModel.updateOne).not.toHaveBeenCalled();
      expect(d.claimModel.updateOne).not.toHaveBeenCalled();
    });

    it('given the inviter own User ID > then self_referral, and nothing is read or written', async () => {
      const d = deps(unmatched());

      await expect(
        settleReferralClaim(d, {
          adminId: 'ops@gogocash.co',
          approve: true,
          claimId: CLAIM_ID,
          friendId: INVITER.toUpperCase(),
          now: NOW,
        }),
      ).resolves.toEqual({ settled: false, status: 'self_referral' });
      expect(d.userModel.findById).not.toHaveBeenCalled();
      expect(d.userModel.updateOne).not.toHaveBeenCalled();
    });

    it('given a rejection > then it is settled as rejected with no account needed', async () => {
      const d = deps(unmatched());

      await expect(
        settleReferralClaim(d, {
          adminId: 'ops@gogocash.co',
          approve: false,
          claimId: CLAIM_ID,
          now: NOW,
        }),
      ).resolves.toEqual({ settled: true, status: 'rejected' });
      expect(d.userModel.updateOne).not.toHaveBeenCalled();
      const [, claimUpdate] = d.claimModel.updateOne.mock.calls[0];
      expect(claimUpdate.$set.claimant_id).toBeUndefined();
    });

    /*
     * A pending claim names the friend the inviter meant, found when it was
     * sent. An id in the body must not move the approval to somebody else.
     */
    it('given a pending claim and a typed User ID > then the claim own friend is credited, not the typed one', async () => {
      const d = deps();

      await expect(
        settleReferralClaim(d, {
          adminId: 'ops@gogocash.co',
          approve: true,
          claimId: CLAIM_ID,
          friendId: OTHER,
          now: NOW,
        }),
      ).resolves.toEqual({ settled: true, status: 'approved' });
      const [memberFilter] = d.userModel.updateOne.mock.calls[0];
      expect(memberFilter._id).toEqual(new Types.ObjectId(CLAIMANT));
      const [, claimUpdate] = d.claimModel.updateOne.mock.calls[0];
      expect(claimUpdate.$set.claimant_id).toBeUndefined();
    });
  });

  /*
   * #2819 — an operator approval is evidence (owner decision D1): a person
   * looked at the claim and agreed. It is also a third writer of
   * `referred_by`, and before this it paid the inviter cash and silently
   * scored them nothing, the same gap the reconciler closed for its own
   * repairs.
   */
  describe('join points', () => {
    function withOutbox(
      claim?: Record<string, unknown> | null,
      claimant?: Record<string, unknown> | null,
    ) {
      const d = deps(claim, claimant);
      const questOutboxModel = {
        updateOne: jest.fn().mockResolvedValue({ upsertedCount: 1 }),
      };
      const warn = jest.fn();
      return { d: { ...d, questOutboxModel, warn }, questOutboxModel, warn };
    }

    it('given an approval > then the inviter join points are queued for that friend', async () => {
      const { d, questOutboxModel } = withOutbox();

      await expect(
        settleReferralClaim(d, {
          adminId: 'ops@gogocash.co',
          approve: true,
          claimId: CLAIM_ID,
          now: NOW,
        }),
      ).resolves.toEqual({ settled: true, status: 'approved' });

      expect(questOutboxModel.updateOne).toHaveBeenCalledTimes(1);
      expect(questOutboxModel.updateOne).toHaveBeenCalledWith(
        {
          source_type: 'account_registration',
          source_event_id: `account:${CLAIMANT}:attribution_repaired:v1`,
        },
        {
          $setOnInsert: {
            source_type: 'account_registration',
            source_event_id: `account:${CLAIMANT}:attribution_repaired:v1`,
            aggregate_id: CLAIMANT,
            event_type: 'attribution_repaired',
            transition_version: 1,
            occurred_at: NOW,
            payload: {
              user_id: CLAIMANT,
              referrer_id: INVITER,
              base_referral_reconciliation_required: true,
            },
            status: 'pending',
            attempts: 0,
            available_at: NOW,
          },
        },
        { upsert: true },
      );
    });

    /*
     * The consumer trusts the row's inviter and never re-reads the member, so
     * a row queued before the write landed would pay whoever lost the race, and
     * a row queued by a decision that lost the claim would pay an inviter whose
     * claim reads Rejected (#5225). So the stamp comes first, the credit
     * second and the queue last: each step is only reached by the call that
     * won the one before it.
     */
    it('given an approval > then the order is stamp, then credit, then queue', async () => {
      const { d, questOutboxModel } = withOutbox();
      const order: string[] = [];
      d.claimModel.updateOne.mockImplementation(() => {
        order.push('stamp');
        return Promise.resolve({ matchedCount: 1, modifiedCount: 1 });
      });
      d.userModel.updateOne.mockImplementation(() => {
        order.push('credit');
        return Promise.resolve({ modifiedCount: 1 });
      });
      questOutboxModel.updateOne.mockImplementation(() => {
        order.push('queue');
        return Promise.resolve({});
      });

      await settleReferralClaim(d, {
        adminId: 'ops@gogocash.co',
        approve: true,
        claimId: CLAIM_ID,
        now: NOW,
      });

      expect(order).toEqual(['stamp', 'credit', 'queue']);
    });

    it('given a rejection > then nothing is queued', async () => {
      const { d, questOutboxModel } = withOutbox();

      await settleReferralClaim(d, {
        adminId: 'ops@gogocash.co',
        approve: false,
        claimId: CLAIM_ID,
        now: NOW,
      });

      expect(questOutboxModel.updateOne).not.toHaveBeenCalled();
    });

    it('given the friend already has an inviter > then nothing is queued', async () => {
      const { d, questOutboxModel } = withOutbox(undefined, {
        referred_by: '507f1f77bcf86cd799439099',
      });

      await expect(
        settleReferralClaim(d, {
          adminId: 'ops@gogocash.co',
          approve: true,
          claimId: CLAIM_ID,
          now: NOW,
        }),
      ).resolves.toEqual({ settled: false, status: 'already_referred' });

      expect(questOutboxModel.updateOne).not.toHaveBeenCalled();
    });

    it('given somebody won the race to the member write > then nothing is queued', async () => {
      const { d, questOutboxModel } = withOutbox();
      d.userModel.updateOne.mockResolvedValue({ modifiedCount: 0 });

      await settleReferralClaim(d, {
        adminId: 'ops@gogocash.co',
        approve: true,
        claimId: CLAIM_ID,
        now: NOW,
      });

      expect(questOutboxModel.updateOne).not.toHaveBeenCalled();
    });

    /* The approval stands; a queue that would not take the row is a warning. */
    it('given the queue fails > then the approval still stands and is stamped', async () => {
      const { d, questOutboxModel, warn } = withOutbox();
      questOutboxModel.updateOne.mockRejectedValue(new Error('mongo down'));

      await expect(
        settleReferralClaim(d, {
          adminId: 'ops@gogocash.co',
          approve: true,
          claimId: CLAIM_ID,
          now: NOW,
        }),
      ).resolves.toEqual({ settled: true, status: 'approved' });

      expect(d.claimModel.updateOne).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(CLAIMANT));
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(INVITER));
    });

    it('given no queue wired > then an approval behaves exactly as before', async () => {
      const d = deps();

      await expect(
        settleReferralClaim(d, {
          adminId: 'ops@gogocash.co',
          approve: true,
          claimId: CLAIM_ID,
          now: NOW,
        }),
      ).resolves.toEqual({ settled: true, status: 'approved' });

      expect(d.claimModel.updateOne).toHaveBeenCalledTimes(1);
    });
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
      deps: {
        claimModel: { create },
        userModel: { findById: nobodyAbove(), updateOne },
      },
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
      reason: 'already_referred',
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
      {
        claimModel: { create },
        userModel: { findById: nobodyAbove(), updateOne },
      },
      input,
    );

    expect(order).toEqual(['credit', 'record']);
  });

  /* The credit is the thing that matters; a failed record must not undo it. */
  it('given the record fails > then the credit still stands and logs via deps.warn', async () => {
    const updateOne = jest.fn().mockResolvedValue({ modifiedCount: 1 });
    const create = jest.fn().mockRejectedValue(new Error('mongo down'));
    const warn = jest.fn();

    await expect(
      creditReferralClaimNow(
        {
          claimModel: { create },
          userModel: { findById: nobodyAbove(), updateOne },
          warn,
        },
        input,
      ),
    ).resolves.toEqual({ credited: true });

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain(
      'referral_claim_audit_write_failed',
    );
    expect(warn.mock.calls[0][0]).toContain(FRIEND.toHexString());
    expect(warn.mock.calls[0][0]).toContain(INVITER);
  });

  it('given empty namedBy on friend_named credit > then named_by is omitted so ReferralClaimSchema accepts it (#8086)', async () => {
    const { deps: d, create } = deps(1);
    const ClaimDoc =
      mongoose.models.ReferralClaimSpecProbe ??
      mongoose.model('ReferralClaimSpecProbe', ReferralClaimSchema);

    await expect(
      creditReferralClaimNow(d, {
        evidence: 'friend_named',
        friendId: FRIEND,
        inviterId: INVITER,
        masked: '',
        namedBy: '',
        now: NOW,
      }),
    ).resolves.toEqual({ credited: true });

    const [createdDoc] = create.mock.calls[0];
    expect(createdDoc).toEqual(
      expect.not.objectContaining({ named_by: expect.anything() }),
    );
    expect(createdDoc).toEqual(
      expect.objectContaining({
        evidence: 'friend_named',
        masked: '',
        status: 'approved',
      }),
    );

    // Real Mongoose schema rejects named_by: '' and accepts omitted named_by.
    expect(
      new ClaimDoc({ ...createdDoc, named_by: '' }).validateSync(),
    ).toBeDefined();
    expect(new ClaimDoc(createdDoc).validateSync()).toBeUndefined();
  });

  it('given non-empty namedBy > then named_by is preserved on the audit row', async () => {
    const { deps: d, create } = deps(1);

    await creditReferralClaimNow(d, {
      ...input,
      evidence: 'route',
      namedBy: 'email',
    });

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ named_by: 'email' }),
    );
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

  /*
   * #2819 — the inviter's JOIN POINTS. `referred_by` alone is enough for the
   * cash, which the bonus engine reads at the friend's next purchase, but the
   * points settle from a quest outbox row, and the row written at sign-up
   * named nobody. Owner decision D1 decides which credits earn them: evidence
   * we or the friend can vouch for does, the inviter's word alone does not.
   */
  describe('join points', () => {
    const FRIEND_HEX = FRIEND.toHexString();
    const EXPECTED_EVENT_ID = `account:${FRIEND_HEX}:attribution_repaired:v1`;

    function wired(modifiedCount = 1) {
      const order: string[] = [];
      const updateOne = jest.fn().mockImplementation(() => {
        order.push('credit');
        return Promise.resolve({ modifiedCount });
      });
      const create = jest.fn().mockImplementation(() => {
        order.push('record');
        return Promise.resolve({});
      });
      const outboxUpdateOne = jest.fn().mockImplementation(() => {
        order.push('queue');
        return Promise.resolve({ upsertedCount: 1 });
      });
      const warn = jest.fn();
      return {
        create,
        order,
        outboxUpdateOne,
        warn,
        deps: {
          claimModel: { create },
          questOutboxModel: { updateOne: outboxUpdateOne },
          userModel: { findById: nobodyAbove(), updateOne },
          warn,
        },
      };
    }

    it('given route evidence > then the exact row is queued with an insert-only upsert', async () => {
      const { deps: d, outboxUpdateOne } = wired();

      await creditReferralClaimNow(d, { ...input, evidence: 'route' });

      expect(outboxUpdateOne).toHaveBeenCalledTimes(1);
      expect(outboxUpdateOne).toHaveBeenCalledWith(
        {
          source_type: 'account_registration',
          source_event_id: EXPECTED_EVENT_ID,
        },
        {
          $setOnInsert: {
            source_type: 'account_registration',
            source_event_id: EXPECTED_EVENT_ID,
            aggregate_id: FRIEND_HEX,
            event_type: 'attribution_repaired',
            transition_version: 1,
            occurred_at: NOW,
            payload: {
              user_id: FRIEND_HEX,
              referrer_id: INVITER,
              base_referral_reconciliation_required: true,
            },
            status: 'pending',
            attempts: 0,
            available_at: NOW,
          },
        },
        { upsert: true },
      );
    });

    /*
     * One event id for a repaired attribution whichever path repaired it. A
     * second id at the same transition version would collide in the
     * contribution index and retry forever; the same id collapses to one row.
     */
    it('given a queued row > then its event id is the one the nightly reconciler uses', async () => {
      const { deps: d, outboxUpdateOne } = wired();

      await creditReferralClaimNow(d, { ...input, evidence: 'route' });

      const reconcilers = buildReferralAttributionRepairedOutboxDoc({
        userId: FRIEND,
        referrerId: new Types.ObjectId(INVITER),
        occurredAt: NOW,
      });
      const [filter, update] = outboxUpdateOne.mock.calls[0];
      expect(filter.source_event_id).toBe(reconcilers.source_event_id);
      expect(update.$setOnInsert).toEqual(reconcilers);
    });

    it('given the friend named their inviter > then the join points are queued', async () => {
      const { deps: d, outboxUpdateOne } = wired();

      await creditReferralClaimNow(d, { ...input, evidence: 'friend_named' });

      expect(outboxUpdateOne).toHaveBeenCalledTimes(1);
    });

    /*
     * D1. The inviter can name any member who has no inviter yet, and the
     * friend is never asked. Crediting that for cash was the owner's call;
     * turning it into leaderboard points would let an inviter farm rank.
     */
    it('given only the inviter word > then the friend is credited and recorded but nothing is queued', async () => {
      const { deps: d, create, outboxUpdateOne } = wired();

      await expect(
        creditReferralClaimNow(d, { ...input, evidence: 'inviter_reported' }),
      ).resolves.toEqual({ credited: true });

      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({ evidence: 'inviter_reported' }),
      );
      expect(outboxUpdateOne).not.toHaveBeenCalled();
    });

    /* Points come only from evidence somebody can vouch for, never from none. */
    it('given no evidence at all > then nothing is queued', async () => {
      const { deps: d, outboxUpdateOne } = wired();

      await creditReferralClaimNow(d, input);

      expect(outboxUpdateOne).not.toHaveBeenCalled();
    });

    it('given somebody won the race > then nothing is queued', async () => {
      const { deps: d, outboxUpdateOne } = wired(0);

      await expect(
        creditReferralClaimNow(d, { ...input, evidence: 'route' }),
      ).resolves.toEqual({ credited: false, reason: 'already_referred' });

      expect(outboxUpdateOne).not.toHaveBeenCalled();
    });

    it('given a credit > then the order is credit, then queue, then record', async () => {
      const { deps: d, order } = wired();

      await creditReferralClaimNow(d, { ...input, evidence: 'route' });

      expect(order).toEqual(['credit', 'queue', 'record']);
    });

    it('given the queue fails > then the credit stands, the record is written and the ids are logged', async () => {
      const { deps: d, create, outboxUpdateOne, warn } = wired();
      outboxUpdateOne.mockRejectedValue(new Error('mongo down'));

      await expect(
        creditReferralClaimNow(d, { ...input, evidence: 'route' }),
      ).resolves.toEqual({ credited: true });

      expect(create).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(FRIEND_HEX));
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(INVITER));
    });

    it('given no queue wired > then the credit behaves exactly as before', async () => {
      const { deps: d, create } = deps(1);

      await expect(
        creditReferralClaimNow(d, { ...input, evidence: 'route' }),
      ).resolves.toEqual({ credited: true });

      expect(create).toHaveBeenCalledTimes(1);
    });
  });
});

describe('queueReferralJoinPoints', () => {
  const FRIEND = new Types.ObjectId('6a78a0fa0b79a708a0801222');
  const INVITER = '6a78a0fa0b79a708a0801115';
  const NOW = new Date('2026-09-26T03:00:00.000Z');

  it('given a readable pair > then it upserts once and reports the row queued', async () => {
    const updateOne = jest.fn().mockResolvedValue({ upsertedCount: 0 });

    await expect(
      queueReferralJoinPoints(
        { updateOne },
        { friendId: FRIEND, inviterId: INVITER, now: NOW },
      ),
    ).resolves.toBe(true);

    const [filter, update, options] = updateOne.mock.calls[0];
    expect(filter).toEqual({
      source_type: 'account_registration',
      source_event_id: `account:${FRIEND.toHexString()}:attribution_repaired:v1`,
    });
    expect(Object.keys(update)).toEqual(['$setOnInsert']);
    expect(options).toEqual({ upsert: true });
  });

  it('given an inviter id that is not an account id > then nothing is queued', async () => {
    const updateOne = jest.fn();
    const warn = jest.fn();

    await expect(
      queueReferralJoinPoints(
        { updateOne },
        { friendId: FRIEND, inviterId: 'not-an-id', now: NOW },
        warn,
      ),
    ).resolves.toBe(false);

    expect(updateOne).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(FRIEND.toHexString()),
    );
  });

  it('given the friend as their own inviter > then nothing is queued', async () => {
    const updateOne = jest.fn();

    await expect(
      queueReferralJoinPoints(
        { updateOne },
        { friendId: FRIEND, inviterId: FRIEND.toHexString(), now: NOW },
      ),
    ).resolves.toBe(false);

    expect(updateOne).not.toHaveBeenCalled();
  });

  it('given the queue throws > then it answers false instead of throwing', async () => {
    const updateOne = jest.fn().mockRejectedValue(new Error('E11000 dup'));

    await expect(
      queueReferralJoinPoints(
        { updateOne },
        { friendId: FRIEND, inviterId: INVITER, now: NOW },
      ),
    ).resolves.toBe(false);
  });
});

/*
 * #2819, D1 — the phone rescue must not turn an inviter's unvouched word into
 * points. The one place that says how a stored inviter was established is the
 * auto-approved claim row the credit left behind.
 */
describe('attributionRestsOnInviterWord', () => {
  const INVITER = '6a78a0fa0b79a708a0801115';
  const OTHER = '6a78a0fa0b79a708a0801116';

  function row(fields: Record<string, unknown>) {
    return {
      decided_by: 'auto',
      inviter_id: new Types.ObjectId(INVITER),
      status: 'approved',
      ...fields,
    };
  }

  it('given only an automatic inviter-reported credit > then it rests on their word', () => {
    expect(
      attributionRestsOnInviterWord(
        [row({ evidence: 'inviter_reported' })],
        INVITER,
      ),
    ).toBe(true);
  });

  /*
   * Rows from the hours between the automatic credit shipping and the label
   * shipping carry no evidence at all. Every other automatic writer always
   * labels its rows, so an unlabelled one is an inviter's report.
   */
  it('given an automatic credit with no label > then it rests on their word', () => {
    expect(attributionRestsOnInviterWord([row({})], INVITER)).toBe(true);
  });

  // #4336 slice B2 review M2: a kept account and the accounts merged into it
  // are one inviter; the claim may name any of them.
  it('given a list of merged accounts > a claim naming any one of them counts', () => {
    const claims = [row({ evidence: 'inviter_reported' })];
    expect(attributionRestsOnInviterWord(claims, [OTHER, INVITER])).toBe(true);
    expect(attributionRestsOnInviterWord(claims, [OTHER])).toBe(false);
    expect(
      attributionRestsOnInviterWord(
        [...claims, row({ inviter_id: OTHER, decided_by: 'admin-1' })],
        [OTHER, INVITER],
      ),
    ).toBe(false);
  });

  it('given no claim rows at all > then it does not (a link sign-up)', () => {
    expect(attributionRestsOnInviterWord([], INVITER)).toBe(false);
  });

  it.each(['route', 'typed_code', 'friend_named'])(
    'given an automatic credit with %s evidence > then it does not',
    (evidence) => {
      expect(attributionRestsOnInviterWord([row({ evidence })], INVITER)).toBe(
        false,
      );
    },
  );

  it('given an operator approved it > then it does not, whatever the label', () => {
    expect(
      attributionRestsOnInviterWord(
        [row({ decided_by: 'ops@gogocash.co', evidence: 'inviter_reported' })],
        INVITER,
      ),
    ).toBe(false);
  });

  it('given the inviter-reported row names somebody else > then it says nothing about this inviter', () => {
    expect(
      attributionRestsOnInviterWord(
        [row({ evidence: 'inviter_reported', inviter_id: OTHER })],
        INVITER,
      ),
    ).toBe(false);
  });

  it('given a row that was not approved > then it is ignored', () => {
    expect(
      attributionRestsOnInviterWord(
        [row({ evidence: 'inviter_reported', status: 'rejected' })],
        INVITER,
      ),
    ).toBe(false);
  });

  it('given a vouched row beside the inviter-reported one > then it does not', () => {
    expect(
      attributionRestsOnInviterWord(
        [
          row({ evidence: 'inviter_reported' }),
          row({ evidence: 'friend_named' }),
        ],
        INVITER,
      ),
    ).toBe(false);
  });
});

/**
 * #2608 — no door may record a referral LOOP: two members each the other's
 * inviter, directly or through people in between, both earning on each other.
 *
 * Each door walks the inviter's chain before it writes. That read cannot see
 * a write landing at the same moment on a DIFFERENT member, so two opposite
 * requests (A names B while B names A) each pass it, and the "no inviter yet"
 * filter cannot help: each writes a different document. The write therefore
 * re-walks the chain once its own write has landed and takes it back, by a
 * filter that matches only its own value, when the chain now loops.
 */
describe('referral loops (#2608)', () => {
  const A = '6a78a0fa0b79a708a0800a01';
  const B = '6a78a0fa0b79a708a0800b02';
  const C = '6a78a0fa0b79a708a0800c03';
  const LOOP_NOW = new Date('2026-10-03T03:00:00.000Z');

  type Row = { referred_by?: string | null; merged_into_user_id?: unknown };

  /**
   * An in-memory member collection with Mongo's per-document atomicity. Holds
   * every write until `holdWrites` of them have been issued, so two requests
   * can be made to read before either writes — the race under test.
   */
  function memberStore(
    initial: Record<string, Row>,
    opts: { holdWrites?: number } = {},
  ) {
    const users = new Map<string, Row>(
      Object.entries(initial).map(([id, row]) => [id, { ...row }]),
    );
    let waiting = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const reads: string[] = [];

    const unset = (row: Row | undefined) =>
      !row ||
      row.referred_by === undefined ||
      row.referred_by === null ||
      row.referred_by === '';

    // A projection like Mongo's: `_id` and the fields the read names, so a
    // read that leaves out the merge pointer does not see it (#9003).
    const findById = jest.fn((id: unknown) => ({
      select: (fields: string) => ({
        lean: () => ({
          exec: async () => {
            reads.push(String(id));
            const row = users.get(String(id));
            if (!row) return null;
            const doc: Record<string, unknown> = { _id: String(id) };
            for (const field of fields.split(/\s+/)) {
              if (field in row) doc[field] = row[field as keyof Row];
            }
            return doc;
          },
        }),
      }),
    }));

    const updateOne = jest.fn(
      async (
        filter: Record<string, unknown>,
        update: { $set?: { referred_by?: string }; $unset?: unknown },
      ) => {
        if (opts.holdWrites && filter.$or) {
          waiting += 1;
          if (waiting >= opts.holdWrites) release();
          await gate;
        }
        const id = String(filter._id);
        const row = users.get(id);
        if (!row) return { modifiedCount: 0 };
        if (filter.$or) {
          expect(filter.$or).toEqual(NO_INVITER_YET);
          if (!unset(row)) return { modifiedCount: 0 };
          row.referred_by = update.$set?.referred_by;
          return { modifiedCount: 1 };
        }
        // Any other write here is a take-back: it must name its own value.
        expect(typeof filter.referred_by).toBe('string');
        if (row.referred_by !== filter.referred_by) return { modifiedCount: 0 };
        expect(update).toEqual({ $unset: { referred_by: '' } });
        delete row.referred_by;
        return { modifiedCount: 1 };
      },
    );

    /** Does anybody's chain come back to themselves? */
    const hasLoop = () =>
      [...users.keys()].some((start) => {
        let cursor = users.get(start)?.referred_by ?? '';
        for (let i = 0; i <= users.size && cursor; i += 1) {
          if (cursor === start) return true;
          cursor = users.get(cursor)?.referred_by ?? '';
        }
        return false;
      });

    return { findById, hasLoop, reads, updateOne, users };
  }

  /** `count` distinct members above `start`, each invited by the next. */
  function longChainAbove(start: string, count: number) {
    const ids = Array.from(
      { length: count },
      (_, i) => `6a78a0fa0b79a708a09${String(i).padStart(5, '0')}`,
    );
    const rows: Record<string, Row> = { [start]: { referred_by: ids[0] } };
    ids.forEach((id, i) => {
      rows[id] = { referred_by: ids[i + 1] ?? '' };
    });
    return rows;
  }

  describe('recordInviterIfUnset', () => {
    it('given no loop > then the inviter is written once, through the no-inviter filter', async () => {
      const store = memberStore({ [A]: {}, [B]: {} });

      await expect(
        recordInviterIfUnset(store, {
          friendId: new Types.ObjectId(B),
          inviterId: A,
        }),
      ).resolves.toBe('written');

      expect(store.users.get(B)?.referred_by).toBe(A);
      expect(store.updateOne).toHaveBeenCalledTimes(1);
    });

    it('given the friend already has an inviter > then already_referred, and no walk', async () => {
      const store = memberStore({ [A]: {}, [B]: { referred_by: C } });

      await expect(
        recordInviterIfUnset(store, {
          friendId: new Types.ObjectId(B),
          inviterId: A,
        }),
      ).resolves.toBe('already_referred');
      expect(store.users.get(B)?.referred_by).toBe(C);
      expect(store.reads).toEqual([]);
    });

    it('given the inviter is the friend > then refused before anything is written', async () => {
      const store = memberStore({ [A]: {} });

      await expect(
        recordInviterIfUnset(store, {
          friendId: new Types.ObjectId(A),
          inviterId: A.toUpperCase(),
        }),
      ).resolves.toBe('referral_cycle');
      expect(store.updateOne).not.toHaveBeenCalled();
    });

    /*
     * The write the pre-check could not see: B already recorded as A's inviter
     * by the time A is written as B's. The take-back names its own value, so
     * it can never remove an inviter somebody else recorded.
     */
    it('given the chain loops once the write lands > then it is taken back and refused', async () => {
      const store = memberStore({ [A]: { referred_by: B }, [B]: {} });

      await expect(
        recordInviterIfUnset(store, {
          friendId: new Types.ObjectId(B),
          inviterId: A,
        }),
      ).resolves.toBe('referral_cycle');

      expect(store.users.get(B)?.referred_by).toBeUndefined();
      expect(store.users.get(A)?.referred_by).toBe(B);
      expect(store.updateOne).toHaveBeenLastCalledWith(
        { _id: new Types.ObjectId(B), referred_by: A },
        { $unset: { referred_by: '' } },
      );
      expect(store.hasLoop()).toBe(false);
    });

    it('given the chain is too long to walk once the write lands > then it is taken back (fail closed)', async () => {
      const store = memberStore({
        ...longChainAbove(A, REFERRAL_CHAIN_WALK_LIMIT + 5),
        [B]: {},
      });

      await expect(
        recordInviterIfUnset(store, {
          friendId: new Types.ObjectId(B),
          inviterId: A,
        }),
      ).resolves.toBe('referral_cycle');
      expect(store.users.get(B)?.referred_by).toBeUndefined();
    });

    it('given the re-walk cannot read > then the write is taken back and the error surfaces', async () => {
      const store = memberStore({ [A]: {}, [B]: {} });
      store.findById.mockImplementation(() => ({
        select: () => ({
          lean: () => ({
            exec: () => Promise.reject(new Error('mongo down')),
          }),
        }),
      }));

      await expect(
        recordInviterIfUnset(store, {
          friendId: new Types.ObjectId(B),
          inviterId: A,
        }),
      ).rejects.toThrow('mongo down');
      expect(store.users.get(B)?.referred_by).toBeUndefined();
    });
  });

  describe('crediting a reported friend', () => {
    const input = (friend: string, inviter: string) => ({
      evidence: 'route',
      friendId: new Types.ObjectId(friend),
      inviterId: inviter,
      masked: '',
      namedBy: 'user_id',
      now: LOOP_NOW,
    });

    function creditDeps(store: ReturnType<typeof memberStore>) {
      const create = jest.fn().mockResolvedValue({});
      const outbox = jest.fn().mockResolvedValue({ upsertedCount: 1 });
      return {
        create,
        outbox,
        deps: {
          claimModel: { create },
          questOutboxModel: { updateOne: outbox },
          userModel: store,
        },
      };
    }

    it('given the loop appears after the write > then nobody is credited, queued or recorded', async () => {
      const store = memberStore({ [A]: { referred_by: B }, [B]: {} });
      const { deps: d, create, outbox } = creditDeps(store);

      await expect(creditReferralClaimNow(d, input(B, A))).resolves.toEqual({
        credited: false,
        reason: 'referral_cycle',
      });
      expect(store.users.get(B)?.referred_by).toBeUndefined();
      expect(outbox).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();
    });

    /*
     * The race itself. A reports B while B reports A; both chain reads happen
     * before either write. At most one may stand, and the collection must end
     * with no loop — neither member earning on the other.
     */
    it('given two opposite credits at the same moment > then they cannot both succeed', async () => {
      const store = memberStore({ [A]: {}, [B]: {} }, { holdWrites: 2 });
      const one = creditDeps(store);
      const two = creditDeps(store);

      const results = await Promise.all([
        creditReferralClaimNow(one.deps, input(B, A)),
        creditReferralClaimNow(two.deps, input(A, B)),
      ]);

      expect(results.filter((r) => r.credited).length).toBeLessThanOrEqual(1);
      expect(store.hasLoop()).toBe(false);
      for (const [result, side] of [
        [results[0], one],
        [results[1], two],
      ] as const) {
        if (!result.credited) {
          expect(result).toEqual({ credited: false, reason: 'referral_cycle' });
          expect(side.outbox).not.toHaveBeenCalled();
          expect(side.create).not.toHaveBeenCalled();
        }
      }
    });

    it('given a three-member race > then the loop never stands either', async () => {
      // B already invited C. C reports A while A reports B: each chain read
      // is clear, and recording both would close A → C → B → A.
      const store = memberStore(
        { [A]: {}, [B]: {}, [C]: { referred_by: B } },
        { holdWrites: 2 },
      );
      const one = creditDeps(store);
      const two = creditDeps(store);

      const results = await Promise.all([
        creditReferralClaimNow(one.deps, input(A, C)),
        creditReferralClaimNow(two.deps, input(B, A)),
      ]);

      expect(results.filter((r) => r.credited).length).toBeLessThanOrEqual(1);
      expect(store.hasLoop()).toBe(false);
    });

    it('given an ordinary credit > then it still stands, queued and recorded', async () => {
      const store = memberStore({ [A]: { referred_by: C }, [B]: {}, [C]: {} });
      const { deps: d, create, outbox } = creditDeps(store);

      await expect(creditReferralClaimNow(d, input(B, A))).resolves.toEqual({
        credited: true,
      });
      expect(store.users.get(B)?.referred_by).toBe(A);
      expect(outbox).toHaveBeenCalledTimes(1);
      expect(create).toHaveBeenCalledTimes(1);
    });
  });

  describe('an operator approving a waiting claim', () => {
    const CLAIM = '507f1f77bcf86cd799439077';

    function settleDeps(store: ReturnType<typeof memberStore>) {
      const claimUpdate = jest
        .fn()
        .mockResolvedValue({ matchedCount: 1, modifiedCount: 1 });
      const outbox = jest.fn().mockResolvedValue({ upsertedCount: 1 });
      const warn = jest.fn();
      return {
        claimUpdate,
        outbox,
        warn,
        deps: {
          warn,
          claimModel: {
            findOne: jest.fn().mockReturnValue({
              lean: () => ({
                exec: () =>
                  Promise.resolve({
                    _id: new Types.ObjectId(CLAIM),
                    claimant_id: new Types.ObjectId(B),
                    inviter_id: new Types.ObjectId(A),
                    status: 'pending',
                  }),
              }),
            }),
            updateOne: claimUpdate,
          },
          questOutboxModel: { updateOne: outbox },
          userModel: store,
        },
      };
    }

    const approve = {
      adminId: 'ops@gogocash.co',
      approve: true,
      claimId: CLAIM,
      now: LOOP_NOW,
    };

    it('given the claimant invited the inviter > then it is refused and the claim keeps waiting', async () => {
      const store = memberStore({ [A]: { referred_by: B }, [B]: {} });
      const { deps: d, claimUpdate, outbox } = settleDeps(store);

      await expect(settleReferralClaim(d, approve)).resolves.toEqual({
        settled: false,
        status: 'referral_cycle',
      });
      expect(store.updateOne).not.toHaveBeenCalled();
      expect(claimUpdate).not.toHaveBeenCalled();
      expect(outbox).not.toHaveBeenCalled();
    });

    it('given the inviter chain is too long to walk > then it is refused (fail closed)', async () => {
      const store = memberStore({
        ...longChainAbove(A, REFERRAL_CHAIN_WALK_LIMIT + 5),
        [B]: {},
      });
      const { deps: d } = settleDeps(store);

      await expect(settleReferralClaim(d, approve)).resolves.toEqual({
        settled: false,
        status: 'referral_cycle',
      });
      expect(store.users.get(B)?.referred_by).toBeUndefined();
    });

    it('given the loop appears after the write > then it is taken back and the claim keeps waiting', async () => {
      const store = memberStore({ [A]: {}, [B]: {} });
      // The opposite write lands between the walk and this approval's write.
      const realUpdate = store.updateOne.getMockImplementation()!;
      store.updateOne.mockImplementationOnce(async (filter, update) => {
        store.users.get(A)!.referred_by = B;
        return realUpdate(filter, update);
      });
      const { deps: d, claimUpdate, outbox } = settleDeps(store);

      await expect(settleReferralClaim(d, approve)).resolves.toEqual({
        settled: false,
        status: 'referral_cycle',
      });
      expect(store.users.get(B)?.referred_by).toBeUndefined();
      // The stamp comes first (#5225), so the claim keeping its waiting
      // status is the put-back that follows it.
      expect(claimUpdate).toHaveBeenCalledTimes(2);
      expect(claimUpdate.mock.calls[0][1].$set.status).toBe('approved');
      expect(claimUpdate.mock.calls[1][1].$set).toEqual({ status: 'pending' });
      expect(outbox).not.toHaveBeenCalled();
    });

    it('given an ordinary approval > then it still settles', async () => {
      const store = memberStore({ [A]: {}, [B]: {} });
      const { deps: d } = settleDeps(store);

      await expect(settleReferralClaim(d, approve)).resolves.toEqual({
        settled: true,
        status: 'approved',
      });
      expect(store.users.get(B)?.referred_by).toBe(A);
    });

    /*
     * #9000 (CodeRabbit on #9003, round 3): the friend's own account was
     * merged into another one while the claim waited. The walk follows each
     * inviter it reads through merges before comparing it with the friend, so
     * it never meets a closed friend: a loop back through one read as clear,
     * and the approval wrote onto the closed row and queued join points. A
     * closed friend is refused with the merged-account 409, like every other
     * write to a closed account, before anything is stamped or written.
     */
    describe('a friend whose account was merged into another one', () => {
      const K = '6a78a0fa0b79a708a0800d04';
      const merged = {
        status: 409,
        response: { code: 'MEMBER_ACCOUNT_MERGED' },
      };

      it.each([
        ['an account id', new Types.ObjectId(K)],
        ['a pointer that is not an account id', 'not-an-account'],
        ['an empty pointer', ''],
      ])(
        'given the friend holds a merge pointer (%s) > then 409 merged, and nothing is stamped, written or queued',
        async (_label, pointer) => {
          const store = memberStore({
            [A]: {},
            [B]: { merged_into_user_id: pointer },
            [K]: {},
          });
          const { deps: d, claimUpdate, outbox } = settleDeps(store);

          await expect(settleReferralClaim(d, approve)).rejects.toMatchObject(
            merged,
          );
          expect(store.updateOne).not.toHaveBeenCalled();
          expect(claimUpdate).not.toHaveBeenCalled();
          expect(outbox).not.toHaveBeenCalled();
        },
      );

      /* CodeRabbit's case: the inviter's own inviter is the closed friend. */
      it('given the inviter was invited by the closed friend > then it is refused, not approved through the kept account', async () => {
        const store = memberStore({
          [A]: { referred_by: B },
          [B]: { merged_into_user_id: new Types.ObjectId(K) },
          [K]: {},
        });
        const { deps: d, claimUpdate, outbox } = settleDeps(store);

        await expect(settleReferralClaim(d, approve)).rejects.toMatchObject(
          merged,
        );
        expect(store.users.get(B)?.referred_by).toBeUndefined();
        expect(claimUpdate).not.toHaveBeenCalled();
        expect(outbox).not.toHaveBeenCalled();
      });

      /* Merged is answered first, as on every other member write. */
      it('given the closed friend already has an inviter > then 409 merged, not already_referred', async () => {
        const store = memberStore({
          [A]: {},
          [B]: { referred_by: C, merged_into_user_id: new Types.ObjectId(K) },
          [C]: {},
          [K]: {},
        });
        const { deps: d, claimUpdate } = settleDeps(store);

        await expect(settleReferralClaim(d, approve)).rejects.toMatchObject(
          merged,
        );
        expect(store.users.get(B)?.referred_by).toBe(C);
        expect(claimUpdate).not.toHaveBeenCalled();
      });

      it('given a stored null pointer > then the approval still settles', async () => {
        const store = memberStore({
          [A]: {},
          [B]: { merged_into_user_id: null },
        });
        const { deps: d } = settleDeps(store);

        await expect(settleReferralClaim(d, approve)).resolves.toEqual({
          settled: true,
          status: 'approved',
        });
        expect(store.users.get(B)?.referred_by).toBe(A);
      });

      /* A rejection writes to no member, so it is not refused. */
      it('given a rejection > then the claim is still rejected', async () => {
        const store = memberStore({
          [A]: {},
          [B]: { merged_into_user_id: new Types.ObjectId(K) },
        });
        const { deps: d, claimUpdate } = settleDeps(store);

        await expect(
          settleReferralClaim(d, { ...approve, approve: false }),
        ).resolves.toEqual({ settled: true, status: 'rejected' });
        expect(claimUpdate.mock.calls[0][1].$set.status).toBe('rejected');
        expect(store.updateOne).not.toHaveBeenCalled();
      });
    });

    /*
     * #9096: the inviter the claim names was merged into another account
     * while the claim waited. That account is the inviter now: the loop
     * guard walks from it, and the write and the join points name it, never
     * the closed account. The claim keeps the inviter it was filed with.
     */
    describe('an inviter whose account was merged into another one (#9096)', () => {
      const K = '6a78a0fa0b79a708a0800d04';

      it('given an approval > then the friend gains the kept account, and its join points are queued', async () => {
        const store = memberStore({
          [A]: { merged_into_user_id: new Types.ObjectId(K) },
          [B]: {},
          [K]: {},
        });
        const { deps: d, claimUpdate, outbox } = settleDeps(store);

        await expect(settleReferralClaim(d, approve)).resolves.toEqual({
          settled: true,
          status: 'approved',
        });
        expect(store.users.get(B)?.referred_by).toBe(K);
        expect(claimUpdate.mock.calls[0][1].$set).not.toHaveProperty(
          'inviter_id',
        );
        expect(outbox).toHaveBeenCalledTimes(1);
        expect(outbox.mock.calls[0][1].$setOnInsert.payload.referrer_id).toBe(
          K,
        );
      });

      it('given the kept account was invited by the friend > then it is refused as a loop and the claim keeps waiting', async () => {
        const store = memberStore({
          [A]: { merged_into_user_id: new Types.ObjectId(K) },
          [B]: {},
          [K]: { referred_by: B },
        });
        const { deps: d, claimUpdate, outbox } = settleDeps(store);

        await expect(settleReferralClaim(d, approve)).resolves.toEqual({
          settled: false,
          status: 'referral_cycle',
        });
        expect(store.updateOne).not.toHaveBeenCalled();
        expect(claimUpdate).not.toHaveBeenCalled();
        expect(outbox).not.toHaveBeenCalled();
      });

      it('given the inviter was merged into the friend > then self_referral, and nothing is stamped or written', async () => {
        const store = memberStore({
          [A]: { merged_into_user_id: new Types.ObjectId(B) },
          [B]: {},
        });
        const { deps: d, claimUpdate, outbox } = settleDeps(store);

        await expect(settleReferralClaim(d, approve)).resolves.toEqual({
          settled: false,
          status: 'self_referral',
        });
        expect(store.updateOne).not.toHaveBeenCalled();
        expect(claimUpdate).not.toHaveBeenCalled();
        expect(outbox).not.toHaveBeenCalled();
      });

      it("given the inviter's own merge link cannot be followed > then it is refused, the claim keeps waiting, and the log names short refs only", async () => {
        const store = memberStore({
          [A]: { merged_into_user_id: 'not-an-account' },
          [B]: {},
        });
        const { deps: d, claimUpdate, outbox, warn } = settleDeps(store);

        await expect(settleReferralClaim(d, approve)).resolves.toEqual({
          settled: false,
          status: 'referral_cycle',
        });
        expect(store.updateOne).not.toHaveBeenCalled();
        expect(claimUpdate).not.toHaveBeenCalled();
        expect(outbox).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledTimes(1);
        const [line] = warn.mock.calls[0] as [string];
        expect(line).toContain(CLAIM);
        expect(line).toContain('malformed');
        expect(line).toContain(`userRef=${A.slice(-6)}`);
        for (const id of [A, B]) expect(line).not.toContain(id);
      });

      /*
       * CodeRabbit on #9169: the kept-account lookup and the loop walk share
       * one read per member, so an inviter nobody merged is read once before
       * the write, as before the lookup existed, and once by the write's own
       * re-walk after it.
       */
      it('given an inviter nobody merged > then it is read once before the write, and once by the re-walk after it', async () => {
        const store = memberStore({ [A]: {}, [B]: {} });
        const { deps: d } = settleDeps(store);

        await expect(settleReferralClaim(d, approve)).resolves.toEqual({
          settled: true,
          status: 'approved',
        });
        const [write] = store.updateOne.mock.invocationCallOrder;
        const order = store.findById.mock.invocationCallOrder;
        expect(
          store.findById.mock.calls.map(([id], i) => [
            String(id),
            order[i] < write ? 'before' : 'after',
          ]),
        ).toEqual([
          [B, 'before'],
          [A, 'before'],
          [A, 'after'],
        ]);
      });
    });

    /*
     * #9000 (CodeRabbit, #9003): the inviter's own inviter C was merged away,
     * and its merge pointer names no account. The chain has not been shown
     * loop-free, like a chain too long to walk, so the approval gets the same
     * refusal instead of a server error, and the claim keeps waiting. The log
     * names the claim and C's short ref, never a whole member id (P-L3,
     * #5862).
     */
    describe('a merge link the walk cannot follow', () => {
      const breakAboveInviter = (store: ReturnType<typeof memberStore>) => {
        store.users.get(A)!.referred_by = C;
        store.users.set(C, { merged_into_user_id: 'not-an-account' });
      };

      const expectShortRefsOnly = (warn: jest.Mock) => {
        expect(warn).toHaveBeenCalledTimes(1);
        const [line] = warn.mock.calls[0] as [string];
        expect(line).toContain(CLAIM);
        expect(line).toContain('malformed');
        expect(line).toContain(`userRef=${C.slice(-6)}`);
        for (const id of [A, B, C]) expect(line).not.toContain(id);
      };

      const failing = {
        select: () => ({
          lean: () => ({
            exec: () => Promise.reject(new Error('mongo down')),
          }),
        }),
      };

      it('given it is broken before the write > then it is refused and the claim keeps waiting', async () => {
        const store = memberStore({ [A]: {}, [B]: {} });
        breakAboveInviter(store);
        const { deps: d, claimUpdate, outbox, warn } = settleDeps(store);

        await expect(settleReferralClaim(d, approve)).resolves.toEqual({
          settled: false,
          status: 'referral_cycle',
        });
        expect(store.updateOne).not.toHaveBeenCalled();
        expect(claimUpdate).not.toHaveBeenCalled();
        expect(outbox).not.toHaveBeenCalled();
        expectShortRefsOnly(warn);
      });

      it('given it breaks beside the write > then the write is taken back and the claim keeps waiting', async () => {
        const store = memberStore({ [A]: {}, [B]: {} });
        const realUpdate = store.updateOne.getMockImplementation()!;
        store.updateOne.mockImplementationOnce(async (filter, update) => {
          breakAboveInviter(store);
          return realUpdate(filter, update);
        });
        const { deps: d, claimUpdate, outbox, warn } = settleDeps(store);

        await expect(settleReferralClaim(d, approve)).resolves.toEqual({
          settled: false,
          status: 'referral_cycle',
        });
        expect(store.users.get(B)?.referred_by).toBeUndefined();
        expect(claimUpdate).toHaveBeenCalledTimes(2);
        expect(claimUpdate.mock.calls[1][1].$set).toEqual({
          status: 'pending',
        });
        expect(outbox).not.toHaveBeenCalled();
        expectShortRefsOnly(warn);
      });

      /* Only the broken link is answered. A failed read is still an error. */
      it('given any other read failure before the write > then the approval still fails', async () => {
        const store = memberStore({ [A]: {}, [B]: {} });
        const ordinary = store.findById.getMockImplementation()!;
        store.findById.mockImplementation((id: unknown) =>
          String(id) === A ? failing : ordinary(id),
        );
        const { deps: d, claimUpdate } = settleDeps(store);

        await expect(settleReferralClaim(d, approve)).rejects.toThrow(
          'mongo down',
        );
        expect(store.updateOne).not.toHaveBeenCalled();
        expect(claimUpdate).not.toHaveBeenCalled();
      });

      it('given any other read failure beside the write > then the claim is put back and the approval still fails', async () => {
        const store = memberStore({ [A]: {}, [B]: {} });
        let written = false;
        const realUpdate = store.updateOne.getMockImplementation()!;
        store.updateOne.mockImplementationOnce(async (filter, update) => {
          written = true;
          return realUpdate(filter, update);
        });
        const ordinary = store.findById.getMockImplementation()!;
        store.findById.mockImplementation((id: unknown) =>
          written && String(id) === A ? failing : ordinary(id),
        );
        const { deps: d, claimUpdate, outbox } = settleDeps(store);

        await expect(settleReferralClaim(d, approve)).rejects.toThrow(
          'mongo down',
        );
        expect(store.users.get(B)?.referred_by).toBeUndefined();
        expect(claimUpdate).toHaveBeenCalledTimes(2);
        expect(claimUpdate.mock.calls[1][1].$set).toEqual({
          status: 'pending',
        });
        expect(outbox).not.toHaveBeenCalled();
      });
    });
  });
});
