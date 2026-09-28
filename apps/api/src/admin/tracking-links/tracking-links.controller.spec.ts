import 'reflect-metadata';
import { BadRequestException, ValidationPipe } from '@nestjs/common';

import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { ROLES_KEY } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { TrackingLinksQueryDto } from './dto/tracking-links-query.dto';
import { TrackingLinksController } from './tracking-links.controller';

describe('TrackingLinksController (#2882)', () => {
  it('requires an admin session and at least the viewer role', () => {
    expect(Reflect.getMetadata('__guards__', TrackingLinksController)).toEqual(
      expect.arrayContaining([AuthAdminGuard, RolesGuard]),
    );
    expect(Reflect.getMetadata(ROLES_KEY, TrackingLinksController)).toEqual([
      'viewer',
    ]);
  });

  it('writes every list read to the admin access log', async () => {
    const result = {
      data: [{ _id: 'd1', user_id: '68bf99fed9667685c1637607' }],
      meta: { total: 1, page: 1, limit: 20, totalPages: 1 },
    };
    const service = { list: jest.fn().mockResolvedValue(result) };
    const activity = { appendRead: jest.fn().mockResolvedValue(undefined) };
    const controller = new TrackingLinksController(
      service as never,
      activity as never,
    );

    await expect(
      controller.list({ search: 'member' }, {
        user: { sub: 'a1', role: 'viewer' },
      } as never),
    ).resolves.toBe(result);

    expect(activity.appendRead).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'tracking_link.list_viewed',
        entity_type: 'tracking_link',
        metadata: expect.objectContaining({
          subject_ids: ['68bf99fed9667685c1637607'],
        }),
      }),
    );
  });

  it('rejects a user id that is not an ObjectId before it reaches Mongo', async () => {
    const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
    await expect(
      pipe.transform(
        { userId: '{"$ne":null}' },
        { type: 'query', metatype: TrackingLinksQueryDto },
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
