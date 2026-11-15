import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { UpdateOfferUpsizeDto } from './update-admin.dto';

const pipe = new ValidationPipe({
  transform: true,
  whitelist: true,
  forbidNonWhitelisted: true,
});
const asBody = { type: 'body' as const, metatype: UpdateOfferUpsizeDto };

describe('UpdateOfferUpsizeDto (#6498)', () => {
  it('given only upsize fields > then the body is accepted', async () => {
    await expect(
      pipe.transform(
        {
          upsize_start_date: '2026-11-20',
          upsize_end_date: '2026-11-30',
          upsize_special_commission: '5',
          upsize_product_types: '[]',
        },
        asBody,
      ),
    ).resolves.toBeInstanceOf(UpdateOfferUpsizeDto);
  });

  it.each(['commission_store', 'max_cap', 'tracking_link', 'fee_mode'])(
    'given %s sent to the upsize-only save > then the body is refused',
    async (field) => {
      await expect(
        pipe.transform(
          { upsize_start_date: '2026-11-20', [field]: '12' },
          asBody,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    },
  );
});
