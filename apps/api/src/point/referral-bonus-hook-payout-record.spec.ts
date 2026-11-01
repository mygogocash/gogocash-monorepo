import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';

import { fakePayoutRecordsDb } from '../test-support/payout-records-fake-db';
import { buildReferralBonusHook } from './referral-bonus-hook';

type Row = Record<string, unknown>;

describe('the minted bonus gets its payout record (#3114 S2b)', () => {
  const ENV = 'PAYOUT_RECORD_DUAL_WRITE_ENABLED';
  const saved = process.env[ENV];
  const REFERRER = new Types.ObjectId();
  const REFEREE = new Types.ObjectId().toHexString();
  const PURCHASE = {
    refereeUserId: REFEREE,
    sourceRawPayout: 100,
    sourceCurrency: 'THB',
    sourceConversionId: 771733281,
    sourcePayoutKey: 'legacy:purchase:conversion:771733281',
  };
  let warn: jest.SpyInstance;
  beforeEach(() => {
    warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => {
    jest.restoreAllMocks();
    if (saved === undefined) delete process.env[ENV];
    else process.env[ENV] = saved;
  });

  /** The bonus conversion store writes into `rows`, which the fake database reads. */
  function depsFor(rows: Row[], db: unknown) {
    const referralPayoutModel = {
      updateOne: jest.fn(async () => ({ upsertedCount: 1 })),
      countDocuments: jest.fn(async () => 0),
    };
    return {
      referralPayoutModel,
      deps: {
        userModel: {
          findById: jest.fn(() => ({
            lean: async () => ({
              referred_by: REFERRER.toHexString(),
              referral_bonus_eligible: true,
            }),
          })),
        } as never,
        feeRateModel: {
          findOne: jest.fn(() => ({
            lean: async () => ({ referral_bonus_percent: 10 }),
          })),
        } as never,
        referralPayoutModel: referralPayoutModel as never,
        conversionModel: {
          updateOne: jest.fn(
            async (_filter: Row, update: { $setOnInsert: Row }) => {
              rows.push({ _id: new Types.ObjectId(), ...update.$setOnInsert });
              return { upsertedCount: 1 };
            },
          ),
          db: { db },
        } as never,
      },
    };
  }

  it('given 1 > the bonus is recorded by its payout key, pending, with the friend purchase', async () => {
    process.env[ENV] = '1';
    const rows: Row[] = [];
    const fake = fakePayoutRecordsDb({ conversions: rows });
    const { deps } = depsFor(rows, fake.db);

    const result = await buildReferralBonusHook(deps)(PURCHASE);

    expect(result.status).toBe('paid');
    expect(fake.records).toEqual([
      expect.objectContaining({
        record_type: 'referral_bonus',
        kind: 'referral_bonus',
        status: 'pending',
        user_id: REFERRER,
        origin_id: rows[0]._id,
        origin_key: rows[0].referral_bonus_payout_key,
        source_conversion_id: 771733281,
      }),
    ]);
  });

  it('given a record write that fails > the bonus is still paid and audited, with one warning', async () => {
    process.env[ENV] = '1';
    const rows: Row[] = [];
    const fake = fakePayoutRecordsDb({ conversions: rows, failWrites: true });
    const { deps, referralPayoutModel } = depsFor(rows, fake.db);

    const result = await buildReferralBonusHook(deps)(PURCHASE);

    expect(result.status).toBe('paid');
    expect(referralPayoutModel.updateOne).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls.map((call) => String(call[0]))).toEqual([
      `payout_record_dual_write_failed origin=conversions referral_bonus_payout_key=${String(rows[0].referral_bonus_payout_key)} error=MongoNetworkError`,
    ]);
  });

  it('control: given the switch off > the database is never touched', async () => {
    const rows: Row[] = [];
    const collection = jest.fn(() => {
      throw new Error('touched');
    });
    const { deps } = depsFor(rows, { collection });

    const result = await buildReferralBonusHook(deps)(PURCHASE);

    expect(result.status).toBe('paid');
    expect(collection).not.toHaveBeenCalled();
  });
});
