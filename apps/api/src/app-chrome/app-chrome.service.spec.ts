import { getModelToken } from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';

import {
  COMPILED_DEFAULT_APP_CHROME,
  QUEST_TAB_REQUIRES_QUEST_FEATURE_MESSAGE,
} from '@gogocash/contracts';
import { ConflictException, ForbiddenException } from '@nestjs/common';

import { AdminActivityService } from '../admin/activity/admin-activity.service';
import {
  ADMIN_GEO_OUT_OF_SCOPE,
  HQ_ACCESS,
  type AdminGeoAccess,
} from '../admin/scope/admin-geo-scope';
import { CountriesService } from '../countries/countries.service';
import { APP_CHROME_PORT_PROVIDER } from './app-chrome.mongo.adapter';
import { APP_CHROME_SEED_ACTOR, AppChromeService } from './app-chrome.service';
import { AppChromeEntry } from './schemas/app-chrome.schema';

const ACTOR = { id: 'admin-1', label: 'ops@gogocash.com', role: 'superadmin' };

describe('AppChromeService', () => {
  let service: AppChromeService;
  let entryModel: {
    find: jest.Mock;
    updateOne: jest.Mock;
  };
  let activity: { append: jest.Mock };
  let countries: {
    list: jest.Mock;
    assertRegistered: jest.Mock;
  };

  const storedEntries = (rows: unknown[]) => {
    entryModel.find.mockReturnValue({
      lean: jest
        .fn()
        .mockReturnValue({ exec: jest.fn().mockResolvedValue(rows) }),
    });
  };

  beforeEach(async () => {
    entryModel = {
      find: jest.fn(),
      updateOne: jest.fn().mockResolvedValue({}),
    };
    storedEntries([]);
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
        AppChromeService,
        APP_CHROME_PORT_PROVIDER,
        {
          provide: getModelToken(AppChromeEntry.name),
          useValue: entryModel,
        },
        { provide: AdminActivityService, useValue: activity },
        {
          provide: CountriesService,
          useValue: countries,
        },
      ],
    }).compile();

    service = moduleRef.get(AppChromeService);
  });

  it('getPublicChrome > given no rows > then answers with the compiled Quest default for TH', async () => {
    await expect(service.getPublicChrome('TH')).resolves.toEqual({
      ...COMPILED_DEFAULT_APP_CHROME,
      market: 'TH',
    });
  });

  it('getPublicChrome > given no rows > then VN still resolves to the Favorites launch seed with Quest on', async () => {
    await expect(service.getPublicChrome('VN')).resolves.toEqual({
      market: 'VN',
      bottom_nav_4: 'favorites',
      features: {
        golink: 'live',
        quest: 'live',
        gogopass: 'live',
        gototrack: 'live',
        referral: 'live',
        credit_score: 'live',
        missing_order: 'live',
        spend: 'hidden',
        compare: 'hidden',
        onboarding: 'hidden',
        chat: 'hidden',
        support_chat: 'hidden',
      },
      feature_badges: {
        golink: 'none',
        quest: 'none',
        gogopass: 'none',
        gototrack: 'none',
        referral: 'none',
        credit_score: 'none',
        missing_order: 'none',
        spend: 'none',
        compare: 'none',
        onboarding: 'none',
        chat: 'none',
        support_chat: 'none',
      },
      desktop: { quest_pill: true },
      profile_quest_history: true,
      mobile: { density: 5 },
    });
  });

  it('getPublicChrome > given a VN favorites row > then that overlay does not leak to TH', async () => {
    storedEntries([
      { market: 'VN', slot: 'bottom_nav_4', destination: 'favorites' },
    ]);

    await expect(service.getPublicChrome('VN')).resolves.toMatchObject({
      market: 'VN',
      bottom_nav_4: 'favorites',
      features: {
        golink: 'live',
        quest: 'live',
        gogopass: 'live',
        gototrack: 'live',
        referral: 'live',
        credit_score: 'live',
        missing_order: 'live',
        spend: 'hidden',
        compare: 'hidden',
        onboarding: 'hidden',
        chat: 'hidden',
        support_chat: 'hidden',
      },
      profile_quest_history: true,
    });
    await expect(service.getPublicChrome('TH')).resolves.toEqual({
      ...COMPILED_DEFAULT_APP_CHROME,
      market: 'TH',
    });
  });

  it('getPublicChrome > given an unknown market > then uses the compiled default, not TH overlay', async () => {
    storedEntries([
      { market: 'TH', slot: 'bottom_nav_4', destination: 'hidden' },
    ]);

    await expect(service.getPublicChrome('SG')).resolves.toEqual({
      ...COMPILED_DEFAULT_APP_CHROME,
      market: 'SG',
    });
    await expect(service.getPublicChrome('not-a-market')).resolves.toEqual({
      ...COMPILED_DEFAULT_APP_CHROME,
      market: null,
    });
  });

  it('applyPatch > given TH favorites > then writes one cell and names the previous resolved state', async () => {
    storedEntries([]);
    entryModel.updateOne.mockImplementation(async () => {
      storedEntries([
        {
          market: 'TH',
          slot: 'bottom_nav_4',
          destination: 'favorites',
          updated_at: new Date('2026-08-23T00:00:00.000Z'),
          updated_by: ACTOR.id,
        },
      ]);
      return {};
    });

    const view = await service.applyPatch(
      { market: 'TH', bottom_nav_4: 'favorites' },
      ACTOR,
      HQ_ACCESS,
    );

    expect(entryModel.updateOne).toHaveBeenCalledWith(
      { market: 'TH', slot: 'bottom_nav_4' },
      {
        $set: expect.objectContaining({
          market: 'TH',
          slot: 'bottom_nav_4',
          destination: 'favorites',
          updated_by: ACTOR.id,
        }),
      },
      { upsert: true },
    );
    expect(activity.append).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'app_chrome.updated',
        entity_id: 'TH.bottom_nav_4',
        summary: 'TH 4th tab is now favorites',
        metadata: {
          market: 'TH',
          slot: 'bottom_nav_4',
          from: 'quest',
          to: 'favorites',
          badge: 'none',
        },
      }),
    );
    expect(view.chrome.TH.bottom_nav_4).toBe('favorites');
    expect(view.chrome.VN.bottom_nav_4).toBe('favorites');
  });

  it('applyPatch > given Quest tab while GoGoQuest is off > then 409 and writes nothing', async () => {
    storedEntries([
      { market: 'PH', slot: 'feature.quest', destination: 'hidden' },
    ]);

    await expect(
      service.applyPatch(
        { market: 'PH', bottom_nav_4: 'quest' },
        ACTOR,
        HQ_ACCESS,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      service.applyPatch(
        { market: 'PH', bottom_nav_4: 'quest' },
        ACTOR,
        HQ_ACCESS,
      ),
    ).rejects.toThrow(QUEST_TAB_REQUIRES_QUEST_FEATURE_MESSAGE);
    expect(entryModel.updateOne).not.toHaveBeenCalled();
  });

  it('applyPatch > given a GoGoLink overlay > then writes that cell only', async () => {
    storedEntries([]);
    entryModel.updateOne.mockImplementation(async () => {
      storedEntries([
        {
          market: 'PH',
          slot: 'feature.golink',
          destination: 'live',
          updated_at: new Date(),
          updated_by: ACTOR.id,
        },
      ]);
      return {};
    });

    const view = await service.applyPatch(
      { market: 'PH', features: { golink: 'live' } },
      ACTOR,
      HQ_ACCESS,
    );

    expect(entryModel.updateOne).toHaveBeenCalledWith(
      { market: 'PH', slot: 'feature.golink' },
      {
        $set: expect.objectContaining({
          slot: 'feature.golink',
          destination: 'live',
        }),
      },
      { upsert: true },
    );
    expect(view.chrome.PH.features.golink).toBe('live');
    expect(view.chrome.PH.bottom_nav_4).toBe('favorites');
  });

  it('applyPatch > given a GoGoPass overlay > then writes that cell only', async () => {
    storedEntries([]);
    entryModel.updateOne.mockImplementation(async () => {
      storedEntries([
        {
          market: 'VN',
          slot: 'feature.gogopass',
          destination: 'hidden',
          updated_at: new Date(),
          updated_by: ACTOR.id,
        },
      ]);
      return {};
    });

    const view = await service.applyPatch(
      { market: 'VN', features: { gogopass: 'hidden' } },
      ACTOR,
      HQ_ACCESS,
    );

    expect(entryModel.updateOne).toHaveBeenCalledWith(
      { market: 'VN', slot: 'feature.gogopass' },
      {
        $set: expect.objectContaining({
          slot: 'feature.gogopass',
          destination: 'hidden',
        }),
      },
      { upsert: true },
    );
    expect(view.chrome.VN.features.gogopass).toBe('hidden');
    expect(view.chrome.TH.features.gogopass).toBe('live');
  });

  // Added in the production port: the admin PATCH must persist and audit the
  // in-app chat slots (feature.chat / feature.support_chat), not drop them.
  it('applyPatch > given TH turns in-app messages and support chat live > then writes and audits both cells', async () => {
    await service.applyPatch(
      { market: 'TH', features: { chat: 'live', support_chat: 'live' } },
      ACTOR,
      HQ_ACCESS,
    );

    for (const slot of ['feature.chat', 'feature.support_chat']) {
      expect(entryModel.updateOne).toHaveBeenCalledWith(
        { market: 'TH', slot },
        { $set: expect.objectContaining({ slot, destination: 'live' }) },
        { upsert: true },
      );
    }
    expect(activity.append).toHaveBeenCalledWith(
      expect.objectContaining({
        entity_id: 'TH.feature.chat',
        summary: 'TH in-app messages is now live',
        metadata: expect.objectContaining({ from: 'hidden', to: 'live' }),
      }),
    );
    expect(activity.append).toHaveBeenCalledWith(
      expect.objectContaining({
        entity_id: 'TH.feature.support_chat',
        summary: 'TH in-app support chat is now live',
        metadata: expect.objectContaining({ from: 'hidden', to: 'live' }),
      }),
    );
  });

  it('applyPatch > given spend live plus Beta > then persists badge on the feature row', async () => {
    await service.applyPatch(
      {
        market: 'TH',
        features: { spend: 'live' },
        feature_badges: { spend: 'beta' },
      },
      ACTOR,
      HQ_ACCESS,
    );
    expect(entryModel.updateOne).toHaveBeenCalledWith(
      { market: 'TH', slot: 'feature.spend' },
      {
        $set: expect.objectContaining({
          destination: 'live',
          badge: 'beta',
        }),
      },
      { upsert: true },
    );
  });

  it('applyPatch > given compact density > then writes that cell only', async () => {
    storedEntries([]);
    entryModel.updateOne.mockImplementation(async () => {
      storedEntries([
        {
          market: 'TH',
          slot: 'mobile.density',
          destination: '3',
          updated_at: new Date(),
          updated_by: ACTOR.id,
        },
      ]);
      return {};
    });

    const view = await service.applyPatch(
      { market: 'TH', mobile_density: 3 },
      ACTOR,
      HQ_ACCESS,
    );

    expect(entryModel.updateOne).toHaveBeenCalledWith(
      { market: 'TH', slot: 'mobile.density' },
      {
        $set: expect.objectContaining({
          slot: 'mobile.density',
          destination: '3',
        }),
      },
      { upsert: true },
    );
    expect(activity.append).toHaveBeenCalledWith(
      expect.objectContaining({
        entity_id: 'TH.mobile.density',
        summary: 'TH nav density is now 3',
        metadata: {
          market: 'TH',
          slot: 'mobile.density',
          from: '5',
          to: '3',
          badge: 'none',
        },
      }),
    );
    expect(view.chrome.TH.mobile.density).toBe(3);
    expect(view.chrome.TH.bottom_nav_4).toBe('quest');
  });

  // #5650: rank is not scope. The service takes the admin's scope with no
  // default, so a caller that forgets it (an export, an MCP twin, a later
  // route) cannot write every country. The route-level cases live in
  // app-chrome.market-write.http.spec.ts.
  describe('applyPatch > the admin’s own countries (#5650)', () => {
    const TH_ONLY: AdminGeoAccess = {
      scope: { kind: 'country', countryCodes: ['TH'] },
      countrySet: ['TH'],
    };
    const SEA_LEAD: AdminGeoAccess = {
      scope: { kind: 'region', regionIds: ['sea'] },
      countrySet: ['TH', 'VN', 'PH', 'LA'],
    };
    const tab = (market: string, access: AdminGeoAccess) =>
      service.applyPatch({ market, bottom_nav_4: 'favorites' }, ACTOR, access);

    const expectNothingTouched = () => {
      expect(countries.assertRegistered).not.toHaveBeenCalled();
      expect(countries.list).not.toHaveBeenCalled();
      expect(entryModel.find).not.toHaveBeenCalled();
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
        const result = tab('TH', access as AdminGeoAccess);

        await expect(result).rejects.toBeInstanceOf(ForbiddenException);
        await expect(result).rejects.toThrow(ADMIN_GEO_OUT_OF_SCOPE);
        expectNothingTouched();
      },
    );

    it('given a country outside the admin’s countries > then 403 before the registry is read', async () => {
      const result = tab('VN', TH_ONLY);

      await expect(result).rejects.toBeInstanceOf(ForbiddenException);
      await expect(result).rejects.toThrow(ADMIN_GEO_OUT_OF_SCOPE);
      expectNothingTouched();
    });

    it('given a country outside the admin’s countries that is not even registered > then 403, not the registry’s 400', async () => {
      await expect(tab('ZZ', TH_ONLY)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expectNothingTouched();
    });

    it.each<[string, string, AdminGeoAccess]>([
      ['the admin’s own country', 'TH', TH_ONLY],
      ['a country of the region lead’s region', 'PH', SEA_LEAD],
      ['any registered country, for head office', 'LA', HQ_ACCESS],
    ])(
      'given %s > then it writes that country',
      async (_label, market, access) => {
        await tab(market, access);

        expect(entryModel.updateOne).toHaveBeenCalledTimes(1);
        expect(entryModel.updateOne).toHaveBeenCalledWith(
          { market, slot: 'bottom_nav_4' },
          { $set: expect.objectContaining({ market, updated_by: ACTOR.id }) },
          { upsert: true },
        );
        expect(activity.append).toHaveBeenCalledTimes(1);
      },
    );
  });

  it('seedLaunchFavorites > given an empty collection > then inserts VN and PH Favorites without overwriting later', async () => {
    await service.seedLaunchFavorites();

    expect(entryModel.updateOne).toHaveBeenCalledTimes(2);
    expect(entryModel.updateOne).toHaveBeenCalledWith(
      { market: 'VN', slot: 'bottom_nav_4' },
      {
        $setOnInsert: expect.objectContaining({
          destination: 'favorites',
          updated_by: APP_CHROME_SEED_ACTOR,
        }),
      },
      { upsert: true },
    );
    expect(entryModel.updateOne).toHaveBeenCalledWith(
      { market: 'PH', slot: 'bottom_nav_4' },
      {
        $setOnInsert: expect.objectContaining({
          destination: 'favorites',
          updated_by: APP_CHROME_SEED_ACTOR,
        }),
      },
      { upsert: true },
    );
  });

  it('seedLaunchFavorites > dispatches market seeds concurrently without waiting sequentially', async () => {
    const started: string[] = [];
    let releaseFirst: (() => void) | undefined;
    const firstBlocked = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    entryModel.updateOne.mockImplementation(
      async (filter: { market: string }) => {
        started.push(filter.market);
        if (started.length === 1) {
          await firstBlocked;
        }
        return {};
      },
    );

    const pending = service.seedLaunchFavorites();
    await new Promise((resolve) => setImmediate(resolve));
    expect(started).toEqual(['VN', 'PH']);
    releaseFirst?.();
    await expect(pending).resolves.toBeUndefined();
  });

  it('getView > given a registered ID > then the matrix includes compiled-default chrome for it', async () => {
    countries.list.mockResolvedValue({
      countries: [
        { iso2: 'TH' },
        { iso2: 'VN' },
        { iso2: 'PH' },
        { iso2: 'LA' },
        { iso2: 'ID' },
      ],
    });
    storedEntries([]);

    const view = await service.getView();
    expect(view.chrome.ID.bottom_nav_4).toBe('quest');
    expect(view.chrome.ID.features.quest).toBe('live');
    expect(view.chrome.VN.bottom_nav_4).toBe('favorites');
  });
});
