import {
  divideRates,
  exactRateToNumber,
  exactRateToText,
  invertRate,
  parsePlainDecimal,
  quoteUnitFromCurrencyName,
  scaleToPerUnit,
} from './fx-decimal';

describe('fx-decimal', () => {
  describe('parsePlainDecimal', () => {
    it('reads BOT mid_rate strings without binary float', () => {
      expect(exactRateToText(parsePlainDecimal('33.3348000'))).toBe('33.3348');
      expect(exactRateToText(parsePlainDecimal('0.0014000'))).toBe('0.0014');
      expect(exactRateToText(parsePlainDecimal(' 7.0000000 '))).toBe('7');
    });

    it('refuses exponents, empty and junk so they cannot become 0', () => {
      for (const bad of ['', 'n.a.', '-', '1e-3', 'NaN', 'Infinity', '0.1.2']) {
        expect(() => parsePlainDecimal(bad)).toThrow(RangeError);
      }
    });
  });

  describe('quoteUnitFromCurrencyName', () => {
    it('defaults ISO labels to 1 unit', () => {
      expect(quoteUnitFromCurrencyName('USA : DOLLAR (USD)')).toBe(1);
      expect(quoteUnitFromCurrencyName('CAMBODIA : RIEL(KHR)')).toBe(1);
      expect(quoteUnitFromCurrencyName('VIET NAM : DONG(VND)')).toBe(1);
    });

    it('reads 100 and 1,000 quote units from the English name', () => {
      expect(
        quoteUnitFromCurrencyName('JAPAN : YEN (100 YEN) (JPY)'),
      ).toBe(100);
      expect(
        quoteUnitFromCurrencyName(
          'INDONESIA : RUPIAH (1,000 RUPIAH) (IDR)',
        ),
      ).toBe(1000);
    });
  });

  it('scales a per-1000 mid_rate to per-1 unit exactly', () => {
    const perThousand = parsePlainDecimal('2.0000000');
    const perUnit = scaleToPerUnit(perThousand, 1000);
    expect(exactRateToText(perUnit)).toBe('0.002');
  });

  it('derives a USD cross with exact decimals (7 THB per MYR / 35 THB per USD = 0.2)', () => {
    const myr = parsePlainDecimal('7.0000000');
    const usd = parsePlainDecimal('35.0000000');
    const myrPerUsd = divideRates(myr, usd);
    expect(exactRateToText(myrPerUsd)).toBe('0.2');
    expect(exactRateToNumber(myrPerUsd)).toBe(0.2);
  });

  it('inverts THB-per-USD to USD-per-THB without float-add drift', () => {
    // 0.1 + 0.2 as floats is 0.30000000000000004; these rates stay exact.
    const tenth = parsePlainDecimal('0.1');
    const fifth = parsePlainDecimal('0.2');
    expect(exactRateToText(divideRates(tenth, fifth))).toBe('0.5');
    expect(exactRateToText(invertRate(parsePlainDecimal('35')))).toBe(
      '0.028571428571428571',
    );
  });
});
