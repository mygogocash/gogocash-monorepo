import {
  applyBulkPlatformFee,
  buildBulkCommissionPatch,
  DEFAULT_BULK_PLATFORM_FEE_PERCENT,
  parseBulkCommissionIntent,
  resolveBulkFeePercent,
} from './bulk-attach-commission';
import {
  classifyMemberRates,
  memberCeiling,
  parsePartnerRate,
} from '../offer/member-rate-rule';
import { memberRateRefusals } from '../offer/member-rate-refusal';

describe('bulk-attach-commission fee math', () => {
  it('applyBulkPlatformFee > 10% raw at 30% fee → 7 commission_store', () => {
    expect(applyBulkPlatformFee(10, 30)).toBe(7);
  });

  it('applyBulkPlatformFee > uses configured fee (20% → factor 0.8)', () => {
    expect(applyBulkPlatformFee(10, 20)).toBe(8);
  });

  it('applyBulkPlatformFee > cuts to 2 decimals, never rounds (#3106)', () => {
    expect(applyBulkPlatformFee(3.33, 30)).toBe(2.33);
    // 1.234 x 0.8 = 0.9872 → 0.98 (a round would store 0.99).
    expect(applyBulkPlatformFee(1.234, 20)).toBe(0.98);
    // 9.1 x 0.7 = 6.369999999999999 in binary: still 6.37.
    expect(applyBulkPlatformFee(9.1, 30)).toBe(6.37);
  });

  it('resolveBulkFeePercent > falls back to 30 when missing / invalid', () => {
    expect(resolveBulkFeePercent(undefined)).toBe(
      DEFAULT_BULK_PLATFORM_FEE_PERCENT,
    );
    expect(resolveBulkFeePercent(null)).toBe(DEFAULT_BULK_PLATFORM_FEE_PERCENT);
    expect(resolveBulkFeePercent(NaN)).toBe(DEFAULT_BULK_PLATFORM_FEE_PERCENT);
    expect(resolveBulkFeePercent(100)).toBe(DEFAULT_BULK_PLATFORM_FEE_PERCENT);
    expect(resolveBulkFeePercent(25)).toBe(25);
  });
});

describe('parseBulkCommissionIntent', () => {
  it('blank / zero rate → no intent (no commission change)', () => {
    expect(parseBulkCommissionIntent({})).toEqual({ ok: true, intent: null });
    expect(
      parseBulkCommissionIntent({
        commission_type: 'percent',
        default_rate: 0,
      }),
    ).toEqual({ ok: true, intent: null });
    expect(
      parseBulkCommissionIntent({
        commission_type: 'percent',
        default_rate: undefined,
      }),
    ).toEqual({ ok: true, intent: null });
  });

  it('percent > 100 → error', () => {
    expect(
      parseBulkCommissionIntent({
        commission_type: 'percent',
        default_rate: 101,
      }),
    ).toEqual({
      ok: false,
      reason: 'percent_default_rate_must_be_0_to_100',
    });
  });

  it('percent 0–100 with optional max_rate + currency', () => {
    expect(
      parseBulkCommissionIntent({
        commission_type: 'percent',
        default_rate: 10,
        max_rate: 15,
        currency: 'thb',
      }),
    ).toEqual({
      ok: true,
      intent: {
        type: 'percent',
        defaultRate: 10,
        maxRate: 15,
        currency: 'THB',
      },
    });
  });

  it('flat intent carries its currency (#5176: a flat row needs one)', () => {
    expect(
      parseBulkCommissionIntent({
        commission_type: 'flat',
        default_rate: 12,
        currency: 'USD',
      }),
    ).toEqual({
      ok: true,
      intent: { type: 'flat', defaultRate: 12, currency: 'USD' },
    });
  });

  it('rejects unknown commission_type', () => {
    expect(
      parseBulkCommissionIntent({
        commission_type: 'cpa',
        default_rate: 5,
      }),
    ).toEqual({
      ok: false,
      reason: 'commission_type_must_be_percent_or_flat',
    });
  });
});

describe('buildBulkCommissionPatch', () => {
  it('percent → only default in commissions; max_rate stays metadata', () => {
    expect(
      buildBulkCommissionPatch(
        { type: 'percent', defaultRate: 10, maxRate: 15 },
        30,
      ),
    ).toEqual({
      ok: true,
      type: 'percent',
      commissions: [{ Commission: '10%' }],
      commission_store: 7,
      fee_percent: 30,
      max_rate: 15,
    });
  });

  // #5126 / #4939 AC 9: the member rate comes from the partner rate as stored
  // (cut to 2 decimals), so it is never above partner x (1 - fee), cut. From
  // the uncut 4.259 it was cut(2.9813) = 2.98, 0.01 above the 2.97 limit.
  it('percent → member rate from the stored, cut partner rate (4.259% at 30% → 4.25% and 2.97)', () => {
    const built = buildBulkCommissionPatch(
      { type: 'percent', defaultRate: 4.259 },
      30,
    );
    expect(built).toEqual({
      ok: true,
      type: 'percent',
      commissions: [{ Commission: '4.25%' }],
      commission_store: 2.97,
      fee_percent: 30,
    });
  });

  it('percent → the member rate is exactly the member-rate rule limit of the stored partner rate', () => {
    for (const fee of [0, 25, 30, 33.3]) {
      for (const rate of [0.019, 1.059, 4.259, 9.1, 12.345, 99.999]) {
        const built = buildBulkCommissionPatch(
          { type: 'percent', defaultRate: rate },
          fee,
        );
        if (!built.ok || built.type !== 'percent') throw new Error('percent');
        const stored = parsePartnerRate(built.commissions[0]?.Commission);
        expect(stored?.kind).toBe('percent');
        expect(built.commission_store).toBe(
          memberCeiling(stored?.value ?? Number.NaN, fee),
        );
      }
    }
  });

  it('flat → commissions with currency, no commission_store, flat – manual note', () => {
    expect(
      buildBulkCommissionPatch(
        { type: 'flat', defaultRate: 12, currency: 'USD' },
        30,
      ),
    ).toEqual({
      ok: true,
      type: 'flat',
      // #5176: `CCC n.nn`, the amount form the member-rate rule reads.
      commissions: [{ Commission: 'USD 12.00' }],
      commission_store: undefined,
      fee_percent: 30,
      note: 'flat – manual',
    });
  });
});

/*
 * #5176 (review L5 of #5142): the partner terms a CSV row stores must read
 * the same way in the member-rate rule (`member-rate-rule.ts`), or a save on
 * that programme is checked against the wrong limit once
 * MEMBER_RATE_CEILING_REFUSE_ENABLED is `1`. The rule reads an amount only as
 * `CCC n` (`USD 9.10`), and a percent on an Impact row only with its sign
 * (#5491 review round 2).
 */
describe('a CSV row`s partner terms, as the member-rate rule reads them (#5176)', () => {
  /** CSV columns → what the import would store in `commissions`, or why not. */
  function storedTerms(row: {
    commission_type: string;
    default_rate: number;
    currency?: string;
  }): Array<{ Commission: string }> | string {
    const parsed = parseBulkCommissionIntent(row);
    if (parsed.ok === false) return parsed.reason;
    if (!parsed.intent) return 'no change';
    const built = buildBulkCommissionPatch(parsed.intent, 30);
    return built.ok === false ? built.reason : built.commissions;
  }

  it('given a flat 5 with no currency > then the row is refused and stores nothing, so no 5% partner rate is invented', () => {
    expect(storedTerms({ commission_type: 'flat', default_rate: 5 })).toBe(
      'flat_currency_must_be_3_letter_code',
    );
    // Before #5176 it stored "5", and those rows keep it. The rule read it as
    // a 5% partner rate, so a 4% Cashback on that programme was refused
    // against a 3.5% limit. Impact writes a percent with its sign, so since
    // #5491 a value without % on its row is no percent: the Cashback is
    // checked by hand, never refused against a limit from a flat amount.
    const legacy = {
      source: 'impact',
      commissions: [{ Commission: '5' }],
      commission_store: 4,
    };
    expect(
      memberRateRefusals({ source: 'impact', commission_store: 0 }, legacy, 30)
        .refusals,
    ).toEqual([]);
    expect(classifyMemberRates(legacy, 30).status).toBe('not_checkable');
  });

  it.each([['US$'], ['baht'], ['  '], ['USDT']])(
    'given a flat amount with currency %j > then the row is refused',
    (currency) => {
      expect(
        storedTerms({ commission_type: 'flat', default_rate: 5, currency }),
      ).toBe('flat_currency_must_be_3_letter_code');
    },
  );

  it('given a flat intent with no currency that reaches the build > then nothing is built', () => {
    expect(
      buildBulkCommissionPatch({ type: 'flat', defaultRate: 5 }, 30),
    ).toEqual({ ok: false, reason: 'flat_currency_must_be_3_letter_code' });
  });

  it('given a flat 9.1 USD > then it stores "USD 9.10", which the rule reads as a USD 9.10 partner amount (limit USD 6.37)', () => {
    const terms = storedTerms({
      commission_type: 'flat',
      default_rate: 9.1,
      currency: 'usd',
    });
    expect(terms).toEqual([{ Commission: 'USD 9.10' }]);

    const plan = (amount: number) => ({
      source: 'impact',
      commissions: terms,
      product_type: [
        { name: '1-month plan', pay_in: 'cash', amount, currency: 'USD' },
      ],
    });
    const above = classifyMemberRates(plan(6.38), 30);
    expect(above.amount_ceilings).toEqual({ USD: 6.37 });
    expect(above.percent_ceiling).toBeNull();
    expect(above.status).toBe('over_ceiling');
    expect(classifyMemberRates(plan(6.37), 30).status).toBe('ok');
    // The USD protection (#4939 AC 2) now reaches flat CSV programmes.
    expect(memberRateRefusals(plan(6.37), plan(6.38), 30).refusals).toEqual([
      {
        field: 'product_type:1-month plan',
        member: 'USD 6.38',
        ceiling: 'USD 6.37',
      },
    ]);
  });

  it('given a flat 9.1 USD > then a Cashback percent on it has no partner percent to compare with and is never refused', () => {
    const terms = storedTerms({
      commission_type: 'flat',
      default_rate: 9.1,
      currency: 'USD',
    });
    const row = { source: 'impact', commissions: terms, commission_store: 4 };

    expect(classifyMemberRates(row, 30).status).toBe('not_checkable');
    expect(
      memberRateRefusals({ ...row, commission_store: 0 }, row, 30).refusals,
    ).toEqual([]);
  });

  it('given a percent 4.2 > then it still stores "4.2%" and the rule reads a 4.2% partner rate (limit 2.94%)', () => {
    const terms = storedTerms({
      commission_type: 'percent',
      default_rate: 4.2,
    });
    expect(terms).toEqual([{ Commission: '4.2%' }]);

    const check = classifyMemberRates(
      { source: 'impact', commissions: terms, commission_store: 2.94 },
      30,
    );
    expect(check.percent_ceiling).toBe(2.94);
    expect(check.amount_ceilings).toEqual({});
    expect(check.status).toBe('ok');
  });
});
