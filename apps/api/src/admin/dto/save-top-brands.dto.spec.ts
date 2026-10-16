import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { MAX_TOP_BRANDS } from 'src/offer/top-brand.contract';
import { SaveTopBrandsDto } from './update-admin.dto';

describe('SaveTopBrandsDto', () => {
  it('rejects more than the max homepage brands', async () => {
    const dto = plainToInstance(SaveTopBrandsDto, {
      brands: Array.from({ length: MAX_TOP_BRANDS + 1 }, (_, index) => ({
        offerId: `offer-${index}`,
        cashback: '999% ignored',
      })),
    });

    const errors = await validate(dto);

    expect(errors.some((error) => error.property === 'brands')).toBe(true);
  });
});
