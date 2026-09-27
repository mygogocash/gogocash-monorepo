import {
  cappedConversionNet,
  DEFAULT_MAX_CAP_ENFORCE_FROM,
  effectiveMaxCap,
  isOfferMaxCapSet,
  resolveMaxCapEnforceFrom,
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

  it('missing or invalid datetime > treats as pre-cutoff (no Max cap)', () => {
    expect(
      effectiveMaxCap({
        datetimeConversion: undefined,
        cutoff,
        offerMaxCap: 50,
        feeMaxCap: 1000,
      }),
    ).toBe(Number.POSITIVE_INFINITY);
    expect(
      effectiveMaxCap({
        datetimeConversion: 'not-a-date',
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

// #2837: save paths stored 0 for "no cap" and the customer app shows 0 as no
// cap. A cap of 0 must fall back to the global cap, not pay 0 cashback.
describe('effectiveMaxCap (#2837 offer cap of 0 is Off)', () => {
  const cutoff = DEFAULT_MAX_CAP_ENFORCE_FROM;
  const afterCutoff = new Date('2026-08-01T00:00:00.000Z');

  it('isOfferMaxCapSet > only a finite cap above 0 counts as set', () => {
    expect(isOfferMaxCapSet(50)).toBe(true);
    expect(isOfferMaxCapSet(0.01)).toBe(true);
    expect(isOfferMaxCapSet(0)).toBe(false);
    expect(isOfferMaxCapSet(-5)).toBe(false);
    expect(isOfferMaxCapSet(Number.NaN)).toBe(false);
    expect(isOfferMaxCapSet(null)).toBe(false);
    expect(isOfferMaxCapSet(undefined)).toBe(false);
  });

  it.each([0, -1])(
    'on/after cutoff > given offer cap %p > then uses the global cap',
    (offerMaxCap) => {
      expect(
        effectiveMaxCap({
          datetimeConversion: afterCutoff,
          cutoff,
          offerMaxCap,
          feeMaxCap: 1000,
        }),
      ).toBe(1000);
    },
  );

  it('end-to-end > a cap-0 purchase pays the after-fee amount up to the global cap', () => {
    const maxCap = effectiveMaxCap({
      datetimeConversion: afterCutoff,
      cutoff,
      offerMaxCap: 0,
      feeMaxCap: 1000,
    });
    // payout 100, 30% fee → 70, below the 1000 global cap.
    expect(cappedConversionNet(100, 30, maxCap)).toBe(70);
    // payout 5000, 30% fee → 3500, capped at the 1000 global cap.
    expect(cappedConversionNet(5000, 30, maxCap)).toBe(1000);
  });
});
