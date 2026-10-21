import {
  cappedConversionNet,
  DEFAULT_MAX_CAP_ENFORCE_FROM,
  effectiveMaxCap,
  purchaseTermsFieldsOf,
  purchaseTermsNet,
  resolveMaxCapEnforceFrom,
  storedPurchaseTerms,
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
      storedPurchaseTerms({ terms_fee_percent: 30, terms_max_cap: 50 }),
    ).toEqual({ feeSystemPercent: 30, maxCap: 50 });
    expect(storedPurchaseTerms({ terms_fee_percent: 30 })).toEqual({
      feeSystemPercent: 30,
      maxCap: Number.POSITIVE_INFINITY,
    });
  });

  it('a saved cap of 0 is a cap, as in main (#2844 undecided)', () => {
    const terms = storedPurchaseTerms({
      terms_fee_percent: 30,
      terms_max_cap: 0,
    });
    expect(terms).toEqual({ feeSystemPercent: 30, maxCap: 0 });
    expect(purchaseTermsNet(100, terms!)).toBe(0);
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
    ).toBe(0);
  });

  it('is null for a purchase stored before #3106 (or unreadable terms)', () => {
    expect(storedPurchaseTerms({})).toBeNull();
    expect(storedPurchaseTerms(null)).toBeNull();
    expect(storedPurchaseTerms({ terms_max_cap: 50 })).toBeNull();
    expect(storedPurchaseTerms({ terms_fee_percent: '30' })).toBeNull();
    expect(storedPurchaseTerms({ terms_fee_percent: Number.NaN })).toBeNull();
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

  it('on/after cutoff > given an offer cap of 0 > then the cap stays 0 and the wallet net is 0 (main today; #2844 undecided)', () => {
    // The brand-page port (#2850) deliberately leaves the "0 means Off"
    // change out: only #2844 may make those purchases payable.
    const cap = effectiveMaxCap({
      datetimeConversion: new Date('2026-08-01T00:00:00.000Z'),
      cutoff,
      offerMaxCap: 0,
      feeMaxCap: 1000,
    });
    expect(cap).toBe(0);
    expect(cappedConversionNet(100, 30, cap)).toBe(0);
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
    'withdraw/withdraw.service.ts',
    'involve/involve.service.ts',
    'admin/admin.service.ts',
  ])(
    '%s builds payoutNew from the shared stages, never an epoch fallback',
    (file) => {
      const text = source(file);
      expect(text).toContain('buildConversionPayoutStages(');
      expect(text).not.toMatch(epochFallback);
    },
  );
});
