import { BadRequestException, ValidationPipe } from '@nestjs/common';

import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { UpdateNotificationPreferencesDto } from './update-notification-preferences.dto';

/**
 * Runs the body through the same pipe `main.ts` installs, so "accepted" here
 * means accepted by the real PATCH /notifications/preferences, including the
 * `forbidNonWhitelisted` rule that 400s any field the DTO does not declare.
 */
async function validateBody(body: unknown) {
  const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
  return pipe.transform(body, {
    type: 'body',
    metatype: UpdateNotificationPreferencesDto,
  });
}

describe('UpdateNotificationPreferencesDto', () => {
  it.each([[true], [false]])(
    'given marketingInApp: %s > then the body is accepted',
    async (value) => {
      await expect(validateBody({ marketingInApp: value })).resolves.toEqual(
        expect.objectContaining({ marketingInApp: value }),
      );
    },
  );

  it.each([
    ['a string', 'true'],
    ['a number', 1],
  ])(
    'given marketingInApp as %s > then the body is refused',
    async (_label, value) => {
      await expect(
        validateBody({ marketingInApp: value }),
      ).rejects.toBeInstanceOf(BadRequestException);
    },
  );

  it('given marketingInApp: null > then it passes like the other toggles and is never stored', async () => {
    // `@IsOptional` treats null as "not sent", exactly as it does for email,
    // line and push. The service writes only `typeof === 'boolean'` values, so
    // a null can never become a stored consent either way.
    await expect(validateBody({ marketingInApp: null })).resolves.toEqual(
      expect.objectContaining({ marketingInApp: null }),
    );
  });

  it('given the existing channel toggles > then they are still accepted', async () => {
    await expect(
      validateBody({ email: true, line: false, push: true }),
    ).resolves.toEqual(
      expect.objectContaining({ email: true, line: false, push: true }),
    );
  });

  it('given an undeclared field > then it is still refused', async () => {
    // The raw storage name is not an alias: the API speaks `marketingInApp`.
    await expect(
      validateBody({ marketing_in_app_enabled: true }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
