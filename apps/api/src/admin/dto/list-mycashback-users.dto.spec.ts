import { ValidationPipe } from '@nestjs/common';

import { GLOBAL_VALIDATION_PIPE_OPTIONS } from '../../common/validation-pipe.options';
import { ListMyCashbackUsersDto } from './update-admin.dto';

/**
 * The status/ban filters only work if their values survive the global pipe.
 *
 * `@IsIn` REJECTS anything outside its list and `whitelist: true` strips
 * undecorated properties, so this DTO and the admin UI's dropdown options have
 * to move together. The admin mock performs no validation at all, which is
 * exactly how a UI-only value passes local review and CI and then 400s in
 * production: `linked`/`unlinked` shipped in the dropdown while
 * `MYCASHBACK_USER_STATUSES` still read `['active', 'banned']`, and nothing
 * caught it. These cases exist so that cannot recur silently.
 */
describe('ListMyCashbackUsersDto', () => {
  const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
  const metadata = {
    type: 'body' as const,
    metatype: ListMyCashbackUsersDto,
    data: '',
  };

  const transform = (body: Record<string, unknown>) =>
    pipe.transform(body, metadata) as Promise<ListMyCashbackUsersDto>;

  describe('status', () => {
    it.each(['linked', 'unlinked', 'active', 'banned', ''])(
      'accepts %s and preserves it',
      async (status) => {
        await expect(transform({ status })).resolves.toMatchObject({ status });
      },
    );

    it.each(['LINKED', 'link', 'unknown', 'true'])(
      'rejects %s rather than silently ignoring the filter',
      async (status) => {
        await expect(transform({ status })).rejects.toThrow();
      },
    );
  });

  /**
   * Ban state is a SEPARATE parameter from `status` so the two compose with AND.
   * Filtering "unlinked AND banned" must survive as both fields, not collapse
   * into one.
   */
  describe('banned', () => {
    it.each(['active', 'banned', ''])(
      'accepts %s and preserves it',
      async (banned) => {
        await expect(transform({ banned })).resolves.toMatchObject({ banned });
      },
    );

    it.each(['linked', 'unlinked', 'yes', 'BANNED'])(
      'rejects %s',
      async (banned) => {
        await expect(transform({ banned })).rejects.toThrow();
      },
    );

    it('survives alongside status so the two filters can combine', async () => {
      await expect(
        transform({ status: 'unlinked', banned: 'banned' }),
      ).resolves.toMatchObject({ status: 'unlinked', banned: 'banned' });
    });
  });
});
