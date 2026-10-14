import { getModelToken } from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';

import {
  COMPILED_DEFAULT_APP_CHROME,
  QUEST_TAB_REQUIRES_QUEST_FEATURE_MESSAGE,
} from '@gogocash/contracts';
import { ConflictException, Logger } from '@nestjs/common';

import { AdminActivityService } from '../admin/activity/admin-activity.service';
import { CountriesService } from '../countries/countries.service';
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
        welcome_v2: 'hidden',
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
        welcome_v2: 'none',
        chat: 'none',
        support_chat: 'none',
      },
      desktop: { quest_pill: true },
      profile_quest_history: true,
      mobile: { density: 5 },
      customer: { shell: 'legacy' },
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
      service.applyPatch({ market: 'PH', bottom_nav_4: 'quest' }, ACTOR),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      service.applyPatch({ market: 'PH', bottom_nav_4: 'quest' }, ACTOR),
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

  it('applyPatch > given spend live plus Beta > then persists badge on the feature row', async () => {
    await service.applyPatch(
      {
        market: 'TH',
        features: { spend: 'live' },
        feature_badges: { spend: 'beta' },
      },
      ACTOR,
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

  it('getPublicChrome > given TH recorded Welcome 2.0 live and shell v2 > then serves both to the signed-out client', async () => {
    storedEntries([
      { market: 'TH', slot: 'feature.welcome_v2', destination: 'live' },
      { market: 'TH', slot: 'customer.shell', destination: 'v2' },
    ]);

    await expect(service.getPublicChrome('TH')).resolves.toMatchObject({
      market: 'TH',
      features: { welcome_v2: 'live', onboarding: 'hidden' },
      customer: { shell: 'v2' },
    });
    await expect(service.getPublicChrome('VN')).resolves.toMatchObject({
      features: { welcome_v2: 'hidden' },
      customer: { shell: 'legacy' },
    });
  });

  it('applyPatch > given Welcome 2.0 live > then writes that cell and audits it from Off', async () => {
    await service.applyPatch(
      { market: 'TH', features: { welcome_v2: 'live' } },
      ACTOR,
    );

    expect(entryModel.updateOne).toHaveBeenCalledTimes(1);
    expect(entryModel.updateOne).toHaveBeenCalledWith(
      { market: 'TH', slot: 'feature.welcome_v2' },
      {
        $set: expect.objectContaining({
          slot: 'feature.welcome_v2',
          destination: 'live',
          badge: 'none',
        }),
      },
      { upsert: true },
    );
    expect(activity.append).toHaveBeenCalledWith(
      expect.objectContaining({
        entity_id: 'TH.feature.welcome_v2',
        summary: 'TH Welcome 2.0 is now live',
        metadata: {
          market: 'TH',
          slot: 'feature.welcome_v2',
          from: 'hidden',
          to: 'live',
          badge: 'none',
        },
      }),
    );
  });

  it('applyPatch > given shell v2 > then writes the customer.shell cell only and audits it from legacy', async () => {
    storedEntries([]);
    entryModel.updateOne.mockImplementation(async () => {
      storedEntries([
        {
          market: 'TH',
          slot: 'customer.shell',
          destination: 'v2',
          updated_at: new Date(),
          updated_by: ACTOR.id,
        },
      ]);
      return {};
    });

    const view = await service.applyPatch(
      { market: 'TH', customer_shell: 'v2' },
      ACTOR,
    );

    expect(entryModel.updateOne).toHaveBeenCalledTimes(1);
    expect(entryModel.updateOne).toHaveBeenCalledWith(
      { market: 'TH', slot: 'customer.shell' },
      {
        $set: expect.objectContaining({
          market: 'TH',
          slot: 'customer.shell',
          destination: 'v2',
          badge: 'none',
          updated_by: ACTOR.id,
        }),
      },
      { upsert: true },
    );
    expect(activity.append).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'app_chrome.updated',
        entity_id: 'TH.customer.shell',
        summary: 'TH customer app shell is now v2',
        metadata: {
          market: 'TH',
          slot: 'customer.shell',
          from: 'legacy',
          to: 'v2',
          badge: 'none',
        },
      }),
    );
    expect(view.chrome.TH.customer.shell).toBe('v2');
    expect(view.chrome.VN.customer.shell).toBe('legacy');
    expect(view.recorded).toEqual([
      expect.objectContaining({
        market: 'TH',
        slot: 'customer.shell',
        destination: 'v2',
      }),
    ]);
  });

  it('applyPatch > given an empty edit > then 400 names customer_shell among the accepted fields', async () => {
    await expect(service.applyPatch({ market: 'TH' }, ACTOR)).rejects.toThrow(
      /customer_shell/,
    );
    expect(entryModel.updateOne).not.toHaveBeenCalled();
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

  describe('write fence boot gate (migration P1)', () => {
    const FENCE_KEYS = ['LEGACY_WRITE_FENCE', 'LEGACY_WRITE_FENCE_MODE'];
    const APP_CHROME_KEY =
      'app-chrome/app-chrome.service.ts#AppChromeService.onApplicationBootstrap';
    let savedFence: Array<[string, string | undefined]> = [];

    beforeEach(() => {
      savedFence = FENCE_KEYS.map((key) => [key, process.env[key]]);
      for (const key of FENCE_KEYS) delete process.env[key];
    });

    afterEach(() => {
      for (const [key, value] of savedFence) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      jest.restoreAllMocks();
    });

    function fence(collections: string, mode: string): void {
      process.env.LEGACY_WRITE_FENCE = collections;
      process.env.LEGACY_WRITE_FENCE_MODE = mode;
    }

    it('seedLaunchFavorites > given enforce on market_app_chrome > then writes nothing and logs the skipped line', async () => {
      fence('market_app_chrome', 'enforce');
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);

      await service.seedLaunchFavorites();

      expect(entryModel.updateOne).not.toHaveBeenCalled();
      expect(warn.mock.calls.map(([message]) => String(message))).toContain(
        `write-fence boot-writer skipped writer=${APP_CHROME_KEY} collection=market_app_chrome reason=enforce`,
      );
    });

    it('seedLaunchFavorites > given enforce on countries only > then seeds as today', async () => {
      fence('countries', 'enforce');

      await service.seedLaunchFavorites();

      expect(entryModel.updateOne).toHaveBeenCalledTimes(2);
    });
  });
});
