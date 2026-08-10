import {
  MAX_ADMIN_MONEY_AMOUNT,
  hasAtMostDecimalPlaces,
  isBoundedAdminMoneyAmount,
} from './admin-money-amount';

describe('admin money amount', () => {
  it.each([1, 0.1, 0.000001, 1e-6, MAX_ADMIN_MONEY_AMOUNT])(
    'accepts bounded six-decimal amount %s',
    (value) => {
      expect(isBoundedAdminMoneyAmount(value, { allowZero: false })).toBe(true);
    },
  );

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY, 1e-7, 100_000_000.1])(
    'rejects unsafe reward amount %s',
    (value) => {
      expect(isBoundedAdminMoneyAmount(value, { allowZero: false })).toBe(
        false,
      );
    },
  );

  it('handles exponent notation without class-validator decimal crashes', () => {
    expect(hasAtMostDecimalPlaces(1e-6, 6)).toBe(true);
    expect(hasAtMostDecimalPlaces(1e-7, 6)).toBe(false);
  });
});
