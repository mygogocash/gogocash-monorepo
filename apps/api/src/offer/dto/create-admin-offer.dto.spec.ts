import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from '../../common/validation-pipe.options';
import { CreateAdminOfferDto } from './create-admin-offer.dto';

describe('CreateAdminOfferDto max_cap (#2837)', () => {
  const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
  const metadata = {
    type: 'body' as const,
    metatype: CreateAdminOfferDto,
    data: '',
  };
  const base = {
    brand_name: 'Orbit Airways',
    affiliate_tracking_link: 'https://track.example/orbit',
  };

  it.each([['-5'], [' -0.5 ']])(
    'rejects a negative max_cap %j with 400 and the max_cap message',
    async (maxCap) => {
      await expect(
        pipe.transform({ ...base, max_cap: maxCap }, metadata),
      ).rejects.toMatchObject({
        status: 400,
        response: {
          message: expect.arrayContaining(['max_cap cannot be negative']),
        },
      });
    },
  );

  it.each([['500'], ['0'], ['']])(
    'keeps max_cap %j unchanged through the pipe',
    async (maxCap) => {
      await expect(
        pipe.transform({ ...base, max_cap: maxCap }, metadata),
      ).resolves.toMatchObject({ max_cap: maxCap });
    },
  );
});
