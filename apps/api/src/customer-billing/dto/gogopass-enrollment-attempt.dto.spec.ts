import { validate } from 'class-validator';
import { GoGoPassEnrollmentAttemptDto } from './gogopass-enrollment-attempt.dto';

describe('GoGoPassEnrollmentAttemptDto', () => {
  it('accepts a UUID v4 purchase attempt identifier', async () => {
    const dto = Object.assign(new GoGoPassEnrollmentAttemptDto(), {
      attemptId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    });

    await expect(validate(dto)).resolves.toHaveLength(0);
  });

  it.each(['', 'shared-account', 'aaaaaaaa-bbbb-1ccc-8ddd-eeeeeeeeeeee'])(
    'rejects an invalid purchase attempt identifier: %p',
    async (attemptId) => {
      const dto = Object.assign(new GoGoPassEnrollmentAttemptDto(), {
        attemptId,
      });

      await expect(validate(dto)).resolves.not.toHaveLength(0);
    },
  );
});
