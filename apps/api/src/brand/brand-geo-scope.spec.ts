import { ForbiddenException } from '@nestjs/common';

import {
  ADMIN_GEO_OUT_OF_SCOPE,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';

import { BrandService } from './brand.service';
import { MongoBrandReadAdapter } from './brand-read.mongo.adapter';
import { MongoBrandWriteAdapter } from './brand-write.mongo.adapter';
import { MongoBrandRoutesAdapter } from './brand-routes.mongo.adapter';
import { MongoBrandOpsAdapter } from './brand-ops.mongo.adapter';

const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

function makeBrandService() {
  return new BrandService(
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never, // ProgrammeRulesService (#3130 slice D)
    undefined, // BrandCategoryResolver
    // #6464 Part 4: the guards read through the port.
    new MongoBrandReadAdapter(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    ),
    // #6464 Part 5: the brand create and media writes, over the same model.
    new MongoBrandWriteAdapter({} as never),
    // #6464 Part 8: the route write path, over the same models.
    new MongoBrandRoutesAdapter({} as never, {} as never, {} as never),
    new MongoBrandOpsAdapter(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    ),
  );
}

describe('BrandService geo scope', () => {
  it('returns an empty list when ?country= is outside the caller countrySet', async () => {
    const service = makeBrandService();

    await expect(
      service.list({ country: 'VN', page: 1, limit: 20 }, TH_ACCESS),
    ).resolves.toEqual({
      data: [],
      page: 1,
      limit: 20,
      total: 0,
      totalPages: 1,
    });
  });

  it('blocks a country team from creating a worldwide brand', async () => {
    const service = makeBrandService();

    await expect(
      service.create(
        {
          brand_name: 'Shopee',
          is_global: true,
          default_country: 'Thailand',
        } as never,
        TH_ACCESS,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('blocks a country team from creating a brand in another country', async () => {
    const service = makeBrandService();

    await expect(
      service.create(
        {
          brand_name: 'Shopee VN',
          default_country: 'Vietnam',
        } as never,
        TH_ACCESS,
      ),
    ).rejects.toThrow(ADMIN_GEO_OUT_OF_SCOPE);
  });
});
