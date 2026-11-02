import { Types } from 'mongoose';

import { BrandService } from './brand.service';
import { isShopSlugFormat, normalizeBrandSlugInput } from './brand-slug';

/*
 * #4365 (BE-26): `GET /brand/shop-slug-check?slug=&brand_id=` tells Create
 * brand, while the admin types, whether the brand save would take the shop
 * slug. The format is lowercase letters, numbers and single hyphens, with no
 * hyphen at either end; anything else is `invalid_format` and is not folded.
 * "Taken" is the save's own rule: another brand's `shop_slug`.
 */

const OWN_ID = '665f0c0ffee00000000b1001';

function serviceWith(holder: { _id: Types.ObjectId } | null = null) {
  const exec = jest.fn().mockResolvedValue(holder);
  const query = {
    select: jest.fn().mockReturnThis(),
    lean: jest.fn().mockReturnThis(),
    exec,
  };
  const brandModel = { findOne: jest.fn().mockReturnValue(query) };
  const unused = {} as never;
  const service = new BrandService(
    brandModel as never,
    unused, // Offer
    unused, // BrandRoute
    unused, // AffiliateProductImport
    unused, // CatalogProduct
    unused, // FeeRate
    unused, // CatalogService
    unused, // CategoryIntegrityService
    unused, // PolicyMediaAssetRegistryService
    unused, // PolicyMediaWriteService
    unused, // AdminActivityService
    unused, // AffiliateProviderRegistry
    unused, // BrandGrouping
    unused, // ProgrammeRulesService
  );
  return { service, brandModel };
}

describe('BrandService.checkShopSlug (#4365)', () => {
  it('answers free for a well-formed slug no other brand holds', async () => {
    const { service, brandModel } = serviceWith(null);

    await expect(service.checkShopSlug('apple-store-2')).resolves.toEqual({
      slug: 'apple-store-2',
      available: true,
      reason: null,
    });
    expect(brandModel.findOne).toHaveBeenCalledWith({
      shop_slug: 'apple-store-2',
    });
  });

  it('reads what was typed in lower case after a trim', async () => {
    const { service } = serviceWith(null);

    await expect(service.checkShopSlug('  Apple-Store  ')).resolves.toEqual({
      slug: 'apple-store',
      available: true,
      reason: null,
    });
  });

  it('answers taken when another brand holds the shop slug', async () => {
    const { service } = serviceWith({ _id: new Types.ObjectId() });

    await expect(service.checkShopSlug('shopee')).resolves.toEqual({
      slug: 'shopee',
      available: false,
      reason: 'taken',
    });
  });

  it('leaves the brand being edited out, so its own slug reads as free', async () => {
    const { service, brandModel } = serviceWith(null);

    await service.checkShopSlug('shopee', OWN_ID);

    const [filter] = brandModel.findOne.mock.calls[0] as [
      { shop_slug: string; _id: { $ne: Types.ObjectId } },
    ];
    expect(filter.shop_slug).toBe('shopee');
    expect(String(filter._id.$ne)).toBe(OWN_ID);
  });

  it('ignores a brand_id that is not a brand id, as the mock does', async () => {
    const { service, brandModel } = serviceWith(null);

    await service.checkShopSlug('shopee', 'not-a-brand');

    expect(brandModel.findOne).toHaveBeenCalledWith({ shop_slug: 'shopee' });
  });

  it('answers empty for a blank slug without reading', async () => {
    const { service, brandModel } = serviceWith(null);

    await expect(service.checkShopSlug('   ')).resolves.toEqual({
      slug: '',
      available: false,
      reason: 'empty',
    });
    expect(brandModel.findOne).not.toHaveBeenCalled();
  });

  it.each([
    ['apple store', 'apple store'],
    ['apple_store', 'apple_store'],
    ['-apple', '-apple'],
    ['apple-', 'apple-'],
    ['apple--store', 'apple--store'],
    ['café', 'café'],
    ['apple.store', 'apple.store'],
  ])(
    'answers invalid_format for %j without folding it or reading',
    async (typed, slug) => {
      const { service, brandModel } = serviceWith(null);

      await expect(service.checkShopSlug(typed)).resolves.toEqual({
        slug,
        available: false,
        reason: 'invalid_format',
      });
      expect(brandModel.findOne).not.toHaveBeenCalled();
    },
  );

  it.each(['Apple Store', '  Café & Co.  ', 'apple__store--TH', '-Apple-'])(
    'a shop slug the brand save stores from %j has the format the check asks for',
    (typed) => {
      const stored = normalizeBrandSlugInput(typed);

      expect(stored).not.toBe('');
      expect(isShopSlugFormat(stored)).toBe(true);
    },
  );
});
