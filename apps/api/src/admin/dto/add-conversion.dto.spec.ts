import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { AddConversionAdminDto } from './add-conversion.dto';

const VALID = {
  offer_id: 1001,
  user: '507f1f77bcf86cd799439011',
  sale_amount: 500,
  payout: 25,
  currency: 'THB',
  order_id: 'order-9',
};

async function errors(overrides: Record<string, unknown>) {
  return validate(
    plainToInstance(AddConversionAdminDto, { ...VALID, ...overrides }),
  );
}

describe('AddConversionAdminDto money validation', () => {
  it.each(['Infinity', Infinity, 'NaN', Number.NaN, 100_000_001])(
    'rejects non-finite or over-limit payout %p',
    async (payout) => {
      await expect(errors({ payout })).resolves.not.toHaveLength(0);
    },
  );

  it('rejects more than six decimal places', async () => {
    await expect(errors({ sale_amount: 0.0000001 })).resolves.not.toHaveLength(
      0,
    );
  });

  it('normalizes a three-letter currency', async () => {
    const dto = plainToInstance(AddConversionAdminDto, {
      ...VALID,
      currency: ' usd ',
    });
    await expect(validate(dto)).resolves.toHaveLength(0);
    expect(dto.currency).toBe('USD');
  });
});
