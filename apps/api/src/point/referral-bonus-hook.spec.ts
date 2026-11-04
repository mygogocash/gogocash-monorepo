import { Types } from 'mongoose';
import {
  buildReferralBonusHook,
  resolveReferralBonusPercent,
  resolveReferee,
  friendNetCashbackFrom,
} from './referral-bonus-hook';
import { REFERRAL_BONUS_DEFAULT_PERCENT } from './referral-bonus';
import { REFERRAL_REWARD_DEFAULTS } from './referral-reward-settings';
import { isSyntheticPayoutConversion } from 'src/withdraw/synthetic-payout-conversion';
import { OfferMaxCapIndexMissingError } from 'src/withdraw/conversion-offer-identity.util';
import type { ReferralBonusResult } from './referral-bonus-writer';
import {
  cappedConversionNet,
  effectiveMaxCap,
  resolveMaxCapEnforceFrom,
} from 'src/withdraw/withdraw-conversion-cap';

/*
 * #3484 S2a. Every test that depends on a bonus's mint time pins the clock to a
 * day before the partner-paid cut-over, so its answer does not change with the
 * real date. The cut-over is `2026-10-28T00:00:00+07:00`.
 */
const BEFORE_CUTOVER = new Date('2026-10-27T12:00:00+07:00');

describe('resolveReferee', () => {
  it('maps the friend to their referrer via the User record', async () => {
    const referrer = new Types.ObjectId();
    const refereeId = new Types.ObjectId().toHexString();
    const captured: any = {};
    const userModel = {
      findById: jest.fn((id: any, projection: any) => {
        // The first read is the friend's; the referrer's own row is read
        // after it, for the merge pointer (#4336 slice C).
        captured.id ??= id;
        captured.projection ??= projection;
        return { lean: async () => ({ referred_by: referrer.toHexString() }) };
      }),
    };

    const result = await resolveReferee(userModel as any, refereeId);

    expect(result.referrerId).toBe(referrer.toHexString());
    expect(String(captured.id)).toBe(refereeId);
    // One read answers both questions the engine has about the friend: who
    // invited them, and when they joined.
    expect(String(captured.projection)).toContain('createdAt');
  });

  it('reports when the friend joined, which is what places them in a bonus period', async () => {
    const joined = new Date('2026-11-03T00:00:00.000Z');
    const userModel = {
      findById: jest.fn(() => ({
        lean: async () => ({ referred_by: 'x', createdAt: joined }),
      })),
    };

    const result = await resolveReferee(
      userModel as any,
      new Types.ObjectId().toHexString(),
    );

    expect(result.joinedAt).toEqual(joined);
  });

  it('returns null when the friend arrived on their own', async () => {
    const userModel = {
      findById: jest.fn(() => ({ lean: async () => ({ referred_by: null }) })),
    };
    expect(
      (
        await resolveReferee(
          userModel as any,
          new Types.ObjectId().toHexString(),
        )
      ).referrerId,
    ).toBeNull();
  });

  it('returns null when the friend does not exist', async () => {
    const userModel = { findById: jest.fn(() => ({ lean: async () => null })) };
    expect(
      (
        await resolveReferee(
          userModel as any,
          new Types.ObjectId().toHexString(),
        )
      ).referrerId,
    ).toBeNull();
  });

  it('returns null for a blank referred_by rather than an empty referrer id', async () => {
    const userModel = {
      findById: jest.fn(() => ({ lean: async () => ({ referred_by: '   ' }) })),
    };
    expect(
      (
        await resolveReferee(
          userModel as any,
          new Types.ObjectId().toHexString(),
        )
      ).referrerId,
    ).toBeNull();
  });

  /*
   * #3101 — the Referral bonus switch as it stood on the day this friend
   * signed up, copied onto their account. Read in the same single lookup.
   */
  it('reads the friend sign-up bonus stamp in the same lookup', async () => {
    const captured: any = {};
    const userModel = {
      findById: jest.fn((_id: any, projection: any) => {
        captured.projection = projection;
        return {
          lean: async () => ({
            referred_by: 'x',
            referral_bonus_eligible: true,
          }),
        };
      }),
    };

    const result = await resolveReferee(
      userModel as any,
      new Types.ObjectId().toHexString(),
    );

    expect(result.bonusStamp).toBe(true);
    expect(String(captured.projection)).toContain('referral_bonus_eligible');
    expect(userModel.findById).toHaveBeenCalledTimes(1);
  });

  /*
   * Only the two booleans are answers. Anything else, most of all a missing
   * stamp on an account created before stamps existed, is UNKNOWN: the
   * purchase waits for the backfill rather than being written off.
   */
  it.each([
    [true, true],
    [false, false],
    [undefined, null],
    [null, null],
    ['true', null],
    [1, null],
  ])('reads a stamp of %p as %p', async (stamp, expected) => {
    const userModel = {
      findById: jest.fn(() => ({
        lean: async () => ({
          referred_by: 'x',
          referral_bonus_eligible: stamp,
        }),
      })),
    };
    expect(
      (
        await resolveReferee(
          userModel as any,
          new Types.ObjectId().toHexString(),
        )
      ).bonusStamp,
    ).toBe(expected);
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
    // Retired by #3101. Held at 'false' to prove payouts no longer read it.
    process.env.REFERRAL_BONUS_ENABLED = 'false';
    // Minted before the #3484 cut-over, so the bonus is announced at mint.
    jest.useFakeTimers().setSystemTime(BEFORE_CUTOVER);
  });

  afterEach(() => {
    jest.useRealTimers();
    if (originalFlag === undefined) delete process.env.REFERRAL_BONUS_ENABLED;
    else process.env.REFERRAL_BONUS_ENABLED = originalFlag;
  });

  const deps = (notify?: jest.Mock) => ({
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
    referralPayoutModel: {
      updateOne: jest.fn(async () => ({ upsertedCount: 1 })),
      countDocuments: jest.fn(async () => 0),
    } as never,
    conversionModel: { updateOne: jest.fn(async () => ({})) } as never,
    notify,
  });

  it('given the bonus is paid > then it notifies the REFERRER with the cash credited', async () => {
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
      // Cash into the inviter's withdrawable wallet, with the currency it was
      // credited in — not points (#2588).
      amount: 20,
      currency: 'THB',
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

  // The whole path is behind the friend's sign-up stamp (#3101); without it
  // the hook settles `ineligible` and never reaches the conversion write.
  const originalFlag = process.env.REFERRAL_BONUS_ENABLED;
  beforeEach(() => {
    // Retired by #3101. Held at 'false' to prove payouts no longer read it.
    process.env.REFERRAL_BONUS_ENABLED = 'false';
  });
  afterEach(() => {
    if (originalFlag === undefined) delete process.env.REFERRAL_BONUS_ENABLED;
    else process.env.REFERRAL_BONUS_ENABLED = originalFlag;
  });

  const conversionModel = () => ({ updateOne: jest.fn(async () => ({})) });

  const depsWith = (conversions: { updateOne: jest.Mock }) => ({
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

  it('pays at the rate pinned to the purchase, not tonight\u2019s rate', async () => {
    /*
     * The inviter earns a % of what their friend earned. That % is a referral
     * rate an operator edits from the admin screen, and editing it must not
     * reach backwards into a bonus already earned — so the payout writer pins
     * the rate in force when the purchase completed and hands it back here.
     *
     * The fee singleton below says 10%. The purchase was earned at 15%. A
     * retry eight nights later still owes 15%.
     */
    const conversions = conversionModel();
    const hook = buildReferralBonusHook(depsWith(conversions));

    await hook({
      refereeUserId: REFEREE,
      sourceRawPayout: 100,
      sourceCurrency: 'THB',
      sourceConversionId: 771733281,
      sourcePayoutKey: 'legacy:purchase:conversion:771733281',
      percentOverride: 15,
    });

    const [, update] = conversions.updateOne.mock.calls[0] as unknown as [
      unknown,
      { $setOnInsert: Record<string, unknown> },
    ];
    expect(update.$setOnInsert.payout).toBe(15);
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
    // Retired by #3101. Held at 'false' to prove payouts no longer read it.
    process.env.REFERRAL_BONUS_ENABLED = 'false';
    // Minted before the #3484 cut-over, so the bonus is attributed at mint.
    jest.useFakeTimers().setSystemTime(BEFORE_CUTOVER);
  });

  afterEach(() => {
    jest.useRealTimers();
    if (originalFlag === undefined) delete process.env.REFERRAL_BONUS_ENABLED;
    else process.env.REFERRAL_BONUS_ENABLED = originalFlag;
  });

  it('given a fresh paid bonus > then it attributes to the referrer only', async () => {
    const onAttributed = jest.fn(
      async (_input: {
        referrerId: string;
        bonus: number;
        currency: string;
        idempotencyKey: string;
      }) => undefined,
    );
    const auditRows: unknown[] = [];
    const hook = buildReferralBonusHook({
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
      // The currency travels with the amount (#2610). A figure with no currency
      // is a number nobody can add up, and analytics is the only place this
      // programme's spend can be observed.
      currency: 'THB',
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

/*
 * #3484 S2a, L4. The analytics event for a paid bonus is emitted at mint only for
 * a bonus minted approved. A bonus minted pending is attributed when it is
 * promoted (`referral-bonus-settle.ts`), so the event never counts a bonus that
 * is not yet withdrawable.
 */
describe('buildReferralBonusHook > analytics at the cut-over (#3484 S2a)', () => {
  const REFERRER = new Types.ObjectId();
  const REFEREE = new Types.ObjectId().toHexString();
  const payInput = {
    refereeUserId: REFEREE,
    sourceRawPayout: 200,
    sourceCurrency: 'THB',
    sourceConversionId: 42,
    sourcePayoutKey: 'legacy:purchase:conversion:42',
  };

  afterEach(() => jest.useRealTimers());

  function harness(onAttributed: jest.Mock) {
    const auditRows: unknown[] = [];
    return buildReferralBonusHook({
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
  }

  it('given a bonus minted at the cut-over > then it is not attributed at mint, because it is not yet withdrawable', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-10-28T00:00:00+07:00'));
    const onAttributed = jest.fn(async () => undefined);
    const hook = harness(onAttributed);

    await expect(hook(payInput)).resolves.toMatchObject({ status: 'paid' });

    expect(onAttributed).not.toHaveBeenCalled();
  });

  it('given a bonus minted one millisecond before the cut-over > then it is attributed at mint, as before', async () => {
    jest
      .useFakeTimers()
      .setSystemTime(new Date('2026-10-27T23:59:59.999+07:00'));
    const onAttributed = jest.fn(async () => undefined);
    const hook = harness(onAttributed);

    await hook(payInput);

    expect(onAttributed).toHaveBeenCalledTimes(1);
    expect(onAttributed).toHaveBeenCalledWith(
      expect.objectContaining({
        referrerId: REFERRER.toHexString(),
        bonus: 20,
        currency: 'THB',
      }),
    );
  });
});

describe('the referral bonus stops at one link (#2352)', () => {
  const A = new Types.ObjectId(); // invited B
  const B = new Types.ObjectId(); // invited C
  const C = new Types.ObjectId(); // shops

  const originalFlag = process.env.REFERRAL_BONUS_ENABLED;
  beforeEach(() => {
    // Retired by #3101. Held at 'false' to prove payouts no longer read it.
    process.env.REFERRAL_BONUS_ENABLED = 'false';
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
    const projections: Array<[string, string]> = [];
    const minted: Array<Record<string, unknown>> = [];
    return {
      lookedUp,
      projections,
      minted,
      deps: {
        userModel: {
          findById: jest.fn((id: unknown, projection?: unknown) => {
            projections.push([String(id), String(projection ?? '')]);
            // #4336 slice C: the referrer's own row is read for its merge
            // pointer only. That is not a step up the referral chain, so it
            // is not counted as one here; reading B's inviter would be.
            if (!String(projection ?? '').includes('referred_by')) {
              return { lean: async () => ({ _id: id }) };
            }
            lookedUp.push(String(id));
            return {
              lean: async () => ({
                referred_by: chain[String(id)] ?? null,
                referral_bonus_eligible: true,
              }),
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
    const { deps, minted, lookedUp, projections } = chainDeps();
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
    // #4336 slice C: B's row is read for its merge pointer, never its inviter.
    const readsOfB = projections.filter(([id]) => id === B.toHexString());
    expect(readsOfB).toEqual([[B.toHexString(), '_id merged_into_user_id']]);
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

/**
 * MONEY (R0). The inviter's cut is a share of what the friend ACTUALLY
 * RECEIVES, not of the brand's raw payout.
 *
 * The rule changed on 2026-09-10 so the promise on the referral screen could be
 * worded honestly: raw payout is a figure no member ever sees, and against the
 * amount a friend paid the old bonus was `percent x the brand's own rate` — a
 * different number at every store, so no single figure could be printed.
 *
 * "What the friend actually receives" is not a second opinion about the money:
 * it is the wallet's own number, fee first and then Max cap, cutoff and all.
 * These tests import that formula and compare against it, so a change to the
 * wallet's arithmetic breaks the bonus here rather than silently drifting from
 * the number the friend can see on their screen.
 */
describe('the bonus is a share of what the friend actually receives', () => {
  const originalFlag = process.env.REFERRAL_BONUS_ENABLED;
  beforeEach(() => {
    // Retired by #3101. Held at 'false' to prove payouts no longer read it.
    process.env.REFERRAL_BONUS_ENABLED = 'false';
  });
  afterEach(() => {
    if (originalFlag === undefined) delete process.env.REFERRAL_BONUS_ENABLED;
    else process.env.REFERRAL_BONUS_ENABLED = originalFlag;
  });

  const REFERRER = new Types.ObjectId();
  const REFEREE = new Types.ObjectId().toHexString();

  /** After the Max cap disclosure cutoff, so the cap is live. */
  const CAPPED_ERA = new Date('2026-09-01T00:00:00.000Z');
  /** Before it — those rows never disclosed a cap, so they are grandfathered. */
  const GRANDFATHERED = new Date('2026-07-01T00:00:00.000Z');

  const deps = (fee: Record<string, unknown>) => ({
    userModel: {
      findById: jest.fn(() => ({
        lean: async () => ({
          referred_by: REFERRER.toHexString(),
          referral_bonus_eligible: true,
        }),
      })),
    } as never,
    feeRateModel: {
      findOne: jest.fn(() => ({ lean: async () => fee })),
    } as never,
    referralPayoutModel: {
      updateOne: jest.fn(async () => ({ upsertedCount: 1 })),
      countDocuments: jest.fn(async () => 0),
    } as never,
    conversionModel: { updateOne: jest.fn(async () => ({})) } as never,
  });

  /**
   * The result is a union and only the paid arm carries an amount, so an
   * unpaid outcome must fail here rather than read as a missing bonus.
   */
  const paidBonus = (result: ReferralBonusResult): number => {
    if (result.status !== 'paid') {
      throw new Error(`expected a paid bonus, got ${result.status}`);
    }
    return result.bonus;
  };

  const pay = (
    fee: Record<string, unknown>,
    over: Record<string, unknown> = {},
  ) =>
    buildReferralBonusHook(deps(fee))({
      refereeUserId: REFEREE,
      sourceRawPayout: 200,
      sourceCurrency: 'THB',
      sourceConversionId: 42,
      sourcePayoutKey: 'legacy:purchase:conversion:42',
      sourceDatetimeConversion: CAPPED_ERA,
      ...over,
    } as never);

  it('#3106 > pays on the purchase saved terms, cut, without asking for the live cap', async () => {
    // Saved terms: 30% fee, no cap. Live: 40% and a 10 cap, which would make
    // the friend's line 10. The friend is paid cut(50.935 x 0.7) = 35.65 and
    // the inviter 15% of that: 5.3475 → 5.34.
    const sourceMaxCap = jest.fn(() => {
      throw new Error('the live cap must not be read for saved terms');
    });
    const result = await pay(
      { referral_bonus_percent: 15, system: 40, max_cap: 10 },
      {
        sourceRawPayout: 50.935,
        sourceMaxCap,
        sourcePurchaseTerms: { terms_fee_percent: 30 },
      },
    );
    expect(paidBonus(result)).toBe(5.34);
    expect(sourceMaxCap).not.toHaveBeenCalled();
  });

  it('#3106 > keeps the live terms for a purchase stored before saved terms existed', async () => {
    const result = await pay(
      { referral_bonus_percent: 15, system: 40, max_cap: 10 },
      { sourcePurchaseTerms: undefined },
    );
    // 200 x 0.6 = 120, capped at 10; 15% of 10 = 1.5.
    expect(paidBonus(result)).toBe(1.5);
  });

  it('pays on the cashback left after our fee, not on the brand payout', async () => {
    // 200 raw, 30% fee -> the friend receives 140. 15% of that is 21.
    // 15% of the raw 200 would be 30 — the number this rule replaces.
    const result = await pay({ referral_bonus_percent: 15, system: 30 });
    expect(result.status).toBe('paid');
    expect(paidBonus(result)).toBe(21);
  });

  it('shrinks with the friend when Max cap takes the rest of their cashback', async () => {
    /*
     * The case that makes this rule cost real money. Capped at 50, the friend
     * receives 50 instead of 140, so the inviter gets 15% of 50. Paying on raw
     * here would hand the inviter 30 out of a 50 payout we collected a fee on.
     */
    const result = await pay({
      referral_bonus_percent: 15,
      system: 30,
      max_cap: 50,
    });
    expect(paidBonus(result)).toBe(7.5); // 15% of 50, to the satang
  });

  it('ignores a cap the friend was never shown, exactly as the wallet does', async () => {
    // Purchased before the disclosure cutoff: the wallet pays them the full 140,
    // so the inviter's share is of 140 — not of a cap that row never had.
    const result = await pay(
      { referral_bonus_percent: 15, system: 30, max_cap: 50 },
      { sourceDatetimeConversion: GRANDFATHERED },
    );
    expect(paidBonus(result)).toBe(21);
  });

  it('caps an undated purchase by when it was first stored, exactly as the wallet does (SEC-9)', async () => {
    const fee = { referral_bonus_percent: 15, system: 30, max_cap: 50 };
    // Stored after the cutoff: the wallet caps the friend at 50 -> 7.5.
    const storedAfter = await pay(fee, {
      sourceDatetimeConversion: undefined,
      sourceFirstStoredAt: CAPPED_ERA,
    });
    expect(paidBonus(storedAfter)).toBe(7.5);
    // Stored before it: the wallet pays the full 140 -> 21.
    const storedBefore = await pay(fee, {
      sourceDatetimeConversion: undefined,
      sourceFirstStoredAt: GRANDFATHERED,
    });
    expect(paidBonus(storedBefore)).toBe(21);
  });

  it("prefers the offer's own cap over the fee-wide one, as the wallet does", async () => {
    // sourceMaxCap is the offer's; 100 caps the 140 down to 100 -> 15 of that.
    const result = await pay(
      { referral_bonus_percent: 15, system: 30, max_cap: 50 },
      { sourceMaxCap: () => 100 },
    );
    expect(paidBonus(result)).toBe(15);
  });

  it("given the offer's cap is 0 > then the cap is Off, the friend's net is the global limit's 140 and the bonus is 21 (#2837 / D1)", async () => {
    // #2837 / D1: a shop cap of 0 is Off, so the fee-wide 1000 limit applies to
    // the 140 net (200 x 70%), and the inviter gets 15% of it.
    const result = await pay(
      { referral_bonus_percent: 15, system: 30, max_cap: 1000 },
      { sourceMaxCap: () => 0 },
    );
    expect(paidBonus(result)).toBe(21);
  });

  it('#2837 / D1 > friendNetCashbackFrom: a stored cap of 0 pays the global limit', () => {
    expect(
      friendNetCashbackFrom(
        { system: 30, max_cap: 100 },
        {
          sourceRawPayout: 2000,
          sourcePurchaseTerms: { terms_fee_percent: 30, terms_max_cap: 0 },
        },
      ),
    ).toBe(100);
  });

  describe('#3106 lock at Confirmed', () => {
    const previous = process.env.CASHBACK_LOCK_ENABLED;
    afterEach(() => {
      if (previous === undefined) delete process.env.CASHBACK_LOCK_ENABLED;
      else process.env.CASHBACK_LOCK_ENABLED = previous;
    });
    const lockedPurchase = {
      sourceRawPayout: 30,
      sourcePurchaseTerms: { terms_fee_percent: 30, locked_cashback: 28 },
    };

    it('#3106 lock > friendNetCashbackFrom: a locked purchase is valued at the locked cashback while the switch is on', () => {
      process.env.CASHBACK_LOCK_ENABLED = '1';
      expect(
        friendNetCashbackFrom({ system: 40, max_cap: 1000 }, lockedPurchase),
      ).toBe(28);
    });

    it('#3106 lock > friendNetCashbackFrom: with the switch off the saved terms price the partner amount, as before', () => {
      delete process.env.CASHBACK_LOCK_ENABLED;
      expect(
        friendNetCashbackFrom({ system: 40, max_cap: 1000 }, lockedPurchase),
      ).toBe(21);
    });
  });

  it('#2837 / D1 > reads the fee singleton once for a stored cap that is Off, and never for a stored cap above 0', async () => {
    // Global limit 100: the Off row's friend net is 100 (1400 after the fee,
    // capped), so its bonus is 15. Uncapped it would be 210.
    const feeRead = jest.fn(() => ({
      lean: async () => ({
        referral_bonus_percent: 15,
        system: 30,
        max_cap: 100,
      }),
    }));
    const base = deps({
      referral_bonus_percent: 15,
      system: 30,
      max_cap: 100,
    });
    const input = {
      refereeUserId: REFEREE,
      sourceRawPayout: 2000,
      sourceCurrency: 'THB',
      sourceConversionId: 42,
      sourcePayoutKey: 'legacy:purchase:conversion:42',
      sourceDatetimeConversion: CAPPED_ERA,
      percentOverride: 15,
    };
    const hook = (sourcePurchaseTerms: Record<string, unknown>) =>
      buildReferralBonusHook({
        ...base,
        feeRateModel: { findOne: feeRead } as never,
      })({ ...input, sourcePurchaseTerms } as never);

    // The Off row reads the fee once and pays on the capped net: 15, not 210.
    const offResult = await hook({ terms_fee_percent: 30, terms_max_cap: 0 });
    expect(feeRead).toHaveBeenCalledTimes(1);
    expect(paidBonus(offResult)).toBe(15);

    feeRead.mockClear();
    // A stored cap above 0 reads no fee: min(1400, 80) = 80, bonus 12.
    const capResult = await hook({ terms_fee_percent: 30, terms_max_cap: 80 });
    expect(feeRead).not.toHaveBeenCalled();
    expect(paidBonus(capResult)).toBe(12);
  });

  it('matches the wallet formula itself, not a copy of its answer', async () => {
    /*
     * The guard that survives a change to the cap rules. If cappedConversionNet
     * or effectiveMaxCap is ever rewritten, this fails here instead of quietly
     * paying inviters a share of a number their friend no longer receives.
     */
    const fee = { referral_bonus_percent: 15, system: 22.5, max_cap: 90 };
    const walletNet = cappedConversionNet(
      200,
      22.5,
      effectiveMaxCap({
        datetimeConversion: CAPPED_ERA,
        cutoff: resolveMaxCapEnforceFrom(process.env.MAX_CAP_ENFORCE_FROM),
        offerMaxCap: null,
        feeMaxCap: 90,
      }),
    );
    const result = await pay(fee);
    expect(paidBonus(result)).toBe(Math.round(walletNet * 15) / 100);
  });

  it('treats a fresh database with no fee row as taking nothing', async () => {
    // No singleton yet: no fee, no cap, so the friend receives the whole payout.
    const result = await pay({});
    expect(paidBonus(result)).toBe(
      Math.floor((200 * REFERRAL_BONUS_DEFAULT_PERCENT) / 100),
    );
  });

  it('records the cashback it paid on, so a payout can be re-checked later', async () => {
    const d = deps({ referral_bonus_percent: 15, system: 30 });
    await buildReferralBonusHook(d)({
      refereeUserId: REFEREE,
      sourceRawPayout: 200,
      sourceCurrency: 'THB',
      sourceConversionId: 42,
      sourcePayoutKey: 'legacy:purchase:conversion:42',
      sourceDatetimeConversion: CAPPED_ERA,
    } as never);
    const audit = (d.referralPayoutModel as never as { updateOne: jest.Mock })
      .updateOne.mock.calls[0][1];
    expect(audit.$setOnInsert.source_net_cashback).toBe(140);
  });
});

/**
 * The emergency hold (#2598, kept by #3101 as the "pay later" button).
 *
 * It holds every payment without settling any, so a held purchase stays owed
 * and is paid once the hold is released. It is the only stored setting that
 * stops a payout for a friend who qualified at sign-up.
 */
describe('the operator can stop referral payouts without a deploy', () => {
  const REFERRER = new Types.ObjectId();
  const REFEREE = new Types.ObjectId().toHexString();
  const originalFlag = process.env.REFERRAL_BONUS_ENABLED;

  beforeEach(() => {
    // Retired by #3101. Held at 'false' to prove payouts no longer read it.
    process.env.REFERRAL_BONUS_ENABLED = 'false';
  });
  afterEach(() => {
    if (originalFlag === undefined) delete process.env.REFERRAL_BONUS_ENABLED;
    else process.env.REFERRAL_BONUS_ENABLED = originalFlag;
  });

  const deps = (paused: boolean) => ({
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
    referralPayoutModel: {
      updateOne: jest.fn(async () => ({ upsertedCount: 1 })),
      countDocuments: jest.fn(async () => 0),
    } as never,
    conversionModel: { updateOne: jest.fn(async () => ({})) } as never,
    rewardSettings: async () => ({
      ...REFERRAL_REWARD_DEFAULTS,
      referral_bonus_paused: paused,
    }),
  });

  const purchase = {
    refereeUserId: REFEREE,
    sourceRawPayout: 200,
    sourceCurrency: 'THB',
    sourceConversionId: 42,
    sourcePayoutKey: 'legacy:purchase:conversion:42',
  };

  it('given the brake is on > then the friend purchase pays nothing and stays owed', async () => {
    // 'disabled' is the one answer the writer and the sweep keep pending.
    const result = await buildReferralBonusHook(deps(true))(purchase);

    expect(result).toEqual({ status: 'disabled' });
  });

  it('given the brake is off > then payouts run exactly as before', async () => {
    const result = await buildReferralBonusHook(deps(false))(purchase);

    expect(result.status).toBe('paid');
  });
});

/**
 * Who earns is decided on the day the friend creates their account (#3101).
 *
 * The admin Referral bonus switch is copied onto every new account as
 * `referral_bonus_eligible`, and every payout is decided from that copy, never
 * from the live switch or from `REFERRAL_BONUS_ENABLED`:
 *
 *  - case 1: a friend who signed up while the bonus was on keeps earning their
 *    inviter a bonus after the switch is turned off;
 *  - case 2: a friend who signed up while it was off never does, even after it
 *    is turned on again.
 */
describe('buildReferralBonusHook > who earns is decided at sign-up (#3101)', () => {
  const REFERRER = new Types.ObjectId();
  const REFEREE = new Types.ObjectId().toHexString();
  const originalFlag = process.env.REFERRAL_BONUS_ENABLED;

  afterEach(() => {
    if (originalFlag === undefined) delete process.env.REFERRAL_BONUS_ENABLED;
    else process.env.REFERRAL_BONUS_ENABLED = originalFlag;
  });

  function harness(friend: Record<string, unknown>, liveSwitch: boolean) {
    const conversionModel = { updateOne: jest.fn(async () => ({})) };
    const referralPayoutModel = {
      updateOne: jest.fn(async () => ({ upsertedCount: 1 })),
      countDocuments: jest.fn(async () => 0),
    };
    const feeRateModel = {
      findOne: jest.fn(() => ({
        lean: async () => ({ referral_bonus_percent: 10 }),
      })),
    };
    const hook = buildReferralBonusHook({
      userModel: {
        findById: jest.fn(() => ({ lean: async () => friend })),
      } as never,
      feeRateModel: feeRateModel as never,
      referralPayoutModel: referralPayoutModel as never,
      conversionModel: conversionModel as never,
      rewardSettings: async () => ({
        ...REFERRAL_REWARD_DEFAULTS,
        referral_bonus_enabled: liveSwitch,
      }),
    });
    return { hook, conversionModel, referralPayoutModel, feeRateModel };
  }

  const purchase = (sourceMaxCap?: () => number | null) => ({
    refereeUserId: REFEREE,
    sourceRawPayout: 200,
    sourceCurrency: 'THB',
    sourceConversionId: 42,
    sourcePayoutKey: 'legacy:purchase:conversion:42',
    ...(sourceMaxCap ? { sourceMaxCap } : {}),
  });

  it('case 1: stamped eligible, switch since turned off > the inviter is still paid', async () => {
    const { hook, conversionModel } = harness(
      { referred_by: REFERRER.toHexString(), referral_bonus_eligible: true },
      false,
    );

    const result = await hook(purchase());

    expect(result).toMatchObject({
      status: 'paid',
      referrerId: REFERRER.toHexString(),
    });
    expect(conversionModel.updateOne).toHaveBeenCalledTimes(1);
  });

  it('case 2: stamped not eligible, switch since turned on > settles ineligible and credits nobody', async () => {
    const cap = jest.fn((): number | null => 0);
    const { hook, conversionModel, referralPayoutModel, feeRateModel } =
      harness(
        { referred_by: REFERRER.toHexString(), referral_bonus_eligible: false },
        true,
      );

    await expect(hook(purchase(cap))).resolves.toEqual({
      status: 'ineligible',
    });
    // Nothing about the purchase is worked out for a friend who cannot pay,
    // so a cap that would fail closed cannot spend a retry on them.
    expect(cap).not.toHaveBeenCalled();
    expect(feeRateModel.findOne).not.toHaveBeenCalled();
    expect(conversionModel.updateOne).not.toHaveBeenCalled();
    expect(referralPayoutModel.updateOne).not.toHaveBeenCalled();
  });

  /*
   * A missing stamp is UNKNOWN, not "off" (coordinator decision on #3101):
   * accounts created before stamps existed must not have their owed bonus
   * written off by a deploy. The purchase waits exactly as a held one does —
   * no settlement, no payout, no attempt spent — until the backfill stamps
   * the account.
   */
  it.each([
    ['missing', {}],
    ['null', { referral_bonus_eligible: null }],
    ['not a boolean', { referral_bonus_eligible: 'true' }],
  ])(
    'given the stamp is %s > waits as awaiting_stamp: not settled, nothing credited, the cap never asked for',
    async (_label, stamp) => {
      const cap = jest.fn((): number | null => 0);
      const { hook, conversionModel, referralPayoutModel, feeRateModel } =
        harness({ referred_by: REFERRER.toHexString(), ...stamp }, true);

      await expect(hook(purchase(cap))).resolves.toEqual({
        status: 'awaiting_stamp',
      });
      expect(cap).not.toHaveBeenCalled();
      expect(feeRateModel.findOne).not.toHaveBeenCalled();
      expect(conversionModel.updateOne).not.toHaveBeenCalled();
      expect(referralPayoutModel.updateOne).not.toHaveBeenCalled();
    },
  );

  it('given REFERRAL_BONUS_ENABLED=true and no stamp > the retired variable cannot start a payout', async () => {
    process.env.REFERRAL_BONUS_ENABLED = 'true';
    const { hook, conversionModel } = harness(
      { referred_by: REFERRER.toHexString() },
      false,
    );

    await expect(hook(purchase())).resolves.toEqual({
      status: 'awaiting_stamp',
    });
    expect(conversionModel.updateOne).not.toHaveBeenCalled();
  });

  it('given the hold is on and the stamp is missing > answers disabled: the hold is checked first', async () => {
    const { hook } = harness({ referred_by: REFERRER.toHexString() }, true);
    const held = buildReferralBonusHook({
      userModel: {
        findById: jest.fn(() => ({
          lean: async () => ({ referred_by: REFERRER.toHexString() }),
        })),
      } as never,
      feeRateModel: { findOne: jest.fn() } as never,
      referralPayoutModel: {
        updateOne: jest.fn(),
        countDocuments: jest.fn(),
      } as never,
      conversionModel: { updateOne: jest.fn() } as never,
      rewardSettings: async () => ({
        ...REFERRAL_REWARD_DEFAULTS,
        referral_bonus_paused: true,
      }),
    });

    await expect(held(purchase())).resolves.toEqual({ status: 'disabled' });
    // And without the hold the same friend waits on the stamp.
    await expect(hook(purchase())).resolves.toEqual({
      status: 'awaiting_stamp',
    });
  });

  /*
   * The backfill path: a purchase that waited on a missing stamp is paid on
   * the first pass after the account is stamped `true`, and a later replay of
   * the same purchase cannot pay it again — the credit and its receipt are
   * insert-only under the same deterministic key.
   */
  it('given a waiting purchase whose friend is later stamped true > pays it once, and a replay cannot pay again', async () => {
    const friend: Record<string, unknown> = {
      referred_by: REFERRER.toHexString(),
    };
    const { hook, conversionModel, referralPayoutModel } = harness(
      friend,
      false,
    );

    await expect(hook(purchase())).resolves.toEqual({
      status: 'awaiting_stamp',
    });
    expect(conversionModel.updateOne).not.toHaveBeenCalled();

    // The backfill runs.
    friend.referral_bonus_eligible = true;
    const paid = await hook(purchase());
    expect(paid).toMatchObject({ status: 'paid', fresh: true });

    // The receipt now exists, so a replay is answered by the same row.
    referralPayoutModel.updateOne.mockResolvedValue({
      upsertedCount: 0,
    } as never);
    const replay = await hook(purchase());
    expect(replay).toMatchObject({ status: 'paid', fresh: false });

    const credits = conversionModel.updateOne.mock.calls as unknown as [
      Record<string, unknown>,
      Record<string, unknown>,
      Record<string, unknown>,
    ][];
    expect(credits).toHaveLength(2);
    // Same key both times, insert-only both times: one credit at most.
    expect(credits[0][0]).toEqual(credits[1][0]);
    for (const [, update, options] of credits) {
      expect(Object.keys(update)).toEqual(['$setOnInsert']);
      expect(options).toEqual({ upsert: true });
    }
    const receipts = referralPayoutModel.updateOne.mock.calls as unknown as [
      Record<string, unknown>,
      Record<string, unknown>,
    ][];
    expect(receipts[0][0]).toEqual(receipts[1][0]);
    for (const [, update] of receipts) {
      expect(Object.keys(update)).toEqual(['$setOnInsert']);
    }
    expect((paid as { idempotency_key: string }).idempotency_key).toBe(
      (replay as { idempotency_key: string }).idempotency_key,
    );
  });

  it('given REFERRAL_BONUS_ENABLED is unset and the friend is stamped eligible > the retired variable cannot stop a payout', async () => {
    delete process.env.REFERRAL_BONUS_ENABLED;
    const { hook } = harness(
      { referred_by: REFERRER.toHexString(), referral_bonus_eligible: true },
      false,
    );

    await expect(hook(purchase())).resolves.toMatchObject({ status: 'paid' });
  });

  it('given a stamped friend nobody invited > settles no_referrer: a stamp never invents an inviter', async () => {
    const { hook, conversionModel } = harness(
      { referred_by: null, referral_bonus_eligible: true },
      true,
    );

    await expect(hook(purchase())).resolves.toEqual({ status: 'no_referrer' });
    expect(conversionModel.updateOne).not.toHaveBeenCalled();
  });
});

/**
 * The purchase's cap arrives unresolved. Choosing a partner shop's cap needs
 * the batch's offers read, and without it the choice throws to fail closed
 * (#2847). That throw belongs only where a payout is possible: with payouts
 * paused the answer is 'disabled', which spends no retry, and a friend stamped
 * not eligible (or not stamped yet) is answered before the cap is asked for.
 */
describe('buildReferralBonusHook > the cap is resolved only once a payout is possible', () => {
  const REFERRER = new Types.ObjectId();
  const REFEREE = new Types.ObjectId().toHexString();
  const originalFlag = process.env.REFERRAL_BONUS_ENABLED;

  beforeEach(() => {
    // Retired by #3101. Held at 'false' to prove payouts no longer read it.
    process.env.REFERRAL_BONUS_ENABLED = 'false';
  });
  afterEach(() => {
    if (originalFlag === undefined) delete process.env.REFERRAL_BONUS_ENABLED;
    else process.env.REFERRAL_BONUS_ENABLED = originalFlag;
  });

  function harness(paused: boolean) {
    const conversionModel = { updateOne: jest.fn(async () => ({})) };
    const referralPayoutModel = {
      updateOne: jest.fn(async () => ({ upsertedCount: 1 })),
      countDocuments: jest.fn(async () => 0),
    };
    const hook = buildReferralBonusHook({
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
          lean: async () => ({ referral_bonus_percent: 15, system: 30 }),
        })),
      } as never,
      referralPayoutModel: referralPayoutModel as never,
      conversionModel: conversionModel as never,
      rewardSettings: async () => ({
        ...REFERRAL_REWARD_DEFAULTS,
        referral_bonus_paused: paused,
      }),
    });
    return { hook, conversionModel, referralPayoutModel };
  }

  /** A partner purchase whose batch offers read failed. */
  const unreadableCap = () =>
    jest.fn((): number | null => {
      throw new OfferMaxCapIndexMissingError();
    });

  const purchase = (sourceMaxCap: () => number | null) => ({
    refereeUserId: REFEREE,
    sourceRawPayout: 200,
    sourceCurrency: 'THB',
    sourceConversionId: 42,
    sourcePayoutKey: 'legacy:purchase:conversion:42',
    sourceMaxCap,
  });

  it('given payouts are paused by an operator > then it answers disabled without asking for the cap', async () => {
    const cap = unreadableCap();
    const { hook, conversionModel } = harness(true);

    await expect(hook(purchase(cap) as never)).resolves.toEqual({
      status: 'disabled',
    });
    expect(cap).not.toHaveBeenCalled();
    expect(conversionModel.updateOne).not.toHaveBeenCalled();
  });

  it('given payouts are on > then an unreadable cap fails closed and credits nobody', async () => {
    const cap = unreadableCap();
    const { hook, conversionModel, referralPayoutModel } = harness(false);

    await expect(hook(purchase(cap) as never)).rejects.toBeInstanceOf(
      OfferMaxCapIndexMissingError,
    );
    expect(cap).toHaveBeenCalledTimes(1);
    expect(conversionModel.updateOne).not.toHaveBeenCalled();
    expect(referralPayoutModel.updateOne).not.toHaveBeenCalled();
  });

  /*
   * Bonuses already paid are never changed by #2847. The nightly sweep only
   * selects unsettled purchases, and even a replay of a paid one at the new,
   * capped amount writes insert-only: the credit and its receipt keep the
   * amount that was paid. Remedying past overpayment is a founder decision.
   */
  it('given a bonus already paid before the fix > then a replay at the capped amount cannot change the paid credit or its receipt', async () => {
    const { hook, conversionModel, referralPayoutModel } = harness(false);
    // The receipt already exists: this purchase's bonus was paid.
    referralPayoutModel.updateOne.mockResolvedValue({
      upsertedCount: 0,
      matchedCount: 1,
    } as never);

    const result = await hook({
      ...purchase(() => 50),
      sourceRawPayout: 2000,
    } as never);

    expect(result).toMatchObject({ status: 'paid', bonus: 7.5, fresh: false });
    const [, creditUpdate, creditOptions] = conversionModel.updateOne.mock
      .calls[0] as unknown as [unknown, Record<string, unknown>, unknown];
    expect(Object.keys(creditUpdate)).toEqual(['$setOnInsert']);
    expect(creditOptions).toEqual({ upsert: true });
    const [, receiptUpdate] = referralPayoutModel.updateOne.mock
      .calls[0] as unknown as [unknown, Record<string, unknown>];
    expect(Object.keys(receiptUpdate)).toEqual(['$setOnInsert']);
  });
});

describe('buildReferralBonusHook > the programme start line, end to end', () => {
  const REFERRER = new Types.ObjectId();
  const REFEREE = new Types.ObjectId().toHexString();
  const LAUNCH = new Date('2026-10-01T00:00:00.000Z');

  const originalFlag = process.env.REFERRAL_BONUS_ENABLED;
  beforeEach(() => {
    // Retired by #3101. Held at 'false' to prove payouts no longer read it.
    process.env.REFERRAL_BONUS_ENABLED = 'false';
  });
  afterEach(() => {
    if (originalFlag === undefined) delete process.env.REFERRAL_BONUS_ENABLED;
    else process.env.REFERRAL_BONUS_ENABLED = originalFlag;
  });

  const build = (conversions: { updateOne: jest.Mock }) =>
    buildReferralBonusHook({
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
      referralPayoutModel: {
        updateOne: jest.fn(async () => ({ upsertedCount: 1 })),
        countDocuments: jest.fn(async () => 0),
      } as never,
      conversionModel: conversions as never,
      rewardSettings: async () =>
        ({
          inviter_reward_percent: 10,
          inviter_max_cap: 0,
          inviter_max_conversions: 10,
          friend_purchase_window_days: 90,
          referral_bonus_paused: false,
          inviter_bonus_started_at: LAUNCH,
        }) as never,
    });

  it('given a purchase the network approved before launch > credits nobody', async () => {
    const conversions = { updateOne: jest.fn(async () => ({})) };

    const result = await build(conversions)({
      refereeUserId: REFEREE,
      sourceRawPayout: 100,
      sourceCurrency: 'THB',
      sourceConversionId: 1,
      sourcePayoutKey: 'legacy:purchase:conversion:1',
      sourceApprovedAt: new Date('2026-09-30T23:00:00.000Z'),
    });

    expect(result.status).toBe('before_launch');
    expect(conversions.updateOne).not.toHaveBeenCalled();
  });

  it('given the friend shopped before launch but the network approved after > credits the inviter', async () => {
    const conversions = { updateOne: jest.fn(async () => ({})) };

    /*
     * The case the owner settled explicitly: the shopping date does not
     * matter. GoGoCash is paid by the brand on approval, the customer is paid
     * out of that, and only then is there a share to pass on — so a September
     * purchase approved in October is October's money.
     */
    const result = await build(conversions)({
      refereeUserId: REFEREE,
      sourceRawPayout: 100,
      sourceCurrency: 'THB',
      sourceConversionId: 2,
      sourcePayoutKey: 'legacy:purchase:conversion:2',
      sourceApprovedAt: new Date('2026-10-15T00:00:00.000Z'),
    });

    expect(result.status).toBe('paid');
    expect(conversions.updateOne).toHaveBeenCalled();
  });
});

describe("buildReferralBonusHook > what the friend's ten counts", () => {
  const REFERRER = new Types.ObjectId();
  const REFEREE = new Types.ObjectId().toHexString();

  const originalFlag = process.env.REFERRAL_BONUS_ENABLED;
  beforeEach(() => {
    // Retired by #3101. Held at 'false' to prove payouts no longer read it.
    process.env.REFERRAL_BONUS_ENABLED = 'false';
  });
  afterEach(() => {
    if (originalFlag === undefined) delete process.env.REFERRAL_BONUS_ENABLED;
    else process.env.REFERRAL_BONUS_ENABLED = originalFlag;
  });

  it('counts every bonus that friend has earned, including any earned inside a special period', async () => {
    const countDocuments = jest.fn(async () => 0);

    await buildReferralBonusHook({
      userModel: {
        findById: jest.fn(() => ({
          lean: async () => ({
            referred_by: REFERRER.toHexString(),
            referral_bonus_eligible: true,
            createdAt: new Date('2026-11-03T00:00:00.000Z'),
          }),
        })),
      } as never,
      feeRateModel: {
        findOne: jest.fn(() => ({
          lean: async () => ({ referral_bonus_percent: 10 }),
        })),
      } as never,
      referralPayoutModel: {
        updateOne: jest.fn(async () => ({ upsertedCount: 1 })),
        countDocuments,
      } as never,
      conversionModel: { updateOne: jest.fn(async () => ({})) } as never,
    })({
      refereeUserId: REFEREE,
      sourceRawPayout: 100,
      sourceCurrency: 'THB',
      sourceConversionId: 9,
      sourcePayoutKey: 'legacy:purchase:conversion:9',
      sourceApprovedAt: new Date('2026-12-05T00:00:00.000Z'),
    });

    /*
     * A period stops the limit being ENFORCED while it is open; it does not
     * exempt its payments from the limit afterwards. Twelve earned inside a
     * period means that friend never pays again — which only holds if those
     * twelve are still in this count.
     */
    const [filter] = countDocuments.mock.calls[0] as unknown as [
      Record<string, unknown>,
    ];
    expect(Object.keys(filter).sort()).toEqual([
      'referee_id',
      'source_conversion_id',
      // A voided payout no longer counts toward the ten (#3484 S2a).
      'voided_at',
    ]);
  });
});

/*
 * #3484 S2a. A bonus minted at or after the cut-over waits as `pending` until
 * the friend's order is partner-paid, and nobody is told it was credited until
 * it is promoted (`referral-bonus-settle.ts`).
 */
describe('buildReferralBonusHook > the partner-paid cut-over (#3484 S2a)', () => {
  const REFERRER = new Types.ObjectId();
  const REFEREE = new Types.ObjectId();
  const payInput = {
    refereeUserId: REFEREE.toHexString(),
    sourceRawPayout: 200,
    sourceCurrency: 'THB',
    sourceConversionId: 42,
    sourcePayoutKey: 'legacy:purchase:conversion:42',
  };

  afterEach(() => jest.useRealTimers());

  function harness(
    options: { notify?: jest.Mock; countDocuments?: jest.Mock } = {},
  ) {
    const conversionModel = { updateOne: jest.fn(async () => ({})) };
    const referralPayoutModel = {
      updateOne: jest.fn(async () => ({ upsertedCount: 1 })),
      countDocuments: options.countDocuments ?? jest.fn(async () => 0),
    };
    const hook = buildReferralBonusHook({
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
      conversionModel: conversionModel as never,
      notify: options.notify,
    });
    return { hook, conversionModel, referralPayoutModel };
  }

  const mintedRow = (conversionModel: { updateOne: jest.Mock }) =>
    (
      conversionModel.updateOne.mock.calls[0] as unknown as [
        Record<string, unknown>,
        { $setOnInsert: Record<string, unknown> },
      ]
    )[1].$setOnInsert;

  it('a bonus minted at the cut-over is written pending', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-10-28T00:00:00+07:00'));
    const { hook, conversionModel } = harness();

    await expect(hook(payInput)).resolves.toMatchObject({ status: 'paid' });

    expect(mintedRow(conversionModel)).toMatchObject({
      conversion_status: 'pending',
      offer_name: 'referral_bonus_conversion',
    });
  });

  it('a bonus minted one millisecond before the cut-over is written approved, as before', async () => {
    jest
      .useFakeTimers()
      .setSystemTime(new Date('2026-10-27T23:59:59.999+07:00'));
    const { hook, conversionModel } = harness();

    await hook(payInput);

    expect(mintedRow(conversionModel).conversion_status).toBe('approved');
  });

  it('a bonus minted at the cut-over is not announced at mint', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-10-28T00:00:00+07:00'));
    const notify = jest.fn(async () => undefined);
    const { hook } = harness({ notify });

    await expect(hook(payInput)).resolves.toMatchObject({ status: 'paid' });

    expect(notify).not.toHaveBeenCalled();
  });

  describe("the friend's ten", () => {
    // Ten payouts on record for this friend, the first `voidedCount` of them voided.
    const payouts = (voidedCount: number) =>
      Array.from({ length: 10 }, (_, index) => ({
        referee_id: REFEREE,
        source_conversion_id: 100 + index,
        ...(index < voidedCount
          ? { voided_at: new Date('2026-10-28T01:00:00.000Z') }
          : {}),
      }));

    // Applies the two clauses the limit uses. `voided_at: null` matches a
    // missing field, as it does in Mongo.
    const countingFilter = (rows: Array<Record<string, unknown>>) =>
      jest.fn(async (filter: Record<string, unknown>) => {
        const refereeId = (filter.referee_id as Types.ObjectId).toString();
        const excluded = (filter.source_conversion_id as { $ne: number }).$ne;
        return rows.filter(
          (row) =>
            String(row.referee_id) === refereeId &&
            row.source_conversion_id !== excluded &&
            (filter.voided_at !== null || row.voided_at === undefined),
        ).length;
      });

    const eleventh = {
      ...payInput,
      sourceConversionId: 999,
      sourcePayoutKey: 'legacy:purchase:conversion:999',
    };

    it('a voided payout does not count toward the ten, so the friend can still earn one', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-10-28T02:00:00+07:00'));
      const { hook } = harness({ countDocuments: countingFilter(payouts(1)) });

      await expect(hook(eleventh)).resolves.toMatchObject({ status: 'paid' });
    });

    it('ten live payouts still stop the eleventh', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-10-28T02:00:00+07:00'));
      const { hook } = harness({ countDocuments: countingFilter(payouts(0)) });

      await expect(hook(eleventh)).resolves.toEqual({
        status: 'friend_limit_reached',
      });
    });
  });
});
