import { Types } from 'mongoose';
import { GOGOPASS_BILLING_LEDGER_COLLECTION } from './gogopass-billing-ledger.contract';
import {
  GOGOPASS_TRIAL_WAIVER_CLAIMS_COLLECTION,
  claimGoGoPassTrialWaiver,
  goGoPassTrialPayoutFingerprint,
  loadGoGoPassTrialBenefitContext,
  moveGoGoPassTrialPayoutClaim,
  releaseGoGoPassTrialWaiver,
  resolveGoGoPassBoostsActive,
  resolveGoGoPassTrialFeeWaiverAllowance,
} from './gogopass-trial-benefit.policy';

const userId = new Types.ObjectId('65f0c0ffee1234567890abcd');
const fingerprintKey = 'k'.repeat(32);
const readyEnv = {
  GOGOPASS_BILLING_LEDGER_ENABLED: 'true',
  GOGOPASS_PAYOUT_FINGERPRINT_SECRET: fingerprintKey,
};

function fakeDb(
  input: {
    claim?: Record<string, unknown> | null;
    refunds?: number;
    reversals?: number;
  } = {},
) {
  const ledger = {
    countDocuments: jest.fn(async (filter: { event_type: string }) =>
      filter.event_type === 'refund'
        ? (input.refunds ?? 0)
        : (input.reversals ?? 0),
    ),
  };
  const claims = {
    deleteMany: jest.fn().mockResolvedValue({ deletedCount: 2 }),
    findOne: jest.fn().mockResolvedValue(input.claim ?? null),
    insertMany: jest.fn().mockResolvedValue({ insertedCount: 2 }),
  };
  const db = {
    collection: jest.fn((name: string) => {
      if (name === GOGOPASS_BILLING_LEDGER_COLLECTION) return ledger;
      if (name === GOGOPASS_TRIAL_WAIVER_CLAIMS_COLLECTION) return claims;
      throw new Error(`unexpected collection ${name}`);
    }),
  };
  return { claims, db: db as never, ledger };
}

describe('GoGoPass trial benefit policy (owner decision: 1 waiver, 1 per payout account, 2+ refunds bar)', () => {
  it('given a fresh member with the ledger on and a fingerprint key > then the limited trial grants one waiver', async () => {
    const { db, ledger, claims } = fakeDb();

    const context = await loadGoGoPassTrialBenefitContext(
      db,
      { userId },
      readyEnv,
    );

    expect(context).toEqual({
      benefitsBarred: false,
      policy: 'limited',
      waiverAlreadyClaimed: false,
    });
    expect(resolveGoGoPassTrialFeeWaiverAllowance(context)).toBe(1);
    // `$type` restates the partial index filter so the count is indexed.
    expect(ledger.countDocuments).toHaveBeenCalledWith(
      { event_type: 'refund', user_id: { $eq: userId, $type: 'objectId' } },
      {},
    );
    expect(claims.findOne).toHaveBeenCalledWith(
      { _id: { $in: [`member:${userId.toHexString()}`] } },
      { projection: { _id: 1 } },
    );
  });

  it('given the member already claimed a trial waiver > then the allowance is 0', async () => {
    const { db } = fakeDb({ claim: { _id: 'member:x' } });

    const context = await loadGoGoPassTrialBenefitContext(
      db,
      { userId },
      readyEnv,
    );

    expect(context?.waiverAlreadyClaimed).toBe(true);
    expect(resolveGoGoPassTrialFeeWaiverAllowance(context)).toBe(0);
  });

  it('given a payout fingerprint > then the payout-account claim is checked alongside the member claim, inside the session', async () => {
    const { db, claims, ledger } = fakeDb();
    const session = { id: 'session' } as never;

    await loadGoGoPassTrialBenefitContext(
      db,
      {
        payoutFingerprint: 'f'.repeat(64),
        requirePayoutFingerprint: true,
        session,
        userId,
      },
      readyEnv,
    );

    expect(claims.findOne).toHaveBeenCalledWith(
      {
        _id: {
          $in: [
            `member:${userId.toHexString()}`,
            `payout_account:${'f'.repeat(64)}`,
          ],
        },
      },
      { projection: { _id: 1 }, session },
    );
    expect(ledger.countDocuments).toHaveBeenCalledWith(
      { event_type: 'refund', user_id: { $eq: userId, $type: 'objectId' } },
      { session },
    );
  });

  it.each([
    [2, 0, true],
    [3, 1, true],
    [2, 1, false],
    [1, 0, false],
  ])(
    'given %i refunds and %i reversals > then benefitsBarred is %s',
    async (refunds, reversals, barred) => {
      const { db } = fakeDb({ refunds, reversals });

      const context = await loadGoGoPassTrialBenefitContext(
        db,
        { userId },
        readyEnv,
      );

      expect(context?.benefitsBarred).toBe(barred);
      if (barred) {
        expect(resolveGoGoPassTrialFeeWaiverAllowance(context)).toBe(0);
      }
    },
  );

  it.each([
    [
      'the billing ledger is off (refunds cannot be counted)',
      { GOGOPASS_PAYOUT_FINGERPRINT_SECRET: fingerprintKey },
      {},
    ],
    [
      'the fingerprint key is missing',
      { GOGOPASS_BILLING_LEDGER_ENABLED: 'true' },
      {},
    ],
    [
      'the fingerprint key is too short',
      {
        GOGOPASS_BILLING_LEDGER_ENABLED: 'true',
        GOGOPASS_PAYOUT_FINGERPRINT_SECRET: 'short',
      },
      {},
    ],
    [
      'the claim needs a payout fingerprint and none could be derived',
      readyEnv,
      { requirePayoutFingerprint: true },
    ],
  ])(
    'given %s > then no trial context exists and the allowance fails closed to 0',
    async (_label, env, extra) => {
      const { db, ledger } = fakeDb();

      const context = await loadGoGoPassTrialBenefitContext(
        db,
        { userId, ...extra },
        env,
      );

      expect(context).toBeUndefined();
      expect(resolveGoGoPassTrialFeeWaiverAllowance(context)).toBe(0);
      expect(ledger.countDocuments).not.toHaveBeenCalled();
    },
  );

  it('given the full trial policy > then the fingerprint key is not needed and the paid allowance applies', async () => {
    const { db } = fakeDb({ claim: { _id: 'member:x' } });

    const context = await loadGoGoPassTrialBenefitContext(
      db,
      { requirePayoutFingerprint: true, userId },
      {
        GOGOPASS_BILLING_LEDGER_ENABLED: 'true',
        GOGOPASS_TRIAL_BENEFIT_POLICY: 'full',
      },
    );

    expect(context).toMatchObject({ benefitsBarred: false, policy: 'full' });
    expect(resolveGoGoPassTrialFeeWaiverAllowance(context)).toBe(2);
  });

  it('given a payout account > then the fingerprint is a keyed hash of its digits that never contains the account number', () => {
    // The payout account the withdraw path holds, bank name included.
    const account = {
      accountNumber: '123-456-7890',
      bankName: 'BKK Bank',
    };
    const retyped = {
      accountNumber: '1234567890',
      bankName: 'Bangkok Bank - Silom branch',
    };
    const unreadable = { accountNumber: ' ', bankName: 'kbank' };

    const fingerprint = goGoPassTrialPayoutFingerprint(account, readyEnv);
    const sameAccount = goGoPassTrialPayoutFingerprint(retyped, readyEnv);
    const otherKey = goGoPassTrialPayoutFingerprint(account, {
      GOGOPASS_PAYOUT_FINGERPRINT_SECRET: 'z'.repeat(40),
    });

    expect(fingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(fingerprint).not.toContain('1234567890');
    expect(sameAccount).toBe(fingerprint);
    expect(otherKey).not.toBe(fingerprint);
    expect(goGoPassTrialPayoutFingerprint(account, {})).toBeUndefined();
    expect(
      goGoPassTrialPayoutFingerprint(unreadable, readyEnv),
    ).toBeUndefined();
  });

  it('claims the member and the payout account atomically in the caller session, and releases both by withdrawal', async () => {
    const { db, claims } = fakeDb();
    const session = { id: 'session' } as never;
    const membershipId = new Types.ObjectId();
    const withdrawId = new Types.ObjectId();
    const now = new Date('2026-09-27T00:00:00.000Z');

    await claimGoGoPassTrialWaiver(db, {
      membershipId,
      now,
      payoutFingerprint: 'f'.repeat(64),
      session,
      userId,
      withdrawId,
    });
    await expect(
      releaseGoGoPassTrialWaiver(db, { session, withdrawId }),
    ).resolves.toBe(2);

    expect(claims.insertMany).toHaveBeenCalledWith(
      [
        {
          _id: `member:${userId.toHexString()}`,
          claimed_at: now,
          kind: 'member',
          membership_id: membershipId,
          user_id: userId,
          withdraw_id: withdrawId,
        },
        {
          _id: `payout_account:${'f'.repeat(64)}`,
          claimed_at: now,
          kind: 'payout_account',
          membership_id: membershipId,
          user_id: userId,
          withdraw_id: withdrawId,
        },
      ],
      { ordered: true, session },
    );
    expect(claims.deleteMany).toHaveBeenCalledWith(
      { withdraw_id: withdrawId },
      { session },
    );
  });

  describe('boosts (Quest points, rating) follow the same trial policy', () => {
    it('given a paid or unknown period > then the boosts are on and nothing is read', async () => {
      for (const periodType of ['normal', 'intro', undefined, 'bogus']) {
        const { db, ledger } = fakeDb({ refunds: 5 });

        await expect(
          resolveGoGoPassBoostsActive(db, { periodType, userId }, {}),
        ).resolves.toBe(true);
        expect(ledger.countDocuments).not.toHaveBeenCalled();
      }
    });

    it('given a trial > then the boosts are on only with a loaded context and fewer than 2 refunds', async () => {
      const session = { id: 'quest-session' } as never;
      const clean = fakeDb();
      await expect(
        resolveGoGoPassBoostsActive(
          clean.db,
          { periodType: 'trial', session, userId },
          readyEnv,
        ),
      ).resolves.toBe(true);
      expect(clean.ledger.countDocuments).toHaveBeenCalledWith(
        expect.objectContaining({ event_type: 'refund' }),
        { session },
      );

      await expect(
        resolveGoGoPassBoostsActive(
          fakeDb({ refunds: 2 }).db,
          { periodType: 'trial', userId },
          readyEnv,
        ),
      ).resolves.toBe(false);
      await expect(
        resolveGoGoPassBoostsActive(
          fakeDb().db,
          { periodType: 'trial', userId },
          { GOGOPASS_PAYOUT_FINGERPRINT_SECRET: fingerprintKey },
        ),
      ).resolves.toBe(false);
    });
  });

  describe('moving a trial claim when the payout details are corrected', () => {
    const withdrawId = new Types.ObjectId();
    const membershipId = new Types.ObjectId();
    const session = { id: 'correction-session' } as never;
    const now = new Date('2026-09-28T00:00:00.000Z');
    const oldId = `payout_account:${'a'.repeat(64)}`;

    function claimDb(existing: Record<string, Record<string, unknown>>) {
      const claims = {
        deleteOne: jest.fn().mockResolvedValue({ deletedCount: 1 }),
        findOne: jest.fn(async (filter: Record<string, unknown>) => {
          if (typeof filter._id === 'string')
            return existing[filter._id] ?? null;
          return (
            Object.values(existing).find(
              (claim) =>
                claim.kind === filter.kind &&
                String(claim.withdraw_id) === String(filter.withdraw_id),
            ) ?? null
          );
        }),
        insertOne: jest.fn().mockResolvedValue({ acknowledged: true }),
      };
      return {
        claims,
        db: { collection: jest.fn(() => claims) } as never,
      };
    }

    const held = {
      [oldId]: {
        _id: oldId,
        kind: 'payout_account',
        membership_id: membershipId,
        user_id: userId,
        withdraw_id: withdrawId,
      },
    };

    it('given a withdrawal with no account claim > then there is nothing to move', async () => {
      const { claims, db } = claimDb({});

      await expect(
        moveGoGoPassTrialPayoutClaim(db, {
          newPayoutFingerprint: 'b'.repeat(64),
          now,
          session,
          withdrawId,
        }),
      ).resolves.toBe('none');
      expect(claims.insertOne).not.toHaveBeenCalled();
    });

    it('given the same account > then the claim is unchanged', async () => {
      const { claims, db } = claimDb(held);

      await expect(
        moveGoGoPassTrialPayoutClaim(db, {
          newPayoutFingerprint: 'a'.repeat(64),
          now,
          session,
          withdrawId,
        }),
      ).resolves.toBe('unchanged');
      expect(claims.deleteOne).not.toHaveBeenCalled();
    });

    it('given a free new account > then the claim moves to it in the session and frees the old one', async () => {
      const { claims, db } = claimDb(held);

      await expect(
        moveGoGoPassTrialPayoutClaim(db, {
          newPayoutFingerprint: 'b'.repeat(64),
          now,
          session,
          withdrawId,
        }),
      ).resolves.toBe('moved');
      expect(claims.deleteOne).toHaveBeenCalledWith(
        { _id: oldId },
        { session },
      );
      expect(claims.insertOne).toHaveBeenCalledWith(
        {
          _id: `payout_account:${'b'.repeat(64)}`,
          claimed_at: now,
          kind: 'payout_account',
          membership_id: membershipId,
          user_id: userId,
          withdraw_id: withdrawId,
        },
        { session },
      );
    });

    it('given a new account that already had a trial waiver, or no fingerprint > then it is taken or unverifiable and nothing is written', async () => {
      const takenId = `payout_account:${'c'.repeat(64)}`;
      for (const [newPayoutFingerprint, expected] of [
        ['c'.repeat(64), 'taken'],
        [undefined, 'unverifiable'],
      ] as const) {
        const { claims, db } = claimDb({
          ...held,
          [takenId]: {
            _id: takenId,
            kind: 'payout_account',
            withdraw_id: new Types.ObjectId(),
          },
        });

        await expect(
          moveGoGoPassTrialPayoutClaim(db, {
            newPayoutFingerprint,
            now,
            session,
            withdrawId,
          }),
        ).resolves.toBe(expected);
        expect(claims.deleteOne).not.toHaveBeenCalled();
        expect(claims.insertOne).not.toHaveBeenCalled();
      }
    });
  });
});
