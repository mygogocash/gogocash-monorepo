import {
  cappedConversionNet,
  DEFAULT_MAX_CAP_ENFORCE_FROM,
  effectiveMaxCap,
  isConfiguredMaxCap,
  PURCHASE_TERMS_NET_FIELDS,
  purchaseTermsFieldsOf,
  purchaseTermsNet,
  resolveMaxCapEnforceFrom,
  storedPurchaseTerms,
  storedTermsCapIsOff,
} from './withdraw-conversion-cap';

// prod-readiness F7: the withdrawal balance gate must compute a conversion's
// net the same way the customer display does — subtract the system fee, then
// cap at the PER-OFFER max_cap — not cap at the flat global fee.max_cap.
describe('cappedConversionNet (F7 per-offer cap, fee-first)', () => {
  it('caps after the fee at the per-offer max_cap', () => {
    // payout 500, 10% fee => 450 after fee; per-offer cap 10 => 10.
    // (The old gate capped at the global cap BEFORE the fee => 450: over-credit.)
    expect(cappedConversionNet(500, 10, 10)).toBe(10);
  });

  it('leaves an under-cap conversion at payout-minus-fee (unchanged)', () => {
    expect(cappedConversionNet(50, 10, 1000)).toBe(45);
  });

  it('a conversion whose after-fee payout equals the cap is unchanged', () => {
    expect(cappedConversionNet(100, 10, 90)).toBe(90);
  });

  it('with zero fee, returns min(payout, cap)', () => {
    expect(cappedConversionNet(500, 0, 10)).toBe(10);
    expect(cappedConversionNet(5, 0, 10)).toBe(5);
  });

  it('#998 > given Infinity maxCap > then returns fee-only net (70/30 style)', () => {
    // payout 100, system 30% → user 70; Infinity means no Max cap.
    expect(cappedConversionNet(100, 30, Number.POSITIVE_INFINITY)).toBe(70);
  });

  it('#3106 > stays uncut: a purchase without saved terms keeps its exact amount', () => {
    // 50.935 x 0.7 = 35.6545. The cut belongs to purchases with saved terms
    // only, so nothing a member already has moves.
    expect(cappedConversionNet(50.935, 30, Number.POSITIVE_INFINITY)).toBe(
      50.935 - (50.935 * 30) / 100,
    );
    expect(cappedConversionNet(24.958, 0, Number.POSITIVE_INFINITY)).toBe(
      24.958,
    );
  });
});

describe('purchase-time terms (#3106)', () => {
  it('reads the saved fee and cap; no cap saved means no cap', () => {
    expect(
      storedPurchaseTerms({ terms_fee_percent: 30, terms_max_cap: 50 }, 1000),
    ).toEqual({ feeSystemPercent: 30, maxCap: 50 });
    expect(storedPurchaseTerms({ terms_fee_percent: 30 }, 1000)).toEqual({
      feeSystemPercent: 30,
      maxCap: Number.POSITIVE_INFINITY,
    });
  });

  it('a saved cap of 0 is Off: the global limit applies (#2837 / D1)', () => {
    const terms = storedPurchaseTerms(
      { terms_fee_percent: 30, terms_max_cap: 0 },
      1000,
    );
    expect(terms).toEqual({ feeSystemPercent: 30, maxCap: 1000 });
    expect(purchaseTermsNet(100, terms!)).toBe(70);
    // Same answer as the live rule for a 0 cap.
    expect(
      cappedConversionNet(
        100,
        30,
        effectiveMaxCap({
          datetimeConversion: new Date('2026-09-01T00:00:00.000Z'),
          cutoff: DEFAULT_MAX_CAP_ENFORCE_FROM,
          offerMaxCap: 0,
          feeMaxCap: 1000,
        }),
      ),
    ).toBe(70);
  });

  it('is null for a purchase stored before #3106 (or unreadable terms)', () => {
    expect(storedPurchaseTerms({}, 1000)).toBeNull();
    expect(storedPurchaseTerms(null, 1000)).toBeNull();
    expect(storedPurchaseTerms({ terms_max_cap: 50 }, 1000)).toBeNull();
    expect(storedPurchaseTerms({ terms_fee_percent: '30' }, 1000)).toBeNull();
    expect(
      storedPurchaseTerms({ terms_fee_percent: Number.NaN }, 1000),
    ).toBeNull();
  });

  it('pays payout x (1 - fee) -> Max cap -> cut to 2 decimals', () => {
    const noCap = { feeSystemPercent: 30, maxCap: Number.POSITIVE_INFINITY };
    // 50.935 x 0.7 = 35.6545 → 35.65 (a round would pay 35.66).
    expect(purchaseTermsNet(50.935, noCap)).toBe(35.65);
    // The cap applies before the cut: 35.6545 capped at 20.555 → 20.55.
    expect(
      purchaseTermsNet(50.935, { feeSystemPercent: 30, maxCap: 20.555 }),
    ).toBe(20.55);
    expect(purchaseTermsNet(24.958, { ...noCap, feeSystemPercent: 0 })).toBe(
      24.95,
    );
    expect(
      purchaseTermsNet(97.87000000000012, { ...noCap, feeSystemPercent: 0 }),
    ).toBe(97.87);
    // 9.1 x 0.7 = 6.369999999999999: the float guard keeps the satang.
    expect(purchaseTermsNet(9.1, noCap)).toBe(6.37);
  });

  it('never pays more than the uncut amount, and less by under one satang', () => {
    for (let cents = 1; cents <= 5000; cents += 7) {
      const payout = cents / 100 + 0.0049;
      const live = cappedConversionNet(payout, 30, Number.POSITIVE_INFINITY);
      const cut = purchaseTermsNet(payout, {
        feeSystemPercent: 30,
        maxCap: Number.POSITIVE_INFINITY,
      });
      expect(cut).toBeLessThanOrEqual(live + 1e-9);
      expect(live - cut).toBeLessThan(0.01);
    }
  });

  it('hands over only the saved fields, and nothing for an old purchase', () => {
    expect(
      purchaseTermsFieldsOf({
        terms_fee_percent: 30,
        terms_max_cap: 50,
        payout: 100,
      } as never),
    ).toEqual({ terms_fee_percent: 30, terms_max_cap: 50 });
    expect(purchaseTermsFieldsOf({ payout: 100 } as never)).toBeUndefined();
    expect(purchaseTermsFieldsOf(undefined)).toBeUndefined();
  });

  it('hands over the locked cashback with the saved terms, and projects it (#3106 lock)', () => {
    expect(
      purchaseTermsFieldsOf({
        terms_fee_percent: 30,
        terms_max_cap: 50,
        locked_cashback: 28,
        payout: 30,
      } as never),
    ).toEqual({
      terms_fee_percent: 30,
      terms_max_cap: 50,
      locked_cashback: 28,
    });
    expect(
      Object.keys(
        purchaseTermsFieldsOf({ terms_fee_percent: 30, payout: 30 } as never) ??
          {},
      ),
    ).not.toContain('locked_cashback');
    expect(PURCHASE_TERMS_NET_FIELDS).toContain('locked_cashback');
  });
});

describe('a Max cap of 0 or below is Off (#2837 / D1)', () => {
  it('isConfiguredMaxCap is true only for a finite number above 0', () => {
    expect(isConfiguredMaxCap(0.01)).toBe(true);
    expect(isConfiguredMaxCap(50)).toBe(true);
    expect(isConfiguredMaxCap(0)).toBe(false);
    expect(isConfiguredMaxCap(-1)).toBe(false);
    expect(isConfiguredMaxCap(Number.NaN)).toBe(false);
    expect(isConfiguredMaxCap(Number.POSITIVE_INFINITY)).toBe(false);
    expect(isConfiguredMaxCap('50')).toBe(false);
    expect(isConfiguredMaxCap(null)).toBe(false);
  });

  it('after the cutoff, a cap of 0, a negative cap and no cap all read as the global limit', () => {
    const base = {
      datetimeConversion: new Date('2026-08-01T00:00:00.000Z'),
      cutoff: DEFAULT_MAX_CAP_ENFORCE_FROM,
      feeMaxCap: 1000,
    };
    expect(effectiveMaxCap({ ...base, offerMaxCap: 0 })).toBe(1000);
    expect(effectiveMaxCap({ ...base, offerMaxCap: -5 })).toBe(1000);
    expect(effectiveMaxCap({ ...base, offerMaxCap: null })).toBe(1000);
    expect(effectiveMaxCap({ ...base, offerMaxCap: 50 })).toBe(50);
  });

  it('before the cutoff, a shop cap of 0 still leaves the purchase uncapped', () => {
    expect(
      effectiveMaxCap({
        datetimeConversion: new Date('2026-01-22T00:00:00.000Z'),
        cutoff: DEFAULT_MAX_CAP_ENFORCE_FROM,
        offerMaxCap: 0,
        feeMaxCap: 1000,
      }),
    ).toBe(Number.POSITIVE_INFINITY);
  });

  it('a stored cap of 0 or below reads as the global limit, so the net is min(net, limit)', () => {
    const zero = storedPurchaseTerms(
      { terms_fee_percent: 30, terms_max_cap: 0 },
      100,
    );
    expect(zero?.maxCap).toBe(100);
    expect(purchaseTermsNet(2000, zero!)).toBe(100);
    expect(
      storedPurchaseTerms({ terms_fee_percent: 30, terms_max_cap: -5 }, 100)
        ?.maxCap,
    ).toBe(100);
  });

  it('a stored cap above 0 wins; no stored cap is uncapped; no stored fee is null', () => {
    expect(
      storedPurchaseTerms({ terms_fee_percent: 30, terms_max_cap: 80 }, 100)
        ?.maxCap,
    ).toBe(80);
    expect(storedPurchaseTerms({ terms_fee_percent: 30 }, 100)?.maxCap).toBe(
      Number.POSITIVE_INFINITY,
    );
    expect(storedPurchaseTerms({ terms_max_cap: 80 }, 100)).toBeNull();
  });

  it('storedTermsCapIsOff is true only for a stored fee with a stored cap at or below 0', () => {
    expect(
      storedTermsCapIsOff({ terms_fee_percent: 30, terms_max_cap: 0 }),
    ).toBe(true);
    expect(
      storedTermsCapIsOff({ terms_fee_percent: 30, terms_max_cap: -5 }),
    ).toBe(true);
    expect(
      storedTermsCapIsOff({ terms_fee_percent: 30, terms_max_cap: 80 }),
    ).toBe(false);
    expect(storedTermsCapIsOff({ terms_fee_percent: 30 })).toBe(false);
    expect(storedTermsCapIsOff({ terms_max_cap: 0 })).toBe(false);
    expect(storedTermsCapIsOff(null)).toBe(false);
  });
});

describe('an Off cap with no readable global limit pays nothing (#2837 / D1)', () => {
  const base = {
    datetimeConversion: new Date('2026-08-01T00:00:00.000Z'),
    cutoff: DEFAULT_MAX_CAP_ENFORCE_FROM,
  };

  it.each([Number.NaN, Number.POSITIVE_INFINITY])(
    'a shop cap of 0 or below pays 0 when the global limit is %p',
    (feeMaxCap) => {
      expect(effectiveMaxCap({ ...base, offerMaxCap: 0, feeMaxCap })).toBe(0);
      expect(effectiveMaxCap({ ...base, offerMaxCap: -5, feeMaxCap })).toBe(0);
    },
  );

  it('a positive shop cap still applies with no readable global limit', () => {
    expect(
      effectiveMaxCap({ ...base, offerMaxCap: 50, feeMaxCap: Number.NaN }),
    ).toBe(50);
  });

  it('a missing shop cap keeps the global limit, even when it is not finite', () => {
    expect(
      effectiveMaxCap({
        ...base,
        offerMaxCap: null,
        feeMaxCap: Number.POSITIVE_INFINITY,
      }),
    ).toBe(Number.POSITIVE_INFINITY);
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY])(
    'a stored cap of 0 or below pays 0 when the global limit is %p',
    (feeMaxCap) => {
      expect(
        storedPurchaseTerms(
          { terms_fee_percent: 30, terms_max_cap: 0 },
          feeMaxCap,
        ),
      ).toEqual({ feeSystemPercent: 30, maxCap: 0 });
      expect(
        storedPurchaseTerms(
          { terms_fee_percent: 30, terms_max_cap: -5 },
          feeMaxCap,
        )?.maxCap,
      ).toBe(0);
    },
  );
});

describe('resolveMaxCapEnforceFrom (#998 disclosure cutoff)', () => {
  it('defaults to #955 customer Max-cap disclosure merge time', () => {
    expect(resolveMaxCapEnforceFrom(undefined).toISOString()).toBe(
      DEFAULT_MAX_CAP_ENFORCE_FROM.toISOString(),
    );
    expect(DEFAULT_MAX_CAP_ENFORCE_FROM.toISOString()).toBe(
      '2026-07-26T16:02:40.000Z',
    );
  });

  it('parses a valid ISO override', () => {
    expect(
      resolveMaxCapEnforceFrom('2026-08-01T00:00:00.000Z').toISOString(),
    ).toBe('2026-08-01T00:00:00.000Z');
  });

  it('falls back to the default when the override is invalid', () => {
    expect(resolveMaxCapEnforceFrom('not-a-date').toISOString()).toBe(
      DEFAULT_MAX_CAP_ENFORCE_FROM.toISOString(),
    );
    expect(resolveMaxCapEnforceFrom('').toISOString()).toBe(
      DEFAULT_MAX_CAP_ENFORCE_FROM.toISOString(),
    );
  });
});

describe('effectiveMaxCap (#998 grandfather before disclosure)', () => {
  const cutoff = DEFAULT_MAX_CAP_ENFORCE_FROM;

  it('before cutoff > ignores offer and fee max_cap (fee-only path)', () => {
    expect(
      effectiveMaxCap({
        datetimeConversion: new Date('2026-01-22T00:00:00.000Z'),
        cutoff,
        offerMaxCap: 50,
        feeMaxCap: 1000,
      }),
    ).toBe(Number.POSITIVE_INFINITY);
  });

  it('on/after cutoff > uses offer.max_cap ?? fee.max_cap', () => {
    expect(
      effectiveMaxCap({
        datetimeConversion: cutoff,
        cutoff,
        offerMaxCap: 50,
        feeMaxCap: 1000,
      }),
    ).toBe(50);
    expect(
      effectiveMaxCap({
        datetimeConversion: new Date('2026-07-27T00:00:00.000Z'),
        cutoff,
        offerMaxCap: undefined,
        feeMaxCap: 1000,
      }),
    ).toBe(1000);
  });

  it('on/after cutoff > given an offer cap of 0 > then the global limit applies and the wallet net is 70 (#2837 / D1)', () => {
    const cap = effectiveMaxCap({
      datetimeConversion: new Date('2026-08-01T00:00:00.000Z'),
      cutoff,
      offerMaxCap: 0,
      feeMaxCap: 1000,
    });
    expect(cap).toBe(1000);
    expect(cappedConversionNet(100, 30, cap)).toBe(70);
  });

  /*
   * SEC-9 — a missing or unreadable purchase time used to read as
   * "pre-disclosure", so the row escaped Max cap entirely. The exemption is a
   * promise about purchases made before the cap was shown; a row that cannot
   * show it qualifies falls back to when we first stored it, and with neither
   * it is capped.
   */
  it('missing or invalid datetime, first stored after the cutoff > applies the Max cap (SEC-9)', () => {
    const storedAfter = new Date('2026-10-01T00:00:00.000Z');
    expect(
      effectiveMaxCap({
        datetimeConversion: undefined,
        firstStoredAt: storedAfter,
        cutoff,
        offerMaxCap: 50,
        feeMaxCap: 1000,
      }),
    ).toBe(50);
    expect(
      effectiveMaxCap({
        datetimeConversion: 'not-a-date',
        firstStoredAt: storedAfter,
        cutoff,
        offerMaxCap: 50,
        feeMaxCap: 1000,
      }),
    ).toBe(50);
  });

  it('missing datetime, first stored before the cutoff > stays grandfathered (SEC-9)', () => {
    expect(
      effectiveMaxCap({
        datetimeConversion: null,
        firstStoredAt: new Date('2026-06-01T00:00:00.000Z'),
        cutoff,
        offerMaxCap: 50,
        feeMaxCap: 1000,
      }),
    ).toBe(Number.POSITIVE_INFINITY);
  });

  it('no readable purchase time and no stored time > applies the Max cap (fails closed, SEC-9)', () => {
    expect(
      effectiveMaxCap({
        datetimeConversion: undefined,
        cutoff,
        offerMaxCap: 50,
        feeMaxCap: 1000,
      }),
    ).toBe(50);
    expect(
      effectiveMaxCap({
        datetimeConversion: 'not-a-date',
        firstStoredAt: 'also-not-a-date',
        cutoff,
        offerMaxCap: undefined,
        feeMaxCap: 1000,
      }),
    ).toBe(1000);
  });

  it('a readable purchase time wins over the stored time > a late-ingested pre-cutoff purchase stays grandfathered', () => {
    // The reconciliation pull still brings in June purchases today. Their
    // purchase time, not our first-seen time, decides the exemption.
    expect(
      effectiveMaxCap({
        datetimeConversion: new Date('2026-06-15T00:00:00.000Z'),
        firstStoredAt: new Date('2026-10-10T00:00:00.000Z'),
        cutoff,
        offerMaxCap: 50,
        feeMaxCap: 1000,
      }),
    ).toBe(Number.POSITIVE_INFINITY);
  });

  it('pre-cutoff end-to-end > fee-only net even when caps are set', () => {
    const maxCap = effectiveMaxCap({
      datetimeConversion: new Date('2026-01-22T12:00:00.000Z'),
      cutoff,
      offerMaxCap: 50,
      feeMaxCap: 1000,
    });
    expect(cappedConversionNet(100, 30, maxCap)).toBe(70);
  });
});

/*
 * SEC-9 — every Mongo-side copy of the cutoff decision must use the shared
 * expression. A hand-rolled `$ifNull: ['$datetime_conversion', new Date(0)]`
 * reads an undated row as pre-disclosure, so that screen would show more than
 * the member can withdraw.
 */
describe('Max cap time in aggregations (SEC-9)', () => {
  const { readFileSync } =
    jest.requireActual<typeof import('node:fs')>('node:fs');
  const { resolve } =
    jest.requireActual<typeof import('node:path')>('node:path');
  const source = (relative: string) =>
    readFileSync(resolve(__dirname, '..', relative), 'utf8');

  const epochFallback =
    /\$ifNull:\s*\[\s*'\$datetime_conversion',\s*new Date\(0\)\s*\]/;

  it('the shared payoutNew stages judge the cutoff with conversionCapTimeExpression, never an epoch fallback', () => {
    const text = source('withdraw/conversion-payout-stages.ts');
    expect(text).toContain('conversionCapTimeExpression()');
    expect(text).not.toMatch(epochFallback);
  });

  // #2848: the wallet, the customer purchase list and the admin conversion
  // list all take payoutNew from that one builder.
  it.each([
    'withdraw/withdraw-store.mongo.adapter.ts',
    'involve/involve-read.mongo.adapter.ts',
    'admin/admin-conversion.mongo.adapter.ts',
  ])(
    '%s builds payoutNew from the shared stages, never an epoch fallback',
    (file) => {
      const text = source(file);
      expect(text).toContain('buildConversionPayoutStages(');
      expect(text).not.toMatch(epochFallback);
    },
  );
});
