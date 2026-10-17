import { registerDecorator, type ValidationArguments } from 'class-validator';
import {
  validateFlashSaleAppearance,
  validateFloatingWidgetAppearance,
} from '@gogocash/contracts';

/** Share strict shape/color/contrast rules with both publishing UIs. */
export function IsEngagementAppearance(
  kind: 'flash-sale' | 'widget',
): PropertyDecorator {
  const validate =
    kind === 'flash-sale'
      ? validateFlashSaleAppearance
      : validateFloatingWidgetAppearance;
  return (target, propertyKey) =>
    registerDecorator({
      name: 'isEngagementAppearance',
      target: target.constructor,
      propertyName: String(propertyKey),
      validator: {
        validate: (value: unknown) => validate(value).ok,
        defaultMessage: (args: ValidationArguments) => {
          const result = validate(args.value);
          return result.ok === false ? result.message : 'Invalid appearance.';
        },
      },
    });
}
