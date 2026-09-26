import { Types } from 'mongoose';
import { buildReferralAttributionRepairedOutboxDoc } from '../quest-task-engine/referral-phone-verified-recovery';
import {
  attributionRestsOnInviterWord,
  creditReferralClaimNow,
  NO_INVITER_YET,
  queueReferralJoinPoints,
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
     * a row queued before the write landed would pay whoever lost the race.
     * The claim stamp comes last for the reason the header gives.
     */
    it('given an approval > then the order is credit, then queue, then stamp', async () => {
      const { d, questOutboxModel } = withOutbox();
      const order: string[] = [];
      d.userModel.updateOne.mockImplementation(() => {
        order.push('credit');
        return Promise.resolve({ modifiedCount: 1 });
      });
      questOutboxModel.updateOne.mockImplementation(() => {
        order.push('queue');
        return Promise.resolve({});
      });
      d.claimModel.updateOne.mockImplementation(() => {
        order.push('stamp');
        return Promise.resolve({ modifiedCount: 1 });
      });

      await settleReferralClaim(d, {
        adminId: 'ops@gogocash.co',
        approve: true,
        claimId: CLAIM_ID,
        now: NOW,
      });

      expect(order).toEqual(['credit', 'queue', 'stamp']);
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
          userModel: { updateOne },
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
      ).resolves.toEqual({ credited: false });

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
