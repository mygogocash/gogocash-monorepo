import { Types } from 'mongoose';

import { awardReferralBonusForConversion } from './referral-bonus-writer';
import { REFERRAL_REWARD_DEFAULTS } from './referral-reward-settings';

/**
 * The payout engine, now that an operator sets the numbers.
 *
 * MONEY (R0). Two of these were fixed in the source until today — the rate
 * lived on the fee singleton and the ten-conversion ceiling was a constant —
 * and the per-payout cap did not exist. What matters is not that they are
 * configurable but that the SHIPPED DEFAULTS pay exactly what the engine paid
 * before, so introducing the record moves nobody's money.
 */

const REFERRER = new Types.ObjectId().toHexString();
const REFEREE = new Types.ObjectId().toHexString();

const run = (
  over: Partial<Parameters<typeof awardReferralBonusForConversion>[1]> = {},
  input: Partial<Parameters<typeof awardReferralBonusForConversion>[0]> = {},
) => {
  const audit: { updateOne: jest.Mock } = {
    updateOne: jest.fn(async () => ({ upsertedCount: 1 })),
  };
  const credits: Array<{ amount: number }> = [];
  return {
    audit,
    credits,
    result: awardReferralBonusForConversion(
      {
        refereeUserId: REFEREE,
        sourceRawPayout: 200,
        sourceNetCashback: 140,
        sourceCurrency: 'THB',
        sourceConversionId: 42,
        sourcePayoutKey: 'legacy:purchase:conversion:42',
        ...input,
      } as never,
      {
        enabled: true,
        referrerLookup: async () => REFERRER,
        feeRatePercentProvider: async () => 15,
        paidBonusCountForReferee: async () => 0,
        creditReferrerCash: async (c: { amount: number }) => {
          credits.push(c);
        },
        referralPayoutModel: audit as never,
        ...over,
      } as never,
    ),
  };
};

describe('configured referral bonus > the rate', () => {
  it('pays the operator rate rather than a constant', async () => {
    const call = run({ feeRatePercentProvider: async () => 25 });
    const result = await call.result;
    expect(result.status).toBe('paid');
    // 25% of the friend's 140 net.
    expect(call.credits[0].amount).toBe(35);
  });

  it('pays the shipped default when nothing is configured', async () => {
    const call = run({
      feeRatePercentProvider: async () =>
        REFERRAL_REWARD_DEFAULTS.inviter_reward_percent,
    });
    await call.result;
    expect(call.credits[0].amount).toBe(21); // 15% of 140
  });
});

describe('configured referral bonus > the per-payout cap', () => {
  it('trims a payout down to the ceiling', async () => {
    const call = run({ maxCapProvider: async () => 10 } as never);
    await call.result;
    expect(call.credits[0].amount).toBe(10);
  });

  it('leaves a payout under the ceiling alone', async () => {
    const call = run({ maxCapProvider: async () => 100 } as never);
    await call.result;
    expect(call.credits[0].amount).toBe(21);
  });

  it('treats the shipped zero as no ceiling, not a ceiling of nothing', async () => {
    /*
     * The whole feature turns on this. Read the other way, every environment
     * ships capped at zero and inviters earn nothing from day one.
     */
    const call = run({ maxCapProvider: async () => 0 } as never);
    const result = await call.result;
    expect(result.status).toBe('paid');
    expect(call.credits[0].amount).toBe(21);
  });

  it('records what was actually paid after the cap, not before it', async () => {
    // The audit row is what a later reconciliation trusts. A pre-cap figure
    // there would make every capped payout look short by the difference.
    const call = run({ maxCapProvider: async () => 10 } as never);
    await call.result;
    const update = call.audit.updateOne.mock.calls[0][1] as {
      $setOnInsert: { bonus_amount: number };
    };
    expect(update.$setOnInsert.bonus_amount).toBe(10);
  });
});

describe('configured referral bonus > how many conversions pay', () => {
  it('stops at the operator limit', async () => {
    const call = run({
      paidBonusCountForReferee: async () => 3,
      maxConversionsProvider: async () => 3,
    } as never);
    expect((await call.result).status).toBe('friend_limit_reached');
  });

  it('still pays below the limit', async () => {
    const call = run({
      paidBonusCountForReferee: async () => 2,
      maxConversionsProvider: async () => 3,
    } as never);
    expect((await call.result).status).toBe('paid');
  });

  it('uses the shipped ten when nothing is configured', async () => {
    const atNine = run({ paidBonusCountForReferee: async () => 9 });
    expect((await atNine.result).status).toBe('paid');
    const atTen = run({ paidBonusCountForReferee: async () => 10 });
    expect((await atTen.result).status).toBe('friend_limit_reached');
  });
});
