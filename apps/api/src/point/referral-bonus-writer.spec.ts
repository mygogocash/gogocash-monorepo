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
  // The brand's RAW cashback, before GoGoCash's fee. Recorded on the audit row;
  // no longer the base for the bonus.
  sourceRawPayout: 100,
  // What the friend can actually withdraw — after the fee and the Max cap. THIS
  // is what the bonus is a share of since 2026-09-10.
  sourceNetCashback: 70,
  sourceCurrency: 'THB',
  sourceConversionId: 44,
  sourcePayoutKey: 'legacy:purchase:conversion:involve:44:default',
};

describe('awardReferralBonusForConversion > the amount', () => {
  it('given a friend who received 70 at 10% > pays the inviter 7', async () => {
    const { deps, cashCalls, referrerId } = makeDeps();

    const result = await awardReferralBonusForConversion(baseInput, deps);

    expect(result.status).toBe('paid');
    if (result.status !== 'paid') throw new Error('expected paid');
    // A share of the friend's 70, not of the brand's 100. The friend still nets
    // exactly what they would have without a referral — the inviter's share
    // continues to come out of GoGoCash's own fee, not out of their cashback.
    expect(result.bonus).toBe(7);
    expect(cashCalls).toHaveLength(1);
    expect(cashCalls[0]).toMatchObject({
      referrerUserId: referrerId.toHexString(),
      amount: 7,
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
      { ...baseInput, sourceCurrency: 'USD', sourceNetCashback: 50 },
      deps,
    );
    expect(cashCalls[0]).toMatchObject({ amount: 5, currency: 'USD' });
  });

  it('pays the satang rather than rounding the fraction away', async () => {
    const { deps } = makeDeps();
    const result = await awardReferralBonusForConversion(
      { ...baseInput, sourceNetCashback: 99 },
      deps,
    );
    if (result.status !== 'paid') throw new Error('expected paid');
    // 10% of 99 is 9.90. It used to pay 9 and keep the 90 satang.
    expect(result.bonus).toBe(9.9);
  });

  it('refuses a negative source outright', async () => {
    const { deps } = makeDeps();
    await expect(
      awardReferralBonusForConversion(
        { ...baseInput, sourceNetCashback: -100 },
        deps,
      ),
    ).rejects.toThrow();
  });

  /*
   * This test used to assert the bug. A friend earning ฿5 left their inviter
   * ฿0.50, which floored to ฿0 and was written down as a correct settlement —
   * the single largest class of unpaid referral money. It now pays.
   *
   * 'zero_bonus' still exists and still means nobody is owed anything: a
   * friend who received nothing, or a rate of zero.
   */
  it('pays a bonus worth less than a baht instead of recording a correct zero', async () => {
    const { deps, cashCalls } = makeDeps();
    const result = await awardReferralBonusForConversion(
      { ...baseInput, sourceNetCashback: 5 },
      deps,
    );
    expect(result.status).toBe('paid');
    expect(cashCalls).toHaveLength(1);
  });

  it('still pays nothing when the friend received nothing', async () => {
    const { deps, cashCalls } = makeDeps();
    const result = await awardReferralBonusForConversion(
      { ...baseInput, sourceNetCashback: 0 },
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

/**
 * Owner call 2026-09-10: the bonus is quoted to members as a share of their
 * FRIEND'S CASHBACK, and the rule changes to match.
 *
 * Why the wording had to change. The bonus was a percentage of the brand's RAW
 * payout — a figure no member ever sees. Against the two numbers a member can
 * see, on the same ฿1,000 order:
 *
 *                              brand at 5%   brand at 10%
 *   friend's cashback              35             70
 *   inviter's bonus (10% of raw)    5             10
 *   as % of what the friend PAID   0.5%           1.0%     <- changes per store
 *   as % of the friend's CASHBACK  ~14%           ~14%     <- constant
 *
 * "% of the amount paid" is `0.1 x the brand's rate`, so there is no single
 * honest number to print: publish one and it over-promises on every low-rate
 * brand. Share-of-cashback is the only form that can be advertised, so that is
 * what the engine now pays.
 *
 * This REVERSES a deliberate earlier choice, recorded on `ReferralBonusHook`,
 * to use raw "because using the friend's net would silently underpay it". That
 * concern was real and is answered by the rate, not by the base: 15% of a 70%
 * net is 10.5% of raw, slightly MORE than the 10% it replaces.
 *
 * The friend's cashback here is what they can actually withdraw —
 * `cappedConversionNet`, after GoGoCash's fee AND after the per-offer Max cap.
 * The owner chose that over the uncapped amount so the advertised number is
 * literally true on every conversion, including capped ones, where it pays the
 * inviter less than the old rule did.
 */
describe("awardReferralBonusForConversion > paid on the friend's cashback", () => {
  it('pays a share of what the friend actually received, not of the raw payout', async () => {
    /*
     * The two bases must give DIFFERENT answers here or this test proves
     * nothing. At the stub's 10%: raw 100 pays 10, net 70 pays 7. The first
     * draft of this test used numbers where both floored to the same value and
     * passed against the old implementation.
     */
    const { deps, cashCalls } = makeDeps();

    await awardReferralBonusForConversion(
      { ...baseInput, sourceRawPayout: 100, sourceNetCashback: 70 },
      deps,
    );

    expect(cashCalls[0].amount).toBe(7);
    expect(cashCalls[0].amount).not.toBe(10);
  });

  it('follows the cap down when the friend hit their Max cap', async () => {
    /*
     * The cap shrinks the friend's cashback but never touched the raw payout,
     * so the OLD rule paid the inviter the same on a capped conversion as on an
     * uncapped one — while the advertised share of cashback silently ballooned.
     * On a 100 raw capped to 20, 10% of raw was 10: half of what the friend got.
     */
    const { deps, cashCalls } = makeDeps();

    await awardReferralBonusForConversion(
      { ...baseInput, sourceRawPayout: 100, sourceNetCashback: 20 },
      deps,
    );

    // 10% of the 20 they received, not 10% of the 100 the brand paid.
    expect(cashCalls[0].amount).toBe(2);
  });

  it('pays nothing when the friend received nothing', async () => {
    const { deps, cashCalls } = makeDeps();

    const result = await awardReferralBonusForConversion(
      { ...baseInput, sourceRawPayout: 100, sourceNetCashback: 0 },
      deps,
    );

    expect(result.status).toBe('zero_bonus');
    expect(cashCalls).toHaveLength(0);
  });

  it('records BOTH figures on the audit row', async () => {
    // `source_amount` keeps its meaning — the brand's raw payout — so history
    // written before this change still reads the same. The net is added beside
    // it, because it is now the number the bonus was actually computed from and
    // a payout nobody can re-derive is not an audit trail.
    const { deps, auditRows } = makeDeps();

    await awardReferralBonusForConversion(
      { ...baseInput, sourceRawPayout: 100, sourceNetCashback: 70 },
      deps,
    );

    const row = auditRows[0];
    expect(row.source_amount).toBe(100);
    expect(row.source_net_cashback).toBe(70);
    // 10% of the 70 they received, at the stub's rate.
    expect(row.bonus_amount).toBe(7);
  });
});

describe('awardReferralBonusForConversion > the programme start line', () => {
  const LAUNCH = new Date('2026-10-01T00:00:00.000Z');

  it("given the friend's purchase was approved before the programme started > pays nothing", async () => {
    const { deps, cashCalls } = makeDeps({
      programmeStartedAt: jest.fn(async () => LAUNCH),
    });

    const result = await awardReferralBonusForConversion(
      {
        ...baseInput,
        sourceApprovedAt: new Date('2026-09-30T23:59:59.999Z'),
      },
      deps,
    );

    expect(result.status).toBe('before_launch');
    expect(cashCalls).toHaveLength(0);
  });

  it('given the purchase was approved at the very instant the programme started > pays', async () => {
    const { deps, cashCalls } = makeDeps({
      programmeStartedAt: jest.fn(async () => LAUNCH),
    });

    const result = await awardReferralBonusForConversion(
      { ...baseInput, sourceApprovedAt: new Date(LAUNCH) },
      deps,
    );

    expect(result.status).toBe('paid');
    expect(cashCalls).toHaveLength(1);
  });

  it('given no programme start line has ever been stored > pays, as it did before the line existed', async () => {
    const { deps, cashCalls } = makeDeps({
      programmeStartedAt: jest.fn(async () => null),
    });

    const result = await awardReferralBonusForConversion(
      { ...baseInput, sourceApprovedAt: new Date('2020-01-01T00:00:00.000Z') },
      deps,
    );

    expect(result.status).toBe('paid');
    expect(cashCalls).toHaveLength(1);
  });

  it("given a purchase from before the line > does not spend one of the friend's ten paying conversions", async () => {
    const { deps } = makeDeps({
      programmeStartedAt: jest.fn(async () => LAUNCH),
    });

    await awardReferralBonusForConversion(
      {
        ...baseInput,
        sourceApprovedAt: new Date('2026-09-30T23:59:59.999Z'),
      },
      deps,
    );

    // The allowance is only ever consulted for a purchase that can pay. A
    // friend must not reach launch day with their ten already spent on
    // purchases that paid their inviter nothing.
    expect(deps.paidBonusCountForReferee).not.toHaveBeenCalled();
  });

  it('given a line exists but the purchase carries no approval date > throws, so the night records a debt instead of a silent refusal', async () => {
    const { deps, cashCalls } = makeDeps({
      programmeStartedAt: jest.fn(async () => LAUNCH),
    });

    await expect(
      awardReferralBonusForConversion(
        { ...baseInput, sourceApprovedAt: null },
        deps,
      ),
    ).rejects.toThrow(/approval date/i);

    expect(cashCalls).toHaveLength(0);
  });
});

describe('awardReferralBonusForConversion > the special bonus period', () => {
  const PERIOD = {
    startsAt: new Date('2026-11-01T00:00:00.000Z'),
    endsAt: new Date('2026-11-30T23:59:59.999Z'),
  };
  const JOINED = new Date('2026-11-03T00:00:00.000Z');
  const APPROVED = new Date('2026-11-20T00:00:00.000Z');

  const inPeriod = {
    ...baseInput,
    sourceApprovedAt: APPROVED,
    friendJoinedAt: JOINED,
  };

  it('given a friend already past their ten and a campaign set to unlimited > still pays', async () => {
    const { deps, cashCalls } = makeDeps({
      paidBonusCountForReferee: jest.fn(async () => 25),
      // The campaign has to SAY no limit. A period that says nothing about
      // conversions leaves the everyday ten in force inside it too — the
      // owner's model, 2026-09-21: the everyday numbers are the foundation,
      // and a campaign changes only what it was actually given.
      bonusPeriodProvider: jest.fn(async () => ({
        ...PERIOD,
        maxConversions: 0,
      })),
    });

    const result = await awardReferralBonusForConversion(inPeriod, deps);

    expect(result.status).toBe('paid');
    expect(cashCalls).toHaveLength(1);
  });

  const AFTER = new Date('2026-12-05T00:00:00.000Z');

  /*
   * The owner's two cases, 2026-09-20. The period does not EXEMPT its payments
   * from the friend's ten — it stops ENFORCING the ten while it is open. The
   * payments still count, so the limit simply resumes against whatever total
   * the period left behind.
   */
  it('given twelve already earned inside the period > once it closes that friend never pays again', async () => {
    const { deps, cashCalls } = makeDeps({
      paidBonusCountForReferee: jest.fn(async () => 12),
      bonusPeriodProvider: jest.fn(async () => PERIOD),
    });

    const result = await awardReferralBonusForConversion(
      { ...baseInput, sourceApprovedAt: AFTER, friendJoinedAt: JOINED },
      deps,
    );

    expect(result.status).toBe('friend_limit_reached');
    expect(cashCalls).toHaveLength(0);
  });

  it('given eight earned inside the period > once it closes that friend still has two left', async () => {
    const { deps, cashCalls } = makeDeps({
      paidBonusCountForReferee: jest.fn(async () => 8),
      bonusPeriodProvider: jest.fn(async () => PERIOD),
    });

    const result = await awardReferralBonusForConversion(
      { ...baseInput, sourceApprovedAt: AFTER, friendJoinedAt: JOINED },
      deps,
    );

    expect(result.status).toBe('paid');
    expect(cashCalls).toHaveLength(1);
  });

  it('given a payment made inside the period > it is an ordinary payout row, so it counts toward the ten', async () => {
    const { deps, auditRows } = makeDeps({
      bonusPeriodProvider: jest.fn(async () => PERIOD),
    });

    await awardReferralBonusForConversion(inPeriod, deps);

    // Nothing marks it as special. The count that enforces the ten reads every
    // payout row, and a period payment is one of them.
    expect(auditRows[0]).not.toHaveProperty('earned_in_bonus_period');
  });

  it('given a purchase outside the period > the ordinary ten still bites', async () => {
    const { deps, auditRows, cashCalls } = makeDeps({
      paidBonusCountForReferee: jest.fn(async () => 10),
      bonusPeriodProvider: jest.fn(async () => PERIOD),
    });

    const result = await awardReferralBonusForConversion(
      {
        ...baseInput,
        sourceApprovedAt: new Date('2026-12-05T00:00:00.000Z'),
        friendJoinedAt: JOINED,
      },
      deps,
    );

    expect(result.status).toBe('friend_limit_reached');
    expect(cashCalls).toHaveLength(0);
    expect(auditRows).toHaveLength(0);
  });

  it('given a purchase approved before launch that also falls in a period > launch still wins', async () => {
    const { deps, cashCalls } = makeDeps({
      programmeStartedAt: jest.fn(
        async () => new Date('2026-11-10T00:00:00.000Z'),
      ),
      bonusPeriodProvider: jest.fn(async () => PERIOD),
    });

    const result = await awardReferralBonusForConversion(
      { ...baseInput, sourceApprovedAt: APPROVED, friendJoinedAt: JOINED },
      deps,
    );

    // The programme has to have started before any period inside it can pay.
    expect(result.status).toBe('paid');

    const before = await awardReferralBonusForConversion(
      {
        ...baseInput,
        sourceApprovedAt: new Date('2026-11-05T00:00:00.000Z'),
        friendJoinedAt: JOINED,
      },
      deps,
    );
    expect(before.status).toBe('before_launch');
    expect(cashCalls).toHaveLength(1);
  });
});

describe('awardReferralBonusForConversion > the period as the active setting', () => {
  const PERIOD = {
    startsAt: new Date('2026-11-01T00:00:00.000Z'),
    endsAt: new Date('2026-11-30T23:59:59.999Z'),
  };
  const JOINED = new Date('2026-11-03T00:00:00.000Z');
  const IN = new Date('2026-11-20T00:00:00.000Z');
  const OUT = new Date('2026-12-05T00:00:00.000Z');

  /* A friend who earned 700 at 10% would earn their inviter 70 uncapped. */
  const big = (approvedAt: Date) => ({
    ...baseInput,
    sourceNetCashback: 700,
    sourceApprovedAt: approvedAt,
    friendJoinedAt: JOINED,
  });

  it('given a campaign with its own ceiling > the campaign ceiling is what pays', async () => {
    const { deps, cashCalls } = makeDeps({
      // Everyday: no ceiling at all.
      maxCapProvider: jest.fn(async () => 0),
      bonusPeriodProvider: jest.fn(async () => ({ ...PERIOD, maxCap: 20 })),
    });

    const result = await awardReferralBonusForConversion(big(IN), deps);

    expect(result.status).toBe('paid');
    expect(cashCalls[0].amount).toBe(20);
  });

  it('given the same purchase outside the campaign > the everyday ceiling is what pays', async () => {
    const { deps, cashCalls } = makeDeps({
      maxCapProvider: jest.fn(async () => 0),
      bonusPeriodProvider: jest.fn(async () => ({ ...PERIOD, maxCap: 20 })),
    });

    const result = await awardReferralBonusForConversion(big(OUT), deps);

    expect(result.status).toBe('paid');
    expect(cashCalls[0].amount).toBe(70);
  });

  it('given a campaign that sets no ceiling of its own > the everyday one still applies', async () => {
    const { deps, cashCalls } = makeDeps({
      maxCapProvider: jest.fn(async () => 25),
      bonusPeriodProvider: jest.fn(async () => PERIOD),
    });

    const result = await awardReferralBonusForConversion(big(IN), deps);

    expect(result.status).toBe('paid');
    expect(cashCalls[0].amount).toBe(25);
  });

  it('given a campaign that allows 25 conversions > the 26th is refused', async () => {
    const { deps } = makeDeps({
      paidBonusCountForReferee: jest.fn(async () => 25),
      maxConversionsProvider: jest.fn(async () => 10),
      bonusPeriodProvider: jest.fn(async () => ({
        ...PERIOD,
        maxConversions: 25,
      })),
    });

    const result = await awardReferralBonusForConversion(
      { ...baseInput, sourceApprovedAt: IN, friendJoinedAt: JOINED },
      deps,
    );

    expect(result.status).toBe('friend_limit_reached');
  });

  it('given a campaign that allows 25 conversions > the 25th still pays, though the everyday ten is long gone', async () => {
    const { deps, cashCalls } = makeDeps({
      paidBonusCountForReferee: jest.fn(async () => 24),
      maxConversionsProvider: jest.fn(async () => 10),
      bonusPeriodProvider: jest.fn(async () => ({
        ...PERIOD,
        maxConversions: 25,
      })),
    });

    const result = await awardReferralBonusForConversion(
      { ...baseInput, sourceApprovedAt: IN, friendJoinedAt: JOINED },
      deps,
    );

    expect(result.status).toBe('paid');
    expect(cashCalls).toHaveLength(1);
  });

  it('given a campaign set to unlimited > it keeps paying however many have gone before', async () => {
    const { deps, cashCalls } = makeDeps({
      paidBonusCountForReferee: jest.fn(async () => 400),
      maxConversionsProvider: jest.fn(async () => 10),
      bonusPeriodProvider: jest.fn(async () => ({
        ...PERIOD,
        // Zero is the campaign saying "no limit", the same way the everyday
        // ceiling reads a zero as "no ceiling".
        maxConversions: 0,
      })),
    });

    const result = await awardReferralBonusForConversion(
      { ...baseInput, sourceApprovedAt: IN, friendJoinedAt: JOINED },
      deps,
    );

    expect(result.status).toBe('paid');
    expect(cashCalls).toHaveLength(1);
  });

  it('given a campaign that says nothing about conversions > the everyday ten applies inside it too', async () => {
    const { deps } = makeDeps({
      paidBonusCountForReferee: jest.fn(async () => 10),
      maxConversionsProvider: jest.fn(async () => 10),
      bonusPeriodProvider: jest.fn(async () => PERIOD),
    });

    const result = await awardReferralBonusForConversion(
      { ...baseInput, sourceApprovedAt: IN, friendJoinedAt: JOINED },
      deps,
    );

    expect(result.status).toBe('friend_limit_reached');
  });
});
