import {
  configureFallbackFxScreenSink,
  FALLBACK_FX_BAND_FACTOR,
  FALLBACK_FX_MAX_JUMP,
  fallbackFxRateBand,
  refusedFallbackFxCurrency,
  reportFallbackFxScreen,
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

  it('puts the band edges at reference / 3 to x 3 to or from USD and / 9 to x 9 on a cross, as literal numbers (#5862 review R3)', () => {
    // VND to USD: reference 0.0014 THB at 35 THB per USD is 0.00004 USD.
    const vndUsd = fallbackFxRateBand('VND', 'USD');
    expect(vndUsd?.min).toBeCloseTo(0.000013333333, 12);
    expect(vndUsd?.max).toBeCloseTo(0.00012, 12);
    // MYR to USD: reference 0.2 USD.
    const myrUsd = fallbackFxRateBand('MYR', 'USD');
    expect(myrUsd?.min).toBeCloseTo(0.0666666667, 9);
    expect(myrUsd?.max).toBeCloseTo(0.6, 9);
    // USD to THB: reference 35 THB.
    const usdThb = fallbackFxRateBand('USD', 'THB');
    expect(usdThb?.min).toBeCloseTo(11.666666667, 8);
    expect(usdThb?.max).toBeCloseTo(105, 8);
    // VND to THB, a cross: reference 0.0014 THB.
    const vndThb = fallbackFxRateBand('VND', 'THB');
    expect(vndThb?.min).toBeCloseTo(0.0001555555556, 12);
    expect(vndThb?.max).toBeCloseTo(0.0126, 12);
    expect(FALLBACK_FX_BAND_FACTOR).toBe(3);
  });

  it('keeps a rate just inside each band edge and refuses one just outside it (#5862 review R3)', () => {
    const kept = (base: string, target: string, rate: number): boolean =>
      target in screenFallbackFxRates(base, { [target]: rate }, null).rates;
    // base, target, then rates just below the low edge, just above it, just
    // below the high edge and just above it.
    const cases: [string, string, number, number, number, number][] = [
      ['VND', 'USD', 0.0000133, 0.0000134, 0.000119, 0.000121],
      ['MYR', 'USD', 0.0666, 0.0667, 0.599, 0.601],
      ['USD', 'THB', 11.6, 11.7, 104.9, 105.1],
      ['VND', 'THB', 0.000155, 0.000156, 0.0125, 0.0127],
    ];
    for (const [base, target, ...rates] of cases) {
      expect([
        base,
        target,
        ...rates.map((r) => kept(base, target, r)),
      ]).toEqual([base, target, false, true, true, false]);
    }
  });

  it('refuses a unit slip of 100 on a cross, VND to THB at 0.14 or 0.000014 (#5862 review R3)', () => {
    expect(screenFallbackFxRates('VND', { THB: 0.14 }, null)).toEqual({
      rates: {},
      refused: [
        expect.objectContaining({ code: 'THB', reason: 'outside_band' }),
      ],
      checked: [],
    });
    expect(screenFallbackFxRates('VND', { THB: 0.000014 }, null).rates).toEqual(
      {},
    );
  });

  it('reads codes with stray spaces or in lower case', () => {
    expect(fallbackFxRateBand(' vnd ', 'usd')).toEqual(
      fallbackFxRateBand('VND', 'USD'),
    );
  });

  it('refuses a unit slip of 100 or 1,000 either way on every banded rate, and keeps the reference', () => {
    const references: Record<string, number> = {
      THB: 1 / 35,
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
      // The band checked the kept rate (#5907 review L2).
      expect(screenFallbackFxRates(code, { USD: usd }, null)).toEqual({
        rates: { USD: usd },
        refused: [],
        checked: ['USD'],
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

  it('bands the THB table: a cold-start unit slip of 1 THB = 28.6 USD is refused, a plausible THB table is kept (#5862, #5869 review)', () => {
    // Unbanded, the #5869 review probe convertToUSD('THB', 1000) priced
    // 28,600 USD. With no last good table only the band can catch it.
    expect(
      screenFallbackFxRates('THB', { USD: 28.6, MYR: 0.135 }, null),
    ).toEqual({
      rates: { MYR: 0.135 },
      refused: [
        expect.objectContaining({
          code: 'USD',
          rate: 28.6,
          reason: 'outside_band',
        }),
      ],
      checked: ['MYR'],
    });
    // The old withdraw fixture's 1 THB = 1 USD is refused too.
    expect(screenFallbackFxRates('THB', { USD: 1 }, null).refused).toEqual([
      expect.objectContaining({ code: 'USD', reason: 'outside_band' }),
    ]);
    expect(
      screenFallbackFxRates('THB', { THB: 1, USD: 0.0286, MYR: 0.135 }, null),
    ).toEqual({
      rates: { THB: 1, USD: 0.0286, MYR: 0.135 },
      refused: [],
      checked: ['USD', 'MYR'],
    });
    // The withdraw spec's corrected table.
    expect(
      screenFallbackFxRates('THB', { THB: 36.5, USD: 0.0274 }, null).refused,
    ).toEqual([]);
  });

  it('still holds the THB table to the jump guard inside its band (#5862)', () => {
    expect(
      screenFallbackFxRates('THB', { USD: 0.04 }, { USD: 0.0286 }).refused,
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
    ).toEqual({
      rates: { VND: 1, EUR: 123, USD: 0.00004 },
      refused: [],
      checked: ['USD'],
    });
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

  it('keeps a move of exactly 20% either way and refuses one just past it (#5862 review R3)', () => {
    // 35 x 0.2 is exactly 7 in binary floating point, so 42 and 28 sit on the
    // edge itself: "more than 20%" is refused, 20% is kept.
    const lastGood = { THB: 35 };
    const jumped = [expect.objectContaining({ code: 'THB', reason: 'jumped' })];
    expect(screenFallbackFxRates('USD', { THB: 42 }, lastGood).refused).toEqual(
      [],
    );
    expect(screenFallbackFxRates('USD', { THB: 28 }, lastGood).refused).toEqual(
      [],
    );
    expect(
      screenFallbackFxRates('USD', { THB: 42.001 }, lastGood).refused,
    ).toEqual(jumped);
    expect(
      screenFallbackFxRates('USD', { THB: 27.999 }, lastGood).refused,
    ).toEqual(jumped);
  });

  it('applies only the band when the last good table has no such rate', () => {
    expect(
      screenFallbackFxRates('MYR', { USD: 0.3 }, { THB: 7 }).refused,
    ).toEqual([]);
  });
});

/**
 * #5862 (#5869 review R7): what one live screen tells the refusal alert. The
 * refusals go grouped by the currency they point at (#5907 review L1); a pair
 * that was checked and kept takes that pair off its episode. A pair nothing
 * checks says nothing either way.
 */
describe('reportFallbackFxScreen (#5869 review R7)', () => {
  const AT = new Date('2026-11-08T05:00:00.000Z');

  function sink() {
    const refused = jest.fn();
    const accepted = jest.fn();
    configureFallbackFxScreenSink({ refused, accepted });
    return { refused, accepted };
  }

  afterEach(() => configureFallbackFxScreenSink(null));

  it('given a refused rate and kept rates > then the sink hears the refusal and only the kept rates a check covers', () => {
    const { refused, accepted } = sink();
    const screened = screenFallbackFxRates(
      'vnd',
      { VND: 1, USD: 0.04, THB: 0.0014, EUR: 0.00003 },
      null,
    );

    reportFallbackFxScreen('vnd', screened, AT);

    // The USD entry of the VND table is VND's own rate: VND is the one off.
    expect(refused.mock.calls).toEqual([
      [
        'VND',
        'VND',
        [expect.objectContaining({ code: 'USD', reason: 'outside_band' })],
        AT,
      ],
    ]);
    // VND itself and EUR (no band) are never checked, so they end nothing.
    expect(accepted.mock.calls).toEqual([['VND', ['THB'], AT]]);
  });

  it('given one currency slipped (#5907 review L1) > then its own table is one call naming it, and another table names it too', () => {
    const { refused } = sink();
    // VND at 0.04 USD instead of 0.00004: every banded entry of its table fails.
    const ownTable = screenFallbackFxRates(
      'VND',
      { USD: 0.04, THB: 1.4, MYR: 0.19, SGD: 0.052 },
      null,
    );
    const usdTable = screenFallbackFxRates(
      'USD',
      { THB: 35, VND: 25, MYR: 5 },
      null,
    );

    reportFallbackFxScreen('VND', ownTable, AT);
    reportFallbackFxScreen('USD', usdTable, AT);

    expect(
      refused.mock.calls.map(([base, currency, refusals]) => [
        base,
        currency,
        (refusals as { code: string }[]).map((refusal) => refusal.code),
      ]),
    ).toEqual([
      ['VND', 'VND', ['USD', 'THB', 'MYR', 'SGD']],
      ['USD', 'VND', ['VND']],
    ]);
  });

  it('given the USD entry kept and two other entries refused > then each refused code is its own currency', () => {
    const { refused } = sink();
    const screened = screenFallbackFxRates(
      'MYR',
      { USD: 0.21, VND: 5, TWD: 700, THB: 7 },
      null,
    );

    reportFallbackFxScreen('MYR', screened, AT);

    expect(
      refused.mock.calls.map(([, currency, refusals]) => [
        currency,
        (refusals as { code: string }[]).map((refusal) => refusal.code),
      ]),
    ).toEqual([
      ['VND', ['VND']],
      ['TWD', ['TWD']],
    ]);
  });

  it('given a refused jump of the USD entry > then the base is the one off as well', () => {
    const screened = screenFallbackFxRates(
      'MYR',
      { USD: 0.3, THB: 10 },
      { USD: 0.21, THB: 7 },
    );

    expect(
      screened.refused.map((refusal) =>
        refusedFallbackFxCurrency('MYR', refusal, screened.refused),
      ),
    ).toEqual(['MYR', 'MYR']);
  });

  it('given a THB table (#5862: the band applies to the THB table too) > then every kept banded rate is reported as accepted, with or without a jump reference', () => {
    const { accepted } = sink();

    const noReference = screenFallbackFxRates(
      'THB',
      { USD: 0.0286, VND: 714 },
      null,
    );
    reportFallbackFxScreen('THB', noReference, AT);
    expect(noReference.checked).toEqual(['USD', 'VND']);

    const withReference = screenFallbackFxRates(
      'THB',
      { USD: 0.0286, VND: 714 },
      { VND: 700 },
    );
    reportFallbackFxScreen('THB', withReference, AT);
    expect(withReference.checked).toEqual(['USD', 'VND']);
    expect(accepted.mock.calls).toEqual([
      ['THB', ['USD', 'VND'], AT],
      ['THB', ['USD', 'VND'], AT],
    ]);
  });

  it('given every checked rate kept > then no refusal and one acceptance', () => {
    const { refused, accepted } = sink();
    const screened = screenFallbackFxRates(
      'USD',
      { USD: 1, THB: 35, VND: 25_000 },
      null,
    );

    reportFallbackFxScreen('USD', screened, AT);

    expect(refused).not.toHaveBeenCalled();
    expect(accepted.mock.calls).toEqual([['USD', ['THB', 'VND'], AT]]);
  });

  it('given nothing checked was kept > then no acceptance call', () => {
    const { accepted } = sink();
    const screened = screenFallbackFxRates('VND', { USD: 0.04, EUR: 1 }, null);

    reportFallbackFxScreen('VND', screened, AT);

    expect(accepted).not.toHaveBeenCalled();
  });

  it('given a sink that throws > then reporting never throws', () => {
    configureFallbackFxScreenSink({
      refused: () => {
        throw new Error('sink down');
      },
      accepted: () => {
        throw new Error('sink down');
      },
    });
    const screened = screenFallbackFxRates(
      'VND',
      { USD: 0.04, THB: 0.0014 },
      null,
    );

    expect(() => reportFallbackFxScreen('VND', screened, AT)).not.toThrow();
  });

  it('given no sink > then reporting does nothing', () => {
    const screened = screenFallbackFxRates('VND', { USD: 0.04 }, null);

    expect(() => reportFallbackFxScreen('VND', screened, AT)).not.toThrow();
  });
});
