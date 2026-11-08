import {
  BAND_DEFERRED_BASES,
  FALLBACK_FX_BAND_FACTOR,
  FALLBACK_FX_MAX_JUMP,
  fallbackFxRateBand,
  screenFallbackFxRates,
} from './fallback-fx-sanity';

describe('fallback FX sanity checks (#5862 F-M3)', () => {
  it('bands every currency the fallback serves, and no other', () => {
    for (const code of [
      'THB',
      'MYR',
      'SGD',
      'PHP',
      'IDR',
      'VND',
      'LAK',
      'KHR',
      'TWD',
    ]) {
      expect(fallbackFxRateBand(code, 'USD')).not.toBeNull();
      expect(fallbackFxRateBand('USD', code)).not.toBeNull();
    }
    for (const code of ['EUR', 'JPY', 'CNY', 'MMK', '']) {
      expect(fallbackFxRateBand(code, 'USD')).toBeNull();
      expect(fallbackFxRateBand('USD', code)).toBeNull();
    }
  });

  it('checks a rate to USD at reference / 3 to reference x 3', () => {
    const band = fallbackFxRateBand('VND', 'USD');
    // Reference 0.0014 THB at 35 THB per USD: 0.00004 USD per VND.
    expect(band?.min).toBeCloseTo(0.00004 / FALLBACK_FX_BAND_FACTOR, 12);
    expect(band?.max).toBeCloseTo(0.00004 * FALLBACK_FX_BAND_FACTOR, 12);
  });

  it('reads codes with stray spaces or in lower case', () => {
    expect(fallbackFxRateBand(' vnd ', 'usd')).toEqual(
      fallbackFxRateBand('VND', 'USD'),
    );
  });

  it('refuses a unit slip of 100 or 1,000 either way on every banded rate, and keeps the reference', () => {
    const references: Record<string, number> = {
      MYR: 0.2,
      SGD: 27 / 35,
      PHP: 0.6 / 35,
      IDR: 0.002 / 35,
      VND: 0.00004,
      LAK: 0.0017 / 35,
      KHR: 0.0086 / 35,
      TWD: 0.03,
    };
    for (const [code, usd] of Object.entries(references)) {
      for (const slip of [100, 1_000]) {
        const screened = screenFallbackFxRates(
          code,
          { USD: usd * slip, EUR: 1 },
          null,
        );
        expect(screened.rates).toEqual({ EUR: 1 });
        expect(screened.refused).toEqual([
          expect.objectContaining({ code: 'USD', reason: 'outside_band' }),
        ]);
        expect(
          screenFallbackFxRates(code, { USD: usd / slip }, null).rates,
        ).toEqual({});
      }
      expect(screenFallbackFxRates(code, { USD: usd }, null)).toEqual({
        rates: { USD: usd },
        refused: [],
      });
    }
  });

  it('refuses a unit slip on a rate to THB, from USD or from another currency', () => {
    expect(screenFallbackFxRates('USD', { THB: 3_500 }, null).rates).toEqual(
      {},
    );
    expect(screenFallbackFxRates('USD', { THB: 0.35 }, null).rates).toEqual({});
    expect(screenFallbackFxRates('USD', { THB: 35 }, null).rates).toEqual({
      THB: 35,
    });
    expect(screenFallbackFxRates('VND', { THB: 1.4 }, null).rates).toEqual({});
  });

  it('holds the THB table to the jump guard only, until the founder-locked PR bands it (#5862)', () => {
    expect([...BAND_DEFERRED_BASES]).toEqual(['THB']);
    // No band yet: a founder-locked withdraw spec feeds the THB table 1 USD.
    expect(screenFallbackFxRates('THB', { USD: 1 }, null).refused).toEqual([]);
    expect(
      screenFallbackFxRates('THB', { USD: 1 }, { USD: 0.0286 }).refused,
    ).toEqual([expect.objectContaining({ code: 'USD', reason: 'jumped' })]);
  });

  it('accepts a real move that keeps each currency inside its band, even on a cross', () => {
    // VND down 2.5x and THB up 2.5x against USD: VND to THB moved 6.25x.
    const vndUsd = 0.00004 / 2.5;
    const thbUsd = (1 / 35) * 2.5;
    expect(
      screenFallbackFxRates('VND', { USD: vndUsd, THB: vndUsd / thbUsd }, null)
        .refused,
    ).toEqual([]);
  });

  it('leaves the base itself and unbanded codes alone', () => {
    expect(
      screenFallbackFxRates('VND', { VND: 1, EUR: 123, USD: 0.00004 }, null),
    ).toEqual({ rates: { VND: 1, EUR: 123, USD: 0.00004 }, refused: [] });
  });

  it('refuses a move of more than 20% from the last good rate, either way, and keeps one of 20% or less', () => {
    const lastGood = { USD: 0.2, THB: 7, SGD: 0.155 };
    const screened = screenFallbackFxRates(
      'MYR',
      { USD: 0.2 * 1.21, THB: 7 * 0.79, SGD: 0.155 * 1.19 },
      lastGood,
    );
    expect(Object.keys(screened.rates)).toEqual(['SGD']);
    expect(screened.refused.map((r) => [r.code, r.reason])).toEqual([
      ['USD', 'jumped'],
      ['THB', 'jumped'],
    ]);
    expect(FALLBACK_FX_MAX_JUMP).toBe(0.2);
  });

  it('applies only the band when the last good table has no such rate', () => {
    expect(
      screenFallbackFxRates('MYR', { USD: 0.3 }, { THB: 7 }).refused,
    ).toEqual([]);
  });
});
