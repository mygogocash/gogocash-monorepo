import { NotFoundException } from '@nestjs/common';

import { ProductAccessService } from 'src/product-access/product-access.service';
import { CompareController } from './compare.controller';
import { CompareService } from './compare.service';

describe('CompareController', () => {
  const rank = jest.fn();
  const canUse = jest.fn();
  const controller = new CompareController(
    { rank } as unknown as CompareService,
    { canUse } as unknown as ProductAccessService,
  );

  afterEach(() => {
    delete process.env.COMPARE_ENABLED;
    rank.mockReset();
    canUse.mockReset();
  });

  it('returns 404 when COMPARE_ENABLED is not the literal 1', async () => {
    await expect(
      controller.rank({ items: [{ url: 'https://shopee.co.th/p/1' }] }, {}),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(rank).not.toHaveBeenCalled();
    expect(canUse).not.toHaveBeenCalled();
  });

  it('returns 404 when the API brake is on but product access is off', async () => {
    process.env.COMPARE_ENABLED = '1';
    canUse.mockResolvedValue(false);
    await expect(
      controller.rank({ items: [{ url: 'https://shopee.co.th/p/1' }] }, {}),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(rank).not.toHaveBeenCalled();
  });

  it('ranks when the fail-closed brake is on and access allows the caller', async () => {
    process.env.COMPARE_ENABLED = '1';
    canUse.mockResolvedValue(true);
    rank.mockResolvedValue({ kit_id: 'paste', items: [] });
    await expect(
      controller.rank(
        { items: [{ url: 'https://shopee.co.th/p/1' }] },
        {
          user: { sub: 'user-1' },
        },
      ),
    ).resolves.toEqual({ kit_id: 'paste', items: [] });
    expect(canUse).toHaveBeenCalledWith('compare', 'user-1', {
      allowGuestWhenEveryone: true,
    });
    expect(rank).toHaveBeenCalledWith({
      items: [{ url: 'https://shopee.co.th/p/1' }],
      country: undefined,
      authenticated: true,
    });
  });
});
