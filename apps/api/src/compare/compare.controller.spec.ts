import { NotFoundException } from '@nestjs/common';

import { CompareController } from './compare.controller';
import { CompareService } from './compare.service';

describe('CompareController', () => {
  const rank = jest.fn();
  const controller = new CompareController({
    rank,
  } as unknown as CompareService);

  afterEach(() => {
    delete process.env.COMPARE_ENABLED;
    rank.mockReset();
  });

  it('returns 404 when COMPARE_ENABLED is not the literal 1', async () => {
    await expect(
      controller.rank({ items: [{ url: 'https://shopee.co.th/p/1' }] }, {}),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(rank).not.toHaveBeenCalled();
  });

  it('ranks when the fail-closed flag is on', async () => {
    process.env.COMPARE_ENABLED = '1';
    rank.mockResolvedValue({ kit_id: 'paste', items: [] });
    await expect(
      controller.rank(
        { items: [{ url: 'https://shopee.co.th/p/1' }] },
        {
          user: { sub: 'user-1' },
        },
      ),
    ).resolves.toEqual({ kit_id: 'paste', items: [] });
    expect(rank).toHaveBeenCalledWith({
      items: [{ url: 'https://shopee.co.th/p/1' }],
      country: undefined,
      authenticated: true,
    });
  });
});
