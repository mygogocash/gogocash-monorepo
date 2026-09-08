import { Types } from 'mongoose';
import {
  awardReferralBonusForConversion,
  REFERRAL_BONUS_MAX_CONVERSIONS_PER_FRIEND,
} from './referral-bonus-writer';

function makeDeps(overrides: Record<string, any> = {}) {
  const referrerId = new Types.ObjectId();
  const cashCalls: any[] = [];
  const auditRows: any[] = [];
  const deps = {
    enabled: true,
    referrerLookup: jest.fn(async () => referrerId.toHexString()),
    feeRatePercentProvider: jest.fn(async () => 10),
    paidBonusCountForReferee: jest.fn(async () => 0),
    creditReferrerCash: jest.fn(async (input: any) => {
      cashCalls.push(input);
      return { credited: true };
    }),
    referralPayoutModel: {
      updateOne: jest.fn(async (filter: any, update: any) => {
        const key = filter.idempotency_key;
        if (!auditRows.find((r) => r.idempotency_key === key)) {
          auditRows.push({ ...(update.$setOnInsert ?? {}) });
          return { upsertedCount: 1, matchedCount: 0, modifiedCount: 0 };
        }
        return { upsertedCount: 0, matchedCount: 1, modifiedCount: 0 };
      }),
    },
    ...overrides,
  };
  return { deps, cashCalls, auditRows, referrerId };
}

const baseInput = {
  refereeUserId: new Types.ObjectId().toHexString(),
  // The brand's RAW cashback on the friend's purchase, before GoGoCash's fee.
  sourceRawPayout: 100,
  sourceCurrency: 'THB',
  sourceConversionId: 44,
  sourcePayoutKey: 'legacy:purchase:conversion:involve:44:default',
};

describe('awardReferralBonusForConversion > the amount', () => {
  it('given a 100 raw cashback at 10% > pays the inviter 10', async () => {
    const { deps, cashCalls, referrerId } = makeDeps();

    const result = await awardReferralBonusForConversion(baseInput, deps);

    expect(result.status).toBe('paid');
    if (result.status !== 'paid') throw new Error('expected paid');
    // 10% of the BRAND's 100, not 10% of the friend's 70. The inviter's share
    // comes out of GoGoCash's fee, so the friend nets exactly what they would
    // have without a referral.
    expect(result.bonus).toBe(10);
    expect(cashCalls).toHaveLength(1);
    expect(cashCalls[0]).toMatchObject({
      referrerUserId: referrerId.toHexString(),
      amount: 10,
      currency: 'THB',
      sourceConversionId: 44,
    });
  });

  it('pays cash into the wallet, never points', async () => {
    const { deps, cashCalls } = makeDeps();
    await awardReferralBonusForConversion(baseInput, deps);
    expect(cashCalls[0]).toHaveProperty('amount');
    expect(cashCalls[0]).not.toHaveProperty('points');
  });

  it('carries the friend’s currency through to the inviter', async () => {
    const { deps, cashCalls } = makeDeps();
    await awardReferralBonusForConversion(
      { ...baseInput, sourceCurrency: 'USD', sourceRawPayout: 50 },
      deps,
    );
    expect(cashCalls[0]).toMatchObject({ amount: 5, currency: 'USD' });
  });

  it('rounds down rather than paying a fraction', async () => {
    const { deps } = makeDeps();
    const result = await awardReferralBonusForConversion(
      { ...baseInput, sourceRawPayout: 99 },
      deps,
    );
    if (result.status !== 'paid') throw new Error('expected paid');
    expect(result.bonus).toBe(9);
  });

  it('refuses a negative source outright', async () => {
    const { deps } = makeDeps();
    await expect(
      awardReferralBonusForConversion(
        { ...baseInput, sourceRawPayout: -100 },
        deps,
      ),
    ).rejects.toThrow();
  });

  it('pays nothing when the percentage rounds the bonus to zero', async () => {
    const { deps, cashCalls } = makeDeps();
    const result = await awardReferralBonusForConversion(
      { ...baseInput, sourceRawPayout: 5 },
      deps,
    );
    expect(result.status).toBe('zero_bonus');
    expect(cashCalls).toHaveLength(0);
  });
});

describe('awardReferralBonusForConversion > a retried audit write (#2346)', () => {
  it('treats an audit duplicate-key as a successful replay', async () => {
    const { deps, cashCalls } = makeDeps({
      referralPayoutModel: {
        countDocuments: jest.fn(async () => 0),
        updateOne: jest.fn(async () => {
          throw Object.assign(new Error('E11000 duplicate key'), {
            code: 11000,
          });
        }),
      },
    });

    const result = await awardReferralBonusForConversion(baseInput, deps);

    expect(result).toMatchObject({ status: 'paid', fresh: false });
    expect(cashCalls).toHaveLength(1);
  });

  it('re-throws any other audit failure', async () => {
    const { deps } = makeDeps({
      referralPayoutModel: {
        countDocuments: jest.fn(async () => 0),
        updateOne: jest.fn(async () => {
          throw new Error('mongo unavailable');
        }),
      },
    });

    await expect(
      awardReferralBonusForConversion(baseInput, deps),
    ).rejects.toThrow(/mongo unavailable/);
  });
});

describe('awardReferralBonusForConversion > the ten-conversion ceiling', () => {
  it('holds the ceiling the owner set', () => {
    expect(REFERRAL_BONUS_MAX_CONVERSIONS_PER_FRIEND).toBe(10);
  });

  it('given the friend’s tenth approved conversion > still pays', async () => {
    const { deps, cashCalls } = makeDeps({
      paidBonusCountForReferee: jest.fn(async () => 9),
    });
    const result = await awardReferralBonusForConversion(baseInput, deps);
    expect(result.status).toBe('paid');
    expect(cashCalls).toHaveLength(1);
  });

  it('given the friend’s eleventh > pays nothing', async () => {
    const { deps, cashCalls } = makeDeps({
      paidBonusCountForReferee: jest.fn(async () => 10),
    });
    const result = await awardReferralBonusForConversion(baseInput, deps);
    expect(result.status).toBe('friend_limit_reached');
    expect(cashCalls).toHaveLength(0);
  });

  it('counts per friend, and excludes the conversion being paid right now', async () => {
    const count = jest.fn(async () => 0);
    const { deps } = makeDeps({ paidBonusCountForReferee: count });
    await awardReferralBonusForConversion(baseInput, deps);
    expect(count).toHaveBeenCalledWith(
      baseInput.refereeUserId,
      baseInput.sourceConversionId,
    );
  });

  it('given a retry of the tenth > still pays, because the count excludes it', async () => {
    // Excluding the current conversion is what makes a retry safe. Counting it
    // would see ten already paid and refuse its own replay as an eleventh.
    const { deps, cashCalls, auditRows } = makeDeps({
      paidBonusCountForReferee: jest.fn(async () => 9),
    });
    await awardReferralBonusForConversion(baseInput, deps);
    const replay = await awardReferralBonusForConversion(baseInput, deps);

    expect(replay.status).toBe('paid');
    if (replay.status !== 'paid') throw new Error('expected paid');
    expect(replay.fresh).toBe(false);
    expect(auditRows).toHaveLength(1);
    // Both runs credit under one key, so the wallet is credited exactly once.
    expect(cashCalls).toHaveLength(2);
    expect(cashCalls[0].idempotencyKey).toBe(cashCalls[1].idempotencyKey);
  });
});

describe('awardReferralBonusForConversion > when it pays nothing at all', () => {
  it('given the switch is off > pays nothing', async () => {
    const { deps, cashCalls } = makeDeps({ enabled: false });
    const result = await awardReferralBonusForConversion(baseInput, deps);
    expect(result.status).toBe('disabled');
    expect(cashCalls).toHaveLength(0);
  });

  it('given the buyer arrived on their own > pays nothing', async () => {
    const { deps, cashCalls } = makeDeps({
      referrerLookup: jest.fn(async () => null),
    });
    const result = await awardReferralBonusForConversion(baseInput, deps);
    expect(result.status).toBe('no_referrer');
    expect(cashCalls).toHaveLength(0);
  });

  it('given someone referred themselves > pays nothing', async () => {
    const { deps, cashCalls } = makeDeps({
      referrerLookup: jest.fn(async () => baseInput.refereeUserId),
    });
    const result = await awardReferralBonusForConversion(baseInput, deps);
    expect(result.status).toBe('self_referral');
    expect(cashCalls).toHaveLength(0);
  });
});
