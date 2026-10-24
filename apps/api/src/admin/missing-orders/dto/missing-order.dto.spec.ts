import { ArgumentMetadata, ValidationPipe } from '@nestjs/common';

import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';

import { MissingOrderQueryDto } from './missing-order.dto';

/** The list query exactly as the global pipe sees it on a request. */
const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
const metadata: ArgumentMetadata = {
  type: 'query',
  metatype: MissingOrderQueryDto,
};

function validate(query: Record<string, string>) {
  return pipe.transform(query, metadata);
}

describe('MissingOrderQueryDto (#3481)', () => {
  it('accepts a member id', async () => {
    await expect(
      validate({ userId: '507f1f77bcf86cd799439011' }),
    ).resolves.toMatchObject({ userId: '507f1f77bcf86cd799439011' });
  });

  it('refuses a member id that is not a Mongo id', async () => {
    await expect(validate({ userId: 'ann' })).rejects.toMatchObject({
      status: 400,
    });
  });

  it.each([
    'pending',
    'under_review',
    'pending,under_review',
    'approved,rejected',
  ])('accepts status=%s', async (status) => {
    await expect(validate({ status })).resolves.toMatchObject({ status });
  });

  it.each([
    'paid',
    'pending,paid',
    'pending,',
    ',pending',
    'pending under_review',
  ])('refuses status=%s', async (status) => {
    await expect(validate({ status })).rejects.toMatchObject({
      status: 400,
    });
  });
});
