import 'reflect-metadata';

import { GUARDS_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import {
  ADMIN_V2_COUNTRIES_WITH_REGIONS_PATH,
  ADMIN_V2_OTHER_COUNTRIES_REGION,
} from '@gogocash/contracts';

import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { ROLES_KEY } from '../admin/roles.decorator';
import { RolesGuard } from '../admin/roles.guard';
import { AdminCountriesWithRegionsController } from './admin-countries-with-regions.controller';
import { MongoCountriesAdapter } from './countries.mongo.adapter';
import { CountriesService } from './countries.service';

/*
 * #4365 (BE-26): `GET /admin/countries-with-regions` lists every country the
 * brand country picker shows, grouped by region. A region lists the registry
 * countries it names, in its own order, with the registry's name; a code the
 * registry does not hold and a region left empty are dropped. A country no
 * region names is listed last under Other countries, so every code a brand
 * can hold can be shown.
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
    new MongoCountriesAdapter(entryModel as never),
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
/** Every registry code above but TH, so a region can name them all. */
const REGISTRY_REST = ['LA', 'PH', 'SG', 'US', 'VN'];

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
        {
          slug: ADMIN_V2_OTHER_COUNTRIES_REGION.slug,
          label: ADMIN_V2_OTHER_COUNTRIES_REGION.label,
          countries: [{ iso2: 'US', name: 'United States' }],
        },
      ],
    });
  });

  it('drops a code the registry does not hold, a repeat, and a region left empty', async () => {
    const service = serviceWith(REGISTRY);

    const answer = await service.listWithRegions([
      {
        slug: 'sea',
        label: 'Southeast Asia',
        countryCodes: ['TH', 'XX', 'th', 'TH', ...REGISTRY_REST],
      },
      { slug: 'eu', label: 'Europe', countryCodes: ['FR', 'DE'] },
    ]);

    expect(answer.regions.map((region) => region.slug)).toEqual(['sea']);
    expect(answer.regions[0]?.countries.map((c) => c.iso2)).toEqual([
      'TH',
      ...REGISTRY_REST,
    ]);
  });

  // Review round 2, finding L4: a brand can hold any registry code (the
  // backfill and PUT /brand/:id/countries both take one), so the picker
  // lists every one; a country no region names is under Other countries,
  // last and by name, never hidden.
  it('lists the registry countries no region names last, under Other countries, by name', async () => {
    const service = serviceWith([
      ...REGISTRY,
      row('AU', 'Australia'),
      row('JP', 'Japan'),
    ]);

    const answer = await service.listWithRegions([
      { slug: 'sea', label: 'Southeast Asia', countryCodes: ['TH', 'VN'] },
    ]);

    expect(answer.regions).toEqual([
      {
        slug: 'sea',
        label: 'Southeast Asia',
        countries: [
          { iso2: 'TH', name: 'Thailand' },
          { iso2: 'VN', name: 'Vietnam' },
        ],
      },
      {
        slug: ADMIN_V2_OTHER_COUNTRIES_REGION.slug,
        label: 'Other countries',
        countries: [
          { iso2: 'AU', name: 'Australia' },
          { iso2: 'JP', name: 'Japan' },
          { iso2: 'LA', name: 'Laos' },
          { iso2: 'PH', name: 'Philippines' },
          { iso2: 'SG', name: 'Singapore' },
          { iso2: 'US', name: 'United States' },
        ],
      },
    ]);
  });

  // Review round 3, finding L1 (mutant R3-19): by name, not by code. Here the
  // two orders differ: DE Germany after FR France, MM Myanmar after MY
  // Malaysia, and the registry answers in code order.
  it('orders Other countries by name even where the code order differs', async () => {
    const service = serviceWith([
      row('DE', 'Germany'),
      row('FR', 'France'),
      row('MM', 'Myanmar'),
      row('MY', 'Malaysia'),
      row('TH', 'Thailand'),
    ]);

    const answer = await service.listWithRegions([
      { slug: 'sea', label: 'Southeast Asia', countryCodes: ['TH'] },
    ]);

    expect(answer.regions.map((region) => region.slug)).toEqual([
      'sea',
      ADMIN_V2_OTHER_COUNTRIES_REGION.slug,
    ]);
    expect(answer.regions[1]?.countries).toEqual([
      { iso2: 'FR', name: 'France' },
      { iso2: 'DE', name: 'Germany' },
      { iso2: 'MY', name: 'Malaysia' },
      { iso2: 'MM', name: 'Myanmar' },
    ]);
  });

  it('shows every registry code a brand can hold, so the picker can show a backfilled list', async () => {
    const service = serviceWith(REGISTRY);

    const answer = await service.listWithRegions([
      { slug: 'sea', label: 'Southeast Asia', countryCodes: ['TH'] },
    ]);

    const shown = answer.regions.flatMap((region) =>
      region.countries.map((country) => country.iso2),
    );
    expect([...shown].sort()).toEqual(REGISTRY.map((r) => r.iso2).sort());
    expect(new Set(shown).size).toBe(shown.length);
  });

  it('lists the whole registry under Other countries when no region names one', async () => {
    const service = serviceWith(REGISTRY);

    await expect(service.listWithRegions([])).resolves.toEqual({
      regions: [
        {
          slug: ADMIN_V2_OTHER_COUNTRIES_REGION.slug,
          label: 'Other countries',
          countries: [
            { iso2: 'LA', name: 'Laos' },
            { iso2: 'PH', name: 'Philippines' },
            { iso2: 'SG', name: 'Singapore' },
            { iso2: 'TH', name: 'Thailand' },
            { iso2: 'US', name: 'United States' },
            { iso2: 'VN', name: 'Vietnam' },
          ],
        },
      ],
    });
  });

  it('answers no regions when the registry is empty', async () => {
    const service = serviceWith([]);
    // An empty registry falls back to the seeded countries; none here.
    (service as unknown as { list: () => Promise<unknown> }).list = () =>
      Promise.resolve({ countries: [] });

    await expect(
      service.listWithRegions([
        { slug: 'sea', label: 'Southeast Asia', countryCodes: ['TH'] },
      ]),
    ).resolves.toEqual({ regions: [] });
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
