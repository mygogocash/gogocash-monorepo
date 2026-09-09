import { Types } from 'mongoose';
import {
  buildReferralBonusHook,
  resolveReferralBonusPercent,
  resolveReferrerId,
} from './referral-bonus-hook';
import { REFERRAL_BONUS_DEFAULT_PERCENT } from './referral-bonus';
import { isSyntheticPayoutConversion } from 'src/withdraw/synthetic-payout-conversion';

describe('resolveReferrerId', () => {
  it('maps the friend to their referrer via the User record', async () => {
    const referrer = new Types.ObjectId();
    const refereeId = new Types.ObjectId().toHexString();
    const captured: any = {};
    const userModel = {
      findById: jest.fn((id: any, projection: any) => {
        captured.id = id;
        captured.projection = projection;
        return { lean: async () => ({ referred_by: referrer.toHexString() }) };
      }),
    };

    const result = await resolveReferrerId(userModel as any, refereeId);

    expect(result).toBe(referrer.toHexString());
    expect(String(captured.id)).toBe(refereeId);
  });

  it('returns null when the friend arrived on their own', async () => {
    const userModel = {
      findById: jest.fn(() => ({ lean: async () => ({ referred_by: null }) })),
    };
    expect(
      await resolveReferrerId(
        userModel as any,
        new Types.ObjectId().toHexString(),
      ),
    ).toBeNull();
  });

  it('returns null when the friend does not exist', async () => {
    const userModel = { findById: jest.fn(() => ({ lean: async () => null })) };
    expect(
      await resolveReferrerId(
        userModel as any,
        new Types.ObjectId().toHexString(),
      ),
    ).toBeNull();
  });

  it('returns null for a blank referred_by rather than an empty referrer id', async () => {
    const userModel = {
      findById: jest.fn(() => ({ lean: async () => ({ referred_by: '   ' }) })),
    };
    expect(
      await resolveReferrerId(
        userModel as any,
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
    userModel: {
      findById: jest.fn(() => ({
        lean: async () => ({ referred_by: REFERRER.toHexString() }),
      })),
    } as never,
    feeRateModel: {
      findOne: jest.fn(() => ({
        lean: async () => ({ referral_bonus_percent: 10 }),
      })),
    } as never,
    referralPayoutModel: {
      updateOne: jest.fn(async () => ({ upsertedCount: 1 })),
      countDocuments: jest.fn(async () => 0),
    } as never,
    conversionModel: { updateOne: jest.fn(async () => ({})) } as never,
    notify,
  });

  it('given the bonus is paid > then it notifies the REFERRER with the bonus points', async () => {
    const notify = jest.fn(async () => undefined);
    const hook = buildReferralBonusHook(deps(notify));

    const result = await hook({
      refereeUserId: REFEREE,
      sourceRawPayout: 200,
      sourceCurrency: 'THB',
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
      userModel: {
        findById: jest.fn(() => ({ lean: async () => null })),
      } as never,
    });

    const result = await hook({
      refereeUserId: REFEREE,
      sourceRawPayout: 200,
      sourceCurrency: 'THB',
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
        sourceRawPayout: 200,
        sourceCurrency: 'THB',
        sourceConversionId: 42,
        sourcePayoutKey: 'legacy:purchase:conversion:42',
      }),
    ).resolves.toMatchObject({ status: 'paid', bonus: 20 });
  });
});

describe('the bonus row records the friend purchase that earned it', () => {
  /*
   * The wallet shows this as the row's only reference. The bonus's own
   * `conversion_id` is a negative deterministic hash — idempotency plumbing that
   * matches nothing a member or an agent can look up — so without this the row
   * has no traceable id at all.
   *
   * It must be a real field, not only the `adv_sub1` string: the conversion
   * schema is strict, so an undeclared field is dropped silently on write and
   * the app would render nothing while every app-side test stayed green.
   */
  const REFERRER = new Types.ObjectId();
  const REFEREE = new Types.ObjectId().toHexString();

  // The whole path is behind the kill switch; without this the hook returns
  // `disabled` and never reaches the conversion write.
  const originalFlag = process.env.REFERRAL_BONUS_ENABLED;
  beforeEach(() => {
    process.env.REFERRAL_BONUS_ENABLED = 'true';
  });
  afterEach(() => {
    if (originalFlag === undefined) delete process.env.REFERRAL_BONUS_ENABLED;
    else process.env.REFERRAL_BONUS_ENABLED = originalFlag;
  });

  const conversionModel = () => ({ updateOne: jest.fn(async () => ({})) });

  const depsWith = (conversions: { updateOne: jest.Mock }) => ({
    userModel: {
      findById: jest.fn(() => ({
        lean: async () => ({ referred_by: REFERRER.toHexString() }),
      })),
    } as never,
    feeRateModel: {
      findOne: jest.fn(() => ({
        lean: async () => ({ referral_bonus_percent: 10 }),
      })),
    } as never,
    referralPayoutModel: {
      updateOne: jest.fn(async () => ({ upsertedCount: 1 })),
      countDocuments: jest.fn(async () => 0),
    } as never,
    conversionModel: conversions as never,
  });

  it('writes the source conversion id as a number the wallet can render', async () => {
    const conversions = conversionModel();
    const hook = buildReferralBonusHook(depsWith(conversions));

    await hook({
      refereeUserId: REFEREE,
      sourceRawPayout: 100,
      sourceCurrency: 'THB',
      sourceConversionId: 771733281,
      sourcePayoutKey: 'legacy:purchase:conversion:771733281',
    });

    const [, update] = conversions.updateOne.mock.calls[0] as unknown as [
      unknown,
      { $setOnInsert: Record<string, unknown> },
    ];
    expect(update.$setOnInsert.referral_bonus_source_conversion_id).toBe(
      771733281,
    );
  });

  it('keeps the older adv_sub1 form so rows already written still resolve', async () => {
    const conversions = conversionModel();
    const hook = buildReferralBonusHook(depsWith(conversions));

    await hook({
      refereeUserId: REFEREE,
      sourceRawPayout: 100,
      sourceCurrency: 'THB',
      sourceConversionId: 771733281,
      sourcePayoutKey: 'legacy:purchase:conversion:771733281',
    });

    const [, update] = conversions.updateOne.mock.calls[0] as unknown as [
      unknown,
      { $setOnInsert: Record<string, unknown> },
    ];
    expect(update.$setOnInsert.adv_sub1).toBe(
      'referral_bonus:source_conversion:771733281',
    );
  });

  it('never writes the friend identity onto the row', async () => {
    // A transaction id is fine to show. A user id is not — see the masking rule
    // the invited-friends list already enforces.
    const conversions = conversionModel();
    const hook = buildReferralBonusHook(depsWith(conversions));

    await hook({
      refereeUserId: REFEREE,
      sourceRawPayout: 100,
      sourceCurrency: 'THB',
      sourceConversionId: 771733281,
      sourcePayoutKey: 'legacy:purchase:conversion:771733281',
    });

    const [, update] = conversions.updateOne.mock.calls[0] as unknown as [
      unknown,
      { $setOnInsert: Record<string, unknown> },
    ];
    expect(JSON.stringify(update.$setOnInsert)).not.toContain(REFEREE);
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
      userModel: {
        findById: jest.fn(() => ({
          lean: async () => ({ referred_by: REFERRER.toHexString() }),
        })),
      } as never,
      feeRateModel: {
        findOne: jest.fn(() => ({
          lean: async () => ({ referral_bonus_percent: 10 }),
        })),
      } as never,
      referralPayoutModel: {
        countDocuments: jest.fn(async () => 0),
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
      conversionModel: { updateOne: jest.fn(async () => ({})) } as never,
      onAttributed,
    });

    await hook({
      refereeUserId: REFEREE,
      sourceRawPayout: 200,
      sourceCurrency: 'THB',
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
      userModel: {
        findById: jest.fn(() => ({
          lean: async () => ({ referred_by: REFERRER.toHexString() }),
        })),
      } as never,
      feeRateModel: {
        findOne: jest.fn(() => ({
          lean: async () => ({ referral_bonus_percent: 10 }),
        })),
      } as never,
      referralPayoutModel: {
        countDocuments: jest.fn(async () => 0),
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
      conversionModel: { updateOne: jest.fn(async () => ({})) } as never,
      onAttributed,
    });

    const input = {
      refereeUserId: REFEREE,
      sourceRawPayout: 200,
      sourceCurrency: 'THB',
      sourceConversionId: 42,
      sourcePayoutKey: 'legacy:purchase:conversion:42',
    };
    await hook(input);
    await hook(input);

    expect(onAttributed).toHaveBeenCalledTimes(1);
  });
});

describe('the referral bonus stops at one link (#2352)', () => {
  const A = new Types.ObjectId(); // invited B
  const B = new Types.ObjectId(); // invited C
  const C = new Types.ObjectId(); // shops

  const originalFlag = process.env.REFERRAL_BONUS_ENABLED;
  beforeEach(() => {
    process.env.REFERRAL_BONUS_ENABLED = 'true';
  });
  afterEach(() => {
    if (originalFlag === undefined) delete process.env.REFERRAL_BONUS_ENABLED;
    else process.env.REFERRAL_BONUS_ENABLED = originalFlag;
  });

  /** A -> B -> C. Nobody has an inviter above A. */
  const chain: Record<string, string | null> = {
    [C.toHexString()]: B.toHexString(),
    [B.toHexString()]: A.toHexString(),
    [A.toHexString()]: null,
  };

  const chainDeps = () => {
    const lookedUp: string[] = [];
    const minted: Array<Record<string, unknown>> = [];
    return {
      lookedUp,
      minted,
      deps: {
        userModel: {
          findById: jest.fn((id: unknown) => {
            lookedUp.push(String(id));
            return {
              lean: async () => ({ referred_by: chain[String(id)] ?? null }),
            };
          }),
        } as never,
        feeRateModel: {
          findOne: jest.fn(() => ({
            lean: async () => ({ referral_bonus_percent: 10 }),
          })),
        } as never,
        referralPayoutModel: {
          updateOne: jest.fn(async () => ({ upsertedCount: 1 })),
          countDocuments: jest.fn(async () => 0),
        } as never,
        conversionModel: {
          updateOne: jest.fn(async (_filter: unknown, update: any) => {
            minted.push(update.$setOnInsert);
            return {};
          }),
        } as never,
      },
    };
  };

  it('given C shops > B is paid, and nothing reaches A', async () => {
    const { deps, minted, lookedUp } = chainDeps();
    const hook = buildReferralBonusHook(deps);

    await hook({
      refereeUserId: C.toHexString(),
      sourceRawPayout: 100,
      sourceCurrency: 'THB',
      sourceConversionId: 900,
      sourcePayoutKey: 'legacy:purchase:conversion:900',
    });

    expect(minted).toHaveLength(1);
    expect(String(minted[0].user_id)).toBe(B.toHexString());
    // The chain is walked exactly one link. Asking B who invited THEM is what
    // would turn this into a pyramid, so it must never happen.
    expect(lookedUp).toEqual([C.toHexString()]);
    expect(lookedUp).not.toContain(B.toHexString());
  });

  it('the row it mints can never be read as a purchase', async () => {
    const { deps, minted } = chainDeps();
    const hook = buildReferralBonusHook(deps);

    await hook({
      refereeUserId: C.toHexString(),
      sourceRawPayout: 100,
      sourceCurrency: 'THB',
      sourceConversionId: 900,
      sourcePayoutKey: 'legacy:purchase:conversion:900',
    });

    // B's bonus is a payout, not shopping. Without this, B's bonus would be
    // reprocessed as a purchase by B and pay A after all — the pyramid arriving
    // by the back door rather than through the lookup.
    expect(isSyntheticPayoutConversion(minted[0])).toBe(true);
    // And it carries none of the marks the purchase pipeline requires.
    expect(minted[0].legacy_point_reconciliation_status).toBeUndefined();
    expect(minted[0].legacy_point_payout_key).toBeUndefined();
  });
});
