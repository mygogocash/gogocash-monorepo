import {
  divideRates,
  exactRateToNumber,
  exactRateToText,
  invertRate,
  parsePlainDecimal,
  perUnitRate,
  quoteUnitFromCurrencyName,
  type ExactRate,
} from './fx-decimal';

const p = parsePlainDecimal;

function thrownName(run: () => unknown): string {
  try {
    run();
    return 'nothing thrown';
  } catch (error) {
    return error instanceof RangeError ? 'RangeError' : String(error);
  }
}

describe('fx-decimal (#3097 D7)', () => {
  it('reads BOT mid_rate text exactly', () => {
    expect(exactRateToText(p('33.3348000'))).toBe('33.3348');
    expect(exactRateToText(p('0.0014000'))).toBe('0.0014');
    expect(exactRateToText(p(' 7.0000000 '))).toBe('7');
    expect(exactRateToText(p('0.0000000'))).toBe('0');
  });

  it('refuses anything that is not an unsigned plain decimal, so junk never becomes a rate', () => {
    const bad: unknown[] = [
      '',
      ' ',
      'n.a.',
      '-',
      '-1',
      '+1',
      '1e-3',
      'NaN',
      'Infinity',
      '0.1.2',
      '.5',
      '5.',
      7,
      null,
    ];
    for (const text of bad) {
      expect({ text, thrown: thrownName(() => p(text as string)) }).toEqual({
        text,
        thrown: 'RangeError',
      });
    }
  });

  it('cuts every division at 18 fraction digits and never rounds up', () => {
    expect(exactRateToText(divideRates(p('2'), p('3')))).toBe(
      '0.666666666666666666',
    );
    expect(exactRateToText(divideRates(p('7.0000000'), p('35.0000000')))).toBe(
      '0.2',
    );
    expect(exactRateToText(divideRates(p('0.002'), p('35')))).toBe(
      '0.000057142857142857',
    );
    expect(exactRateToText(invertRate(p('35')))).toBe('0.028571428571428571');
    // A dividend with more than 18 fraction digits keeps the same cut.
    const tiny: ExactRate = { units: 123n, scale: 19 };
    expect(exactRateToText(divideRates(tiny, p('1')))).toBe(
      '0.000000000000000012',
    );
  });

  it('refuses a negative dividend and a divisor that is not positive', () => {
    const cases: Array<[string, ExactRate, ExactRate]> = [
      ['1 / 0', p('1'), p('0')],
      ['1 / -5', p('1'), { units: -5n, scale: 0 }],
      ['-1 / 3', { units: -1n, scale: 0 }, p('3')],
    ];
    for (const [label, a, b] of cases) {
      expect({ label, thrown: thrownName(() => divideRates(a, b)) }).toEqual({
        label,
        thrown: 'RangeError',
      });
    }
  });

  it('turns a rate quoted per 100 or 1,000 units into the rate for one unit', () => {
    expect(exactRateToText(perUnitRate(p('2.0000000'), 1000))).toBe('0.002');
    expect(exactRateToText(perUnitRate(p('23.0000000'), 100))).toBe('0.23');
    expect(exactRateToText(perUnitRate(p('7.0000000'), 1))).toBe('7');
  });

  it('reads the quote unit from the English name: 100 and 1,000, else 1', () => {
    expect(quoteUnitFromCurrencyName('JAPAN : YEN (100 YEN) (JPY)')).toBe(100);
    expect(
      quoteUnitFromCurrencyName('INDONESIA : RUPIAH (1,000 RUPIAH) (IDR)'),
    ).toBe(1000);
    expect(quoteUnitFromCurrencyName('USA : DOLLAR (USD)')).toBe(1);
    expect(quoteUnitFromCurrencyName('VIET NAM : DONG(VND)')).toBe(1);
    expect(quoteUnitFromCurrencyName('INDONESIA : RUPIAH (IDR)')).toBe(1);
    expect(quoteUnitFromCurrencyName('')).toBe(1);
  });

  it('takes the double only at the end', () => {
    expect(exactRateToNumber(divideRates(p('7'), p('35')))).toBe(0.2);
    expect(exactRateToNumber(p('0.0014000'))).toBe(0.0014);
  });
});
