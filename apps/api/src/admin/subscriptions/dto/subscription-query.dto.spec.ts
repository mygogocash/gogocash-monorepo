import {
  ArgumentMetadata,
  BadRequestException,
  ValidationPipe,
} from '@nestjs/common';

import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';

import { SubscriptionQueryDto } from './subscription.dto';

/*
 * #5514 item 3: the member pages find a member's subscription by the
 * member's ID. The list's search matches only email and username, so the
 * query takes a `userId` filter, held to a 24-hex record ID.
 */
describe('SubscriptionQueryDto (global validation pipe)', () => {
  const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
  const metadata: ArgumentMetadata = {
    type: 'query',
    metatype: SubscriptionQueryDto,
  };
  const transform = (query: unknown) => pipe.transform(query, metadata);

  it('accepts a 24-hex userId alongside the other filters', async () => {
    const query = {
      page: '1',
      limit: '20',
      userId: '64f2a1c9e3b07d5a1c2e9f40',
      status: 'active',
    };
    await expect(transform(query)).resolves.toMatchObject(query);
  });

  it.each([
    ['u1'],
    // 12 characters: old bson read any 12-byte string as an ObjectId; the
    // installed bson refuses it too, and the DTO must not depend on that.
    ['abcdefghijkl'],
    ['64f2a1c9e3b07d5a1c2e9f4'],
    ['64f2a1c9e3b07d5a1c2e9f40a'],
    ['64f2a1c9e3b07d5a1c2e9g40'],
    [''],
  ])('refuses the userId %j with a 400', async (userId) => {
    await expect(transform({ userId })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});
