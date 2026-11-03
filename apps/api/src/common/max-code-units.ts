import { ValidateBy, type ValidationOptions } from 'class-validator';

/**
 * #4368: `@MaxLength`, counted as the rest of the stack counts, in UTF-16 code
 * units (JavaScript's `length`): `requireTrimmedString`, a text box's
 * `maxLength` and the admin mock all count that way. class-validator's own
 * `@MaxLength` counts an emoji as one and skips U+FE0E and U+FE0F, so it
 * passed text the service then refused. Same constraint name and words as
 * `@MaxLength`, so a refusal reads the same.
 */
export const MaxCodeUnits = (
  maximum: number,
  validationOptions?: ValidationOptions,
) =>
  ValidateBy(
    {
      name: 'maxLength',
      constraints: [maximum],
      validator: {
        validate: (value: unknown) =>
          typeof value === 'string' && value.length <= maximum,
        defaultMessage: (args) =>
          `${args?.property} must be shorter than or equal to ${maximum} characters`,
      },
    },
    validationOptions,
  );
