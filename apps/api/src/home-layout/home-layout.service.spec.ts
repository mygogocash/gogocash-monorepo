import { getModelToken } from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, ForbiddenException } from '@nestjs/common';

import {
  COMPILED_DEFAULT_HOME_LAYOUT,
  HOME_LAYOUT_MUST_NAME_EVERY_MODULE_MESSAGE,
} from '@gogocash/contracts';

import { AdminActivityService } from '../admin/activity/admin-activity.service';
import {
  ADMIN_GEO_OUT_OF_SCOPE,
  HQ_ACCESS,
  type AdminGeoAccess,
} from '../admin/scope/admin-geo-scope';
import { CountriesService } from '../countries/countries.service';
import { HOME_LAYOUT_PORT_PROVIDER } from './home-layout.mongo.adapter';
import { HomeLayoutService } from './home-layout.service';
import { HomeLayoutEntry } from './schemas/home-layout.schema';

const ACTOR = { id: 'admin-1', label: 'ops@gogocash.com', role: 'superadmin' };

const VN_REORDERED = [
  { id: 'categories', state: 'live' },
  { id: 'hero_banners', state: 'live' },
  { id: 'top_brands', state: 'hidden' },
  { id: 'landing_rails', state: 'live' },
  { id: 'quest_promo', state: 'hidden' },
] as const;

describe('HomeLayoutService', () => {
  let service: HomeLayoutService;
  let entryModel: {
    findOne: jest.Mock;
    updateOne: jest.Mock;
  };
  let activity: { append: jest.Mock };
  let countries: { list: jest.Mock; assertRegistered: jest.Mock };

  const storedDoc = (doc: unknown) => {
    entryModel.findOne.mockReturnValue({
      lean: jest
        .fn()
        .mockReturnValue({ exec: jest.fn().mockResolvedValue(doc) }),
    });
  };

  beforeEach(async () => {
    entryModel = {
      findOne: jest.fn(),
      updateOne: jest.fn().mockResolvedValue({}),
    };
    storedDoc(null);
    activity = { append: jest.fn().mockResolvedValue(undefined) };
    countries = {
      list: jest.fn().mockResolvedValue({
        countries: [
          { iso2: 'TH' },
          { iso2: 'VN' },
          { iso2: 'PH' },
          { iso2: 'LA' },
        ],
      }),
      assertRegistered: jest.fn(async (iso2: string) => iso2),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      providers: [
        HomeLayoutService,
        HOME_LAYOUT_PORT_PROVIDER,
        {
          provide: getModelToken(HomeLayoutEntry.name),
          useValue: entryModel,
        },
        { provide: AdminActivityService, useValue: activity },
        { provide: CountriesService, useValue: countries },
      ],
    }).compile();

    service = moduleRef.get(HomeLayoutService);
  });

  it('getPublicLayout > given no rows > then answers with the compiled Thailand order for TH', async () => {
    await expect(service.getPublicLayout('TH')).resolves.toEqual({
      market: 'TH',
      modules: [...COMPILED_DEFAULT_HOME_LAYOUT],
      source: 'compiled',
      updated_at: undefined,
      updated_by: undefined,
    });
  });

  it('getPublicLayout > given a VN overlay > then that overlay does not leak to TH', async () => {
    entryModel.findOne.mockImplementation((filter: { market?: string }) => ({
      lean: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue(
          filter.market === 'VN'
            ? {
                market: 'VN',
                modules: VN_REORDERED,
                updated_at: new Date('2026-08-23T00:00:00.000Z'),
                updated_by: 'admin-1',
              }
            : null,
        ),
      }),
    }));

    await expect(service.getPublicLayout('VN')).resolves.toMatchObject({
      market: 'VN',
      modules: [...VN_REORDERED],
      source: 'recorded',
    });
    await expect(service.getPublicLayout('TH')).resolves.toEqual({
      market: 'TH',
      modules: [...COMPILED_DEFAULT_HOME_LAYOUT],
      source: 'compiled',
      updated_at: undefined,
      updated_by: undefined,
    });
  });

  /*
   * GET /home-layout needs no login. The stored layout records `updated_by`
   * (the admin id of the last editor); the public view answers with what the
   * app reads and nothing else. GET /admin/home-layout keeps the editor.
   */
  it('getPublicLayout > given a layout an admin recorded > then the serialised view names no admin', async () => {
    storedDoc({
      market: 'VN',
      modules: VN_REORDERED,
      updated_at: new Date('2026-08-23T00:00:00.000Z'),
      updated_by: ACTOR.id,
    });

    const json = JSON.parse(
      JSON.stringify(await service.getPublicLayout('VN')),
    );

    expect(json).toEqual({
      market: 'VN',
      modules: [...VN_REORDERED],
      source: 'recorded',
    });
    expect(JSON.stringify(json)).not.toContain(ACTOR.id);
  });

  it('getAdminLayout > given a layout an admin recorded > then admin keeps the editor behind admin auth', async () => {
    storedDoc({
      market: 'VN',
      modules: VN_REORDERED,
      updated_at: new Date('2026-08-23T00:00:00.000Z'),
      updated_by: ACTOR.id,
    });

    await expect(service.getAdminLayout('VN')).resolves.toMatchObject({
      market: 'VN',
      updated_by: ACTOR.id,
    });
  });

  it('getPublicLayout > given an unknown market > then uses the compiled default, not TH overlay', async () => {
    entryModel.findOne.mockImplementation((filter: { market?: string }) => ({
      lean: jest.fn().mockReturnValue({
        exec: jest
          .fn()
          .mockResolvedValue(
            filter.market === 'TH'
              ? { market: 'TH', modules: VN_REORDERED }
              : null,
          ),
      }),
    }));

    await expect(service.getPublicLayout('SG')).resolves.toEqual({
      market: 'SG',
      modules: [...COMPILED_DEFAULT_HOME_LAYOUT],
      source: 'compiled',
      updated_at: undefined,
      updated_by: undefined,
    });
    await expect(service.getPublicLayout('not-a-market')).resolves.toEqual({
      market: null,
      modules: [...COMPILED_DEFAULT_HOME_LAYOUT],
      source: 'compiled',
    });
  });

  it('getAdminLayout > given no market > then refuses rather than returning an unscoped layout', async () => {
    await expect(service.getAdminLayout()).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('replace > given a complete VN layout > then upserts one document and names the market', async () => {
    storedDoc({
      market: 'VN',
      modules: VN_REORDERED,
      updated_at: new Date('2026-08-23T00:00:00.000Z'),
      updated_by: ACTOR.id,
    });

    await expect(
      service.replace(
        { market: 'VN', modules: [...VN_REORDERED] },
        ACTOR,
        HQ_ACCESS,
      ),
    ).resolves.toMatchObject({
      market: 'VN',
      modules: [...VN_REORDERED],
      source: 'recorded',
      updated_by: ACTOR.id,
    });

    expect(entryModel.updateOne).toHaveBeenCalledWith(
      { market: 'VN' },
      {
        $set: {
          market: 'VN',
          modules: [...VN_REORDERED],
          updated_at: expect.any(Date),
          updated_by: ACTOR.id,
        },
      },
      { upsert: true },
    );
    expect(activity.append).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'home_layout.updated',
        entity_id: 'VN',
        entity_type: 'market_home_layout',
      }),
    );
  });

  it('replace > given a missing catalog member > then refuses the save', async () => {
    await expect(
      service.replace(
        {
          market: 'VN',
          modules: COMPILED_DEFAULT_HOME_LAYOUT.slice(0, 4) as never,
        },
        ACTOR,
        HQ_ACCESS,
      ),
    ).rejects.toThrow(HOME_LAYOUT_MUST_NAME_EVERY_MODULE_MESSAGE);
    expect(entryModel.updateOne).not.toHaveBeenCalled();
    expect(activity.append).not.toHaveBeenCalled();
  });

  // #5650: rank is not scope. The service takes the admin's scope with no
  // default, so a caller that forgets it (an export, an MCP twin, a later
  // route) cannot replace every country's layout. The route-level cases live
  // in home-layout.market-write.http.spec.ts.
  describe('replace > the admin’s own countries (#5650)', () => {
    const TH_ONLY: AdminGeoAccess = {
      scope: { kind: 'country', countryCodes: ['TH'] },
      countrySet: ['TH'],
    };
    const SEA_LEAD: AdminGeoAccess = {
      scope: { kind: 'region', regionIds: ['sea'] },
      countrySet: ['TH', 'VN', 'PH', 'LA'],
    };
    const replaceFor = (market: string, access: AdminGeoAccess) =>
      service.replace(
        { market, modules: [...COMPILED_DEFAULT_HOME_LAYOUT] },
        ACTOR,
        access,
      );

    const expectNothingTouched = () => {
      expect(countries.assertRegistered).not.toHaveBeenCalled();
      expect(countries.list).not.toHaveBeenCalled();
      expect(entryModel.findOne).not.toHaveBeenCalled();
      expect(entryModel.updateOne).not.toHaveBeenCalled();
      expect(activity.append).not.toHaveBeenCalled();
    };

    // apps/api compiles without strictNullChecks, so a required parameter does
    // not stop an explicit undefined: the service refuses it at run time.
    it.each<[string, unknown]>([
      ['no scope at all', undefined],
      ['a null scope', null],
      [
        'a country scope whose countries read as all',
        { scope: { kind: 'country', countryCodes: ['TH'] }, countrySet: 'all' },
      ],
      [
        'a head-office scope that lists countries',
        { scope: { kind: 'hq' }, countrySet: ['TH'] },
      ],
    ])(
      'given %s > then 403, and nothing is read, saved or logged (never read as head office)',
      async (_label, access) => {
        const result = replaceFor('TH', access as AdminGeoAccess);

        await expect(result).rejects.toBeInstanceOf(ForbiddenException);
        await expect(result).rejects.toThrow(ADMIN_GEO_OUT_OF_SCOPE);
        expectNothingTouched();
      },
    );

    it('given a country outside the admin’s countries > then 403 before the registry is read', async () => {
      const result = replaceFor('VN', TH_ONLY);

      await expect(result).rejects.toBeInstanceOf(ForbiddenException);
      await expect(result).rejects.toThrow(ADMIN_GEO_OUT_OF_SCOPE);
      expectNothingTouched();
    });

    it('given a country outside the admin’s countries that is not even registered > then 403, not the registry’s 400', async () => {
      await expect(replaceFor('ZZ', TH_ONLY)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expectNothingTouched();
    });

    it.each<[string, string, AdminGeoAccess]>([
      ['the admin’s own country', 'TH', TH_ONLY],
      ['a country of the region lead’s region', 'PH', SEA_LEAD],
      ['any registered country, for head office', 'LA', HQ_ACCESS],
    ])(
      'given %s > then it replaces that country',
      async (_label, market, access) => {
        await replaceFor(market, access);

        expect(entryModel.updateOne).toHaveBeenCalledTimes(1);
        expect(entryModel.updateOne).toHaveBeenCalledWith(
          { market },
          { $set: expect.objectContaining({ market, updated_by: ACTOR.id }) },
          { upsert: true },
        );
        expect(activity.append).toHaveBeenCalledTimes(1);
      },
    );
  });
});
