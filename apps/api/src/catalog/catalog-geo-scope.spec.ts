import { Types } from 'mongoose';

import {
  ADMIN_GEO_OUT_OF_SCOPE,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';

import { MongoBrandReadAdapter } from '../brand/brand-read.mongo.adapter';
import { MongoBrandWriteAdapter } from '../brand/brand-write.mongo.adapter';
import { MongoCatalogBannersAdapter } from './catalog-banners.mongo.adapter';
import { CatalogService } from './catalog.service';

const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

const TH_BRAND_ID = new Types.ObjectId('507f1f77bcf86cd799439011');
const VN_BRAND_ID = '507f1f77bcf86cd799439012';

function brandListQuery(value: unknown) {
  const query = {
    sort: jest.fn(),
    limit: jest.fn(),
    lean: jest.fn(),
    exec: jest.fn().mockResolvedValue(value),
  };
  query.sort.mockReturnValue(query);
  query.limit.mockReturnValue(query);
  query.lean.mockReturnValue(query);
  return query;
}

describe('CatalogService geo scope', () => {
  it('lists only global shops plus brands with an in-scope offer variant', async () => {
    const offerModel = {
      distinct: jest.fn().mockResolvedValue([TH_BRAND_ID]),
    };
    const brandModel = {
      find: jest.fn().mockReturnValue(
        brandListQuery([
          {
            _id: String(TH_BRAND_ID),
            brand_name: 'Shopee TH',
            is_global: false,
          },
        ]),
      ),
    };
    const service = new CatalogService(
      {} as never,
      {} as never,
      new MongoBrandReadAdapter(
        brandModel as never,
        offerModel as never,
        undefined as never,
        undefined as never,
      ),
      new MongoBrandWriteAdapter(brandModel as never),
    );

    await service.listAdminShops({}, TH_ACCESS);

    expect(offerModel.distinct).toHaveBeenCalledWith(
      'brand_id',
      expect.objectContaining({
        // #2186 — the geo scope reads the `is_global` flag alongside the legacy
        // wildcard tokens, so a promoted shop stays in a country team's list.
        $or: [
          { is_global: true },
          { countries_iso: { $in: ['TH', 'INTERNATIONAL', 'GLOBAL'] } },
        ],
      }),
    );
    expect(brandModel.find).toHaveBeenCalledWith(
      expect.objectContaining({
        $or: [{ is_global: true }, { _id: { $in: [TH_BRAND_ID] } }],
      }),
    );
  });

  it('blocks updating a shop whose variants are outside countrySet', async () => {
    const brandModel = {
      findById: jest.fn().mockReturnValue({
        lean: () => ({
          exec: () =>
            Promise.resolve({
              _id: VN_BRAND_ID,
              is_global: false,
              default_country: 'Vietnam',
            }),
        }),
      }),
    };
    const offerModel = {
      find: jest.fn().mockReturnValue({
        select: () => ({
          lean: () => ({
            exec: () =>
              Promise.resolve([
                { countries_iso: ['VN'], countries: 'Vietnam' },
              ]),
          }),
        }),
      }),
    };
    const service = new CatalogService(
      {} as never,
      {} as never,
      new MongoBrandReadAdapter(
        brandModel as never,
        offerModel as never,
        undefined as never,
        undefined as never,
      ),
      new MongoBrandWriteAdapter(brandModel as never),
    );

    await expect(
      service.updateShop(
        VN_BRAND_ID,
        { shop_visible: true },
        undefined,
        TH_ACCESS,
      ),
    ).rejects.toThrow(ADMIN_GEO_OUT_OF_SCOPE);
  });

  it('blocks country teams from writing worldwide catalog banners', async () => {
    const bannerModel = {
      create: jest.fn(),
      findByIdAndUpdate: jest.fn(),
    };
    const service = new CatalogService(
      new MongoCatalogBannersAdapter(bannerModel as never),
      {} as never,
      {} as never,
      {} as never,
    );

    await expect(
      service.createBanner(
        {
          title: 'Hero',
          image_url: 'https://cdn.example/hero.webp',
        } as never,
        undefined,
        TH_ACCESS,
      ),
    ).rejects.toThrow('Country teams cannot change worldwide brand settings.');
    expect(bannerModel.create).not.toHaveBeenCalled();

    await expect(
      service.updateBanner(
        '507f1f77bcf86cd799439011',
        { title: 'Hero' } as never,
        undefined,
        TH_ACCESS,
      ),
    ).rejects.toThrow('Country teams cannot change worldwide brand settings.');
    expect(bannerModel.findByIdAndUpdate).not.toHaveBeenCalled();
  });
});
