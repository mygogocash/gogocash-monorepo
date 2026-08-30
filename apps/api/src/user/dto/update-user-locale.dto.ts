import { USER_LOCALES, type UserLocale } from '@gogocash/contracts';
import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';

/**
 * Body of `PATCH /user/locale`.
 *
 * Locale only. The subject is never in the body — it comes from the verified
 * token in the controller, so no caller can rewrite another member's locale.
 *
 * `@IsIn(USER_LOCALES)` rather than a free string: the value reaches a schema
 * `enum`, so accepting an arbitrary tag would trade a clean 400 for a Mongoose
 * validation error at write time, and accepting an unshipped locale (`fil`,
 * `lo`, `id`, `ms` — identity-only packs in the country registry) would store a
 * language no catalog can render.
 */
export class UpdateUserLocaleDto {
  @ApiProperty({
    description:
      'Locale to write notifications and emails to this member in. Only locales with a shipped translation catalog are accepted.',
    enum: USER_LOCALES,
    example: 'th',
  })
  @IsIn(USER_LOCALES)
  locale: UserLocale;
}
