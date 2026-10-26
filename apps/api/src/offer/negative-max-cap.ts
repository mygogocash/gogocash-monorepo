import { BadRequestException } from '@nestjs/common';
import { registerDecorator } from 'class-validator';

/**
 * #2837 slice 1: an offer's Max cap and its upsize Max cap are never saved
 * below 0. The wallet pays min(after-fee amount, cap) (`cappedConversionNet`),
 * so a negative cap pays the member a negative amount.
 *
 * Only a value that reads as a number below 0 is refused: a number, or a
 * string that Number() reads after a trim, -Infinity included. Absent, null,
 * '', 'undefined', 0, NaN and anything that is not a number pass untouched:
 * how 0 and blank are saved and read is decision D1 (#2844).
 */
function isNegativeMaxCap(value: unknown): boolean {
  if (typeof value === 'number') return value < 0;
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return trimmed !== '' && Number(trimmed) < 0;
}

export function assertMaxCapNotNegative(
  value: unknown,
  label: 'Max cap' | 'Upsize Max cap',
): void {
  if (isNegativeMaxCap(value)) {
    throw new BadRequestException(`${label} cannot be negative`);
  }
}

/** The DTO form of the same rule, for multipart strings and JSON numbers. */
export function NotNegativeMaxCap() {
  return function (target: object, propertyName: string) {
    registerDecorator({
      name: 'notNegativeMaxCap',
      target: target.constructor,
      propertyName,
      validator: {
        validate: (value: unknown) => !isNegativeMaxCap(value),
        defaultMessage: () => `${propertyName} cannot be negative`,
      },
    });
  };
}
