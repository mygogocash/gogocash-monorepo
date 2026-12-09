import { BadRequestException } from '@nestjs/common';

import { MongoBrandReadAdapter } from '../brand/brand-read.mongo.adapter';
import { MongoBrandWriteAdapter } from '../brand/brand-write.mongo.adapter';
import { CatalogService } from './catalog.service';

function findOneQuery(value: unknown) {
  return {
    select: jest.fn().mockReturnThis(),
    lean: jest.fn().mockReturnThis(),
    exec: jest.fn().mockResolvedValue(value),
  };
}

describe('CatalogService.checkShopSlug (#4255)', () => {
  it('answers free when no other shop holds the normalized name', async () => {
    const brandModel = {
      findOne: jest.fn().mockReturnValue(findOneQuery(null)),
    };
    const service = new CatalogService(
      {} as never,
      {} as never,
      new MongoBrandReadAdapter(
        brandModel as never,
        undefined as never,
        undefined as never,
        undefined as never,
      ),
      new MongoBrandWriteAdapter(brandModel as never),
    );

    await expect(service.checkShopSlug('Gadget Hub')).resolves.toEqual({
      slug: 'gadget-hub',
      available: true,
      reason: null,
    });
    expect(brandModel.findOne).toHaveBeenCalled();
  });

  it('answers taken when another brand holds the name', async () => {
    const brandModel = {
      findOne: jest
        .fn()
        .mockReturnValue(findOneQuery({ _id: '665f0c0ffee00000000000b1' })),
    };
    const service = new CatalogService(
      {} as never,
      {} as never,
      new MongoBrandReadAdapter(
        brandModel as never,
        undefined as never,
        undefined as never,
        undefined as never,
      ),
      new MongoBrandWriteAdapter(brandModel as never),
    );

    await expect(
      service.checkShopSlug('gadgethub', '665f0c0ffee00000000000b2'),
    ).resolves.toEqual({
      slug: 'gadgethub',
      available: false,
      reason: 'taken',
    });
  });

  it('answers empty when the name normalizes away', async () => {
    const service = new CatalogService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    await expect(service.checkShopSlug('---')).resolves.toEqual({
      slug: '',
      available: false,
      reason: 'empty',
    });
  });

  it('refuses a slug longer than the save allows', async () => {
    const service = new CatalogService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    await expect(service.checkShopSlug('a'.repeat(121))).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});
