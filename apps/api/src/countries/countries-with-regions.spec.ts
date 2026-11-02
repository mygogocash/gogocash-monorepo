import 'reflect-metadata';

import { GUARDS_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { ADMIN_V2_COUNTRIES_WITH_REGIONS_PATH } from '@gogocash/contracts';

import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { ROLES_KEY } from '../admin/roles.decorator';
import { RolesGuard } from '../admin/roles.guard';
import { AdminCountriesWithRegionsController } from './admin-countries-with-regions.controller';
import { CountriesService } from './countries.service';

/*
 * #4365 (BE-26): `GET /admin/countries-with-regions` lists every country the
 * brand country picker shows, grouped by region. A region lists the registry
 * countries it names, in its own order, with the registry's name; a code the
 * registry does not hold and a region left empty are dropped, and a country
 * no region names is not shown until one does.
 */

function row(iso2: string, name: string) {
  return {
    iso2,
    name,
    timezone: 'Asia/Bangkok',
    locale_ids: ['en'],
    payout_rails: ['crypto'],
    fee_lane: 'USD',
  };
}

function serviceWith(rows: Array<ReturnType<typeof row>>) {
  const query = {
    sort: jest.fn().mockReturnThis(),
    lean: jest.fn().mockReturnThis(),
    exec: jest.fn().mockResolvedValue(rows),
  };
  const entryModel = { find: jest.fn().mockReturnValue(query) };
  return new CountriesService(
    entryModel as never,
    {} as never, // AdminRegion
    {} as never, // AdminActivityService
  );
}

const REGISTRY = [
  row('LA', 'Laos'),
  row('PH', 'Philippines'),
  row('SG', 'Singapore'),
  row('TH', 'Thailand'),
  row('US', 'United States'),
  row('VN', 'Vietnam'),
];

describe('Countries with regions (#4365)', () => {
  it('lists each region with its registry countries, in the region order, named as the registry names them', async () => {
    const service = serviceWith(REGISTRY);

    await expect(
      service.listWithRegions([
        {
          slug: 'sea',
          label: 'Southeast Asia',
          countryCodes: ['TH', 'VN', 'PH', 'LA', 'SG'],
        },
      ]),
    ).resolves.toEqual({
      regions: [
        {
          slug: 'sea',
          label: 'Southeast Asia',
          countries: [
            { iso2: 'TH', name: 'Thailand' },
            { iso2: 'VN', name: 'Vietnam' },
            { iso2: 'PH', name: 'Philippines' },
            { iso2: 'LA', name: 'Laos' },
            { iso2: 'SG', name: 'Singapore' },
          ],
        },
      ],
    });
  });

  it('drops a code the registry does not hold, a repeat, and a region left empty; a country no region names is not shown', async () => {
    const service = serviceWith(REGISTRY);

    const answer = await service.listWithRegions([
      {
        slug: 'sea',
        label: 'Southeast Asia',
        countryCodes: ['TH', 'XX', 'th', 'TH'],
      },
      { slug: 'eu', label: 'Europe', countryCodes: ['FR', 'DE'] },
    ]);

    expect(answer).toEqual({
      regions: [
        {
          slug: 'sea',
          label: 'Southeast Asia',
          countries: [{ iso2: 'TH', name: 'Thailand' }],
        },
      ],
    });
    expect(JSON.stringify(answer)).not.toContain('United States');
  });

  it('answers no regions when none names a registry country', async () => {
    const service = serviceWith(REGISTRY);

    await expect(service.listWithRegions([])).resolves.toEqual({
      regions: [],
    });
  });

  describe('route', () => {
    const handler = AdminCountriesWithRegionsController.prototype.list;

    it('is GET /admin/countries-with-regions behind the admin guards, viewer and up', () => {
      expect(
        `/${Reflect.getMetadata(PATH_METADATA, AdminCountriesWithRegionsController)}`,
      ).toBe(ADMIN_V2_COUNTRIES_WITH_REGIONS_PATH);
      expect(
        Reflect.getMetadata(
          GUARDS_METADATA,
          AdminCountriesWithRegionsController,
        ),
      ).toEqual([AuthAdminGuard, RolesGuard]);
      expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual(['viewer']);
    });

    it('groups the registry by the admin regions', async () => {
      const regions = [
        { slug: 'sea', label: 'Southeast Asia', countryCodes: ['TH'] },
      ];
      const adminScope = { listRegions: jest.fn().mockResolvedValue(regions) };
      const countries = {
        listWithRegions: jest.fn().mockResolvedValue({ regions: [] }),
      };
      const controller = new AdminCountriesWithRegionsController(
        countries as never,
        adminScope as never,
      );

      await expect(controller.list()).resolves.toEqual({ regions: [] });
      expect(countries.listWithRegions).toHaveBeenCalledWith(regions);
    });
  });
});
