import { ValidateBy, type ValidationOptions } from 'class-validator';

/** Shared ceiling for admin-authored balance grants. */
export const MAX_ADMIN_MONEY_AMOUNT = 100_000_000;
export const MAX_ADMIN_MONEY_DECIMAL_PLACES = 6;

export function hasAtMostDecimalPlaces(
  value: unknown,
  maximum: number,
): boolean {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    !Number.isSafeInteger(maximum) ||
    maximum < 0
  ) {
    return false;
  }
  const [coefficient, exponentRaw] = value.toString().toLowerCase().split('e');
  const fractionLength = coefficient.split('.')[1]?.length ?? 0;
  const exponent = exponentRaw === undefined ? 0 : Number(exponentRaw);
  return (
    Number.isSafeInteger(exponent) &&
    Math.max(0, fractionLength - exponent) <= maximum
  );
}

export const HasAtMostDecimalPlaces = (
  maximum: number,
  validationOptions?: ValidationOptions,
) =>
  ValidateBy(
    {
      name: 'hasAtMostDecimalPlaces',
      constraints: [maximum],
      validator: {
        validate: (value: unknown) => hasAtMostDecimalPlaces(value, maximum),
        defaultMessage: () =>
          `amount must have at most ${maximum} decimal places`,
      },
    },
    validationOptions,
  );

export function isBoundedAdminMoneyAmount(
  value: unknown,
  options: { allowZero: boolean },
): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    (options.allowZero ? value >= 0 : value > 0) &&
    value <= MAX_ADMIN_MONEY_AMOUNT &&
    hasAtMostDecimalPlaces(value, MAX_ADMIN_MONEY_DECIMAL_PLACES)
  );
}
