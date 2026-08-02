import { Types } from 'mongoose';
import {
  buildReferralBonusHook,
  resolveReferralBonusPercent,
  resolveReferrerId,
} from './referral-bonus-hook';
import { REFERRAL_BONUS_DEFAULT_PERCENT } from './referral-bonus';

describe('resolveReferrerId', () => {
  it('maps the friend (referee) to their referrer via the signup referral Point', async () => {
    const referrer = new Types.ObjectId();
    const refereeId = new Types.ObjectId().toHexString();
    const captured: any = {};
    const pointModel = {
      findOne: jest.fn((filter: any) => {
        captured.filter = filter;
        return { lean: async () => ({ user_id: referrer }) };
      }),
    };

    const result = await resolveReferrerId(pointModel as any, refereeId);

    expect(result).toBe(referrer.toHexString());
    // The referral edge is stored as user_id=referrer, referral_id=referee.
    expect(captured.filter.action).toBe('referral');
    expect(captured.filter.type).toBe('add');
    expect(String(captured.filter.referral_id)).toBe(refereeId);
  });

  it('returns null when the friend was never referred', async () => {
    const pointModel = {
      findOne: jest.fn(() => ({ lean: async () => null })),
    };
    expect(
      await resolveReferrerId(
        pointModel as any,
        new Types.ObjectId().toHexString(),
      ),
    ).toBeNull();
  });
});

describe('resolveReferralBonusPercent', () => {
  it('reads referral_bonus_percent from the FeeRate singleton', async () => {
    const feeRateModel = {
      findOne: jest.fn(() => ({
        lean: async () => ({ referral_bonus_percent: 15 }),
      })),
    };
    expect(await resolveReferralBonusPercent(feeRateModel as any)).toBe(15);
  });

  it('falls back to the default when the singleton or field is missing', async () => {
    const feeRateModel = {
      findOne: jest.fn(() => ({ lean: async () => null })),
    };
    expect(await resolveReferralBonusPercent(feeRateModel as any)).toBe(
      REFERRAL_BONUS_DEFAULT_PERCENT,
    );
  });
});

// The referrer is a second member with their own inbox and their own opt-out;
// they only hear about a bonus that was actually paid.
describe('buildReferralBonusHook notify', () => {
  const REFERRER = new Types.ObjectId();
  const REFEREE = new Types.ObjectId().toHexString();
  const originalFlag = process.env.REFERRAL_BONUS_ENABLED;

  beforeEach(() => {
    process.env.REFERRAL_BONUS_ENABLED = 'true';
  });

  afterEach(() => {
    if (originalFlag === undefined) delete process.env.REFERRAL_BONUS_ENABLED;
    else process.env.REFERRAL_BONUS_ENABLED = originalFlag;
  });

  const deps = (notify?: jest.Mock) => ({
    pointModel: {
      findOne: jest.fn(() => ({ lean: async () => ({ user_id: REFERRER }) })),
    } as never,
    feeRateModel: {
      findOne: jest.fn(() => ({
        lean: async () => ({ referral_bonus_percent: 10 }),
      })),
    } as never,
    referralPayoutModel: { updateOne: jest.fn(async () => ({})) } as never,
    pointService: { addPointsToUser: jest.fn(async () => ({})) },
    notify,
  });

  it('given the bonus is paid > then it notifies the REFERRER with the bonus points', async () => {
    const notify = jest.fn(async () => undefined);
    const hook = buildReferralBonusHook(deps(notify));

    const result = await hook({
      refereeUserId: REFEREE,
      sourceCashbackAmount: 200,
      sourceConversionId: 42,
      sourcePayoutKey: 'legacy:purchase:conversion:42',
    });

    expect(result.status).toBe('paid');
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith({
      userId: REFERRER.toHexString(),
      points: 20,
      idempotencyKey: expect.stringContaining('legacy:purchase:conversion:42'),
    });
  });

  it('given no referrer > then nothing is notified', async () => {
    const notify = jest.fn(async () => undefined);
    const base = deps(notify);
    const hook = buildReferralBonusHook({
      ...base,
      pointModel: {
        findOne: jest.fn(() => ({ lean: async () => null })),
      } as never,
    });

    const result = await hook({
      refereeUserId: REFEREE,
      sourceCashbackAmount: 200,
      sourceConversionId: 42,
      sourcePayoutKey: 'legacy:purchase:conversion:42',
    });

    expect(result.status).toBe('no_referrer');
    expect(notify).not.toHaveBeenCalled();
  });

  it('given notify throws > then the paid result is still returned', async () => {
    const hook = buildReferralBonusHook(
      deps(
        jest.fn(async () => {
          throw new Error('mail exploded');
        }),
      ),
    );

    await expect(
      hook({
        refereeUserId: REFEREE,
        sourceCashbackAmount: 200,
        sourceConversionId: 42,
        sourcePayoutKey: 'legacy:purchase:conversion:42',
      }),
    ).resolves.toMatchObject({ status: 'paid', bonus: 20 });
  });
});

describe('buildReferralBonusHook onAttributed', () => {
  const REFERRER = new Types.ObjectId();
  const REFEREE = new Types.ObjectId().toHexString();
  const originalFlag = process.env.REFERRAL_BONUS_ENABLED;

  beforeEach(() => {
    process.env.REFERRAL_BONUS_ENABLED = 'true';
  });

  afterEach(() => {
    if (originalFlag === undefined) delete process.env.REFERRAL_BONUS_ENABLED;
    else process.env.REFERRAL_BONUS_ENABLED = originalFlag;
  });

  it('given a fresh paid bonus > then it attributes to the referrer only', async () => {
    const onAttributed = jest.fn(
      async (_input: {
        referrerId: string;
        bonus: number;
        idempotencyKey: string;
      }) => undefined,
    );
    const auditRows: unknown[] = [];
    const hook = buildReferralBonusHook({
      pointModel: {
        findOne: jest.fn(() => ({ lean: async () => ({ user_id: REFERRER }) })),
      } as never,
      feeRateModel: {
        findOne: jest.fn(() => ({
          lean: async () => ({ referral_bonus_percent: 10 }),
        })),
      } as never,
      referralPayoutModel: {
        updateOne: jest.fn(async (filter: { idempotency_key: string }) => {
          if (
            auditRows.some(
              (row) =>
                (row as { idempotency_key?: string }).idempotency_key ===
                filter.idempotency_key,
            )
          ) {
            return { upsertedCount: 0, matchedCount: 1 };
          }
          auditRows.push({ idempotency_key: filter.idempotency_key });
          return { upsertedCount: 1, matchedCount: 0 };
        }),
      } as never,
      pointService: { addPointsToUser: jest.fn(async () => ({})) },
      onAttributed,
    });

    await hook({
      refereeUserId: REFEREE,
      sourceCashbackAmount: 200,
      sourceConversionId: 42,
      sourcePayoutKey: 'legacy:purchase:conversion:42',
    });

    expect(onAttributed).toHaveBeenCalledTimes(1);
    expect(onAttributed).toHaveBeenCalledWith({
      referrerId: REFERRER.toHexString(),
      bonus: 20,
      idempotencyKey: expect.stringContaining('legacy:purchase:conversion:42'),
    });
    const payload = onAttributed.mock.calls[0]?.[0];
    expect(JSON.stringify(payload)).not.toContain(REFEREE);
  });

  it('given an idempotent replay > then it does not re-attribute', async () => {
    const onAttributed = jest.fn(async () => undefined);
    const auditRows: unknown[] = [];
    const hook = buildReferralBonusHook({
      pointModel: {
        findOne: jest.fn(() => ({ lean: async () => ({ user_id: REFERRER }) })),
      } as never,
      feeRateModel: {
        findOne: jest.fn(() => ({
          lean: async () => ({ referral_bonus_percent: 10 }),
        })),
      } as never,
      referralPayoutModel: {
        updateOne: jest.fn(async (filter: { idempotency_key: string }) => {
          if (
            auditRows.some(
              (row) =>
                (row as { idempotency_key?: string }).idempotency_key ===
                filter.idempotency_key,
            )
          ) {
            return { upsertedCount: 0, matchedCount: 1 };
          }
          auditRows.push({ idempotency_key: filter.idempotency_key });
          return { upsertedCount: 1, matchedCount: 0 };
        }),
      } as never,
      pointService: { addPointsToUser: jest.fn(async () => ({})) },
      onAttributed,
    });

    const input = {
      refereeUserId: REFEREE,
      sourceCashbackAmount: 200,
      sourceConversionId: 42,
      sourcePayoutKey: 'legacy:purchase:conversion:42',
    };
    await hook(input);
    await hook(input);

    expect(onAttributed).toHaveBeenCalledTimes(1);
  });
});
