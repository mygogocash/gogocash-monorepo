import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { COMPILED_COUNTRIES, IDENTITY_COUNTRIES } from '@gogocash/contracts';

import { HQ_ACCESS } from 'src/admin/scope/admin-geo-scope';
import { CountriesService } from 'src/countries/countries.service';
import { MEDIA_FOLDER } from 'src/media/media-folders.config';
import { StoredMediaService } from 'src/media/stored-media.service';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';

import { AppOpenPopupController } from './app-open-popup.controller';
import { APP_OPEN_POPUP_PORT_PROVIDER } from './app-open-popup.mongo.adapter';
import { AppOpenPopupService } from './app-open-popup.service';
import {
  APP_OPEN_POPUP_SET_KEY,
  AppOpenPopupSet,
} from './schemas/app-open-popup.schema';
import type { ReplaceAppOpenPopupsDto } from './dto/app-open-popup.dto';

/** 2026-07-26 23:00 Asia/Bangkok. */
const BKK_2026_07_26_2300 = new Date('2026-07-26T16:00:00.000Z');

function storedItem(overrides: Record<string, unknown> = {}) {
  return {
    popup_id: 'p1',
    order: 1,
    image_desktop: 'https://cdn.gogocash.co/app-open-popups/a-desktop.webp',
    image_mobile: 'https://cdn.gogocash.co/app-open-popups/a-mobile.webp',
    link: '',
    duration: '5',
    start_date: '',
    end_forever: true,
    end_date: '',
    enabled: true,
    ...overrides,
  };
}

function inputItem(overrides: Record<string, unknown> = {}) {
  return {
    imageDesktop: 'https://cdn.gogocash.co/app-open-popups/a-desktop.webp',
    imageMobile: 'https://cdn.gogocash.co/app-open-popups/a-mobile.webp',
    link: '',
    duration: '5',
    startDate: '',
    endForever: true,
    endDate: '',
    enabled: true,
    platforms: ['web', 'ios', 'android'],
    ...overrides,
  } as unknown as ReplaceAppOpenPopupsDto['popups'][number];
}

describe('AppOpenPopupService', () => {
  const findOne = jest.fn();
  const findOneAndUpdate = jest.fn();
  const upload = jest.fn();
  const listCountries = jest.fn();
  const append = jest.fn().mockResolvedValue(undefined);

  function stubRead(doc: unknown) {
    findOne.mockReturnValue({ lean: () => ({ exec: async () => doc }) });
  }

  function stubWrite(doc: unknown) {
    findOneAndUpdate.mockReturnValue({
      lean: () => ({ exec: async () => doc }),
    });
  }

  beforeEach(() => {
    findOne.mockReset();
    findOneAndUpdate.mockReset();
    upload.mockReset();
    listCountries.mockReset();
    listCountries.mockResolvedValue({ countries: [...COMPILED_COUNTRIES] });
  });

  async function buildService() {
    const moduleRef = await Test.createTestingModule({
      providers: [
        AppOpenPopupService,
        APP_OPEN_POPUP_PORT_PROVIDER,
        {
          provide: getModelToken(AppOpenPopupSet.name),
          useValue: { findOne, findOneAndUpdate },
        },
        { provide: StoredMediaService, useValue: { upload } },
        {
          provide: CountriesService,
          useValue: {
            list: listCountries,
            // Derived from `list` rather than an independent mock so the
            // "countries.list throws" cases still surface the rejection.
            listIso2Codes: async () =>
              (await listCountries()).countries.map(
                (country: { iso2: string }) => country.iso2,
              ),
          },
        },
        { provide: AdminActivityService, useValue: { append } },
      ],
    }).compile();
    return moduleRef.get(AppOpenPopupService);
  }

  describe('getAll', () => {
    it('returns an empty set when nothing has ever been saved', async () => {
      stubRead(null);
      const service = await buildService();
      await expect(service.getAll()).resolves.toEqual({ popups: [] });
    });

    it('maps stored snake_case rows onto the camelCase contract', async () => {
      stubRead({
        popups: [
          storedItem({
            popup_id: 'songkran',
            order: 1,
            link: 'https://app.gogocash.co/quest',
            duration: 'until_close',
            start_date: '2026-04-13',
            end_forever: false,
            end_date: '2026-04-15',
            enabled: true,
          }),
        ],
      });
      const service = await buildService();
      await expect(service.getAll()).resolves.toEqual({
        popups: [
          {
            id: 'songkran',
            order: 1,
            imageDesktop:
              'https://cdn.gogocash.co/app-open-popups/a-desktop.webp',
            imageMobile:
              'https://cdn.gogocash.co/app-open-popups/a-mobile.webp',
            link: 'https://app.gogocash.co/quest',
            duration: 'until_close',
            startDate: '2026-04-13',
            endForever: false,
            endDate: '2026-04-15',
            enabled: true,
            // #5117: the row predates platforms, so it reads as every platform.
            platforms: ['web', 'ios', 'android'],
          },
        ],
      });
    });

    it('getAll > given stored platforms > then returns the known ones in the fixed order (#5117)', async () => {
      stubRead({
        popups: [
          storedItem({ popup_id: 'web-only', order: 1, platforms: ['web'] }),
          storedItem({
            popup_id: 'apps',
            order: 2,
            platforms: ['android', 'ios'],
          }),
          storedItem({ popup_id: 'legacy', order: 3 }),
        ],
      });
      const service = await buildService();
      const result = await service.getAll();
      expect(result.popups.map((p) => [p.id, p.platforms])).toEqual([
        ['web-only', ['web']],
        ['apps', ['ios', 'android']],
        ['legacy', ['web', 'ios', 'android']],
      ]);
    });

    it('returns disabled and expired popups too — admin edits the whole set', async () => {
      stubRead({
        popups: [
          storedItem({ popup_id: 'off', order: 1, enabled: false }),
          storedItem({
            popup_id: 'gone',
            order: 2,
            end_forever: false,
            end_date: '2020-01-01',
          }),
        ],
      });
      const service = await buildService();
      const result = await service.getAll();
      expect(result.popups.map((p) => p.id)).toEqual(['off', 'gone']);
    });

    it('orders by stored order even when Mongo hands them back shuffled', async () => {
      stubRead({
        popups: [
          storedItem({ popup_id: 'c', order: 3 }),
          storedItem({ popup_id: 'a', order: 1 }),
          storedItem({ popup_id: 'b', order: 2 }),
        ],
      });
      const service = await buildService();
      const result = await service.getAll();
      expect(result.popups.map((p) => p.id)).toEqual(['a', 'b', 'c']);
    });
  });

  describe('replaceAll', () => {
    beforeEach(() => {
      stubRead(null);
    });

    it('assigns order 1..n from array position', async () => {
      stubWrite({ popups: [] });
      const service = await buildService();
      await service.replaceAll({
        popups: [
          inputItem({ id: 'first' }),
          inputItem({ id: 'second' }),
          inputItem({ id: 'third' }),
        ],
      });
      const [, update] = findOneAndUpdate.mock.calls[0];
      expect(update.$set.popups.map((p: any) => [p.popup_id, p.order])).toEqual(
        [
          ['first', 1],
          ['second', 2],
          ['third', 3],
        ],
      );
    });

    it('mints an id when the admin form did not supply one', async () => {
      stubWrite({ popups: [] });
      const service = await buildService();
      await service.replaceAll({ popups: [inputItem()] });
      const [, update] = findOneAndUpdate.mock.calls[0];
      expect(update.$set.popups[0].popup_id).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
      expect(update.$set.popups[0].popup_id.length).toBeGreaterThan(0);
    });

    it('writes to the singleton key with upsert so the first save creates the doc', async () => {
      stubWrite({ popups: [] });
      const service = await buildService();
      await service.replaceAll({ popups: [] });
      const [filter, , options] = findOneAndUpdate.mock.calls[0];
      expect(filter).toEqual({ key: APP_OPEN_POPUP_SET_KEY });
      expect(options).toEqual(
        expect.objectContaining({
          upsert: true,
          setDefaultsOnInsert: true,
        }),
      );
    });

    it('replaceAll > given market VN > then upserts {key,market}:VN and does not touch default', async () => {
      stubWrite({ popups: [], key: 'VN', market: 'VN' });
      const service = await buildService();
      await service.replaceAll(
        { popups: [inputItem({ id: 'vn-1' })] },
        HQ_ACCESS,
        'VN',
      );
      const [filter, update, options] = findOneAndUpdate.mock.calls[0];
      expect(filter).toEqual({ key: 'VN', market: 'VN' });
      expect(update.$set.key).toBe('VN');
      expect(update.$set.market).toBe('VN');
      expect(options.setDefaultsOnInsert).toBeUndefined();
      expect(findOne).not.toHaveBeenCalledWith({ key: APP_OPEN_POPUP_SET_KEY });
    });

    it('replaceAll > given market TW > then 400 and writes nothing', async () => {
      const service = await buildService();
      await expect(
        service.replaceAll({ popups: [inputItem()] }, HQ_ACCESS, 'TW'),
      ).rejects.toThrow(/market must be TH or a registered country/);
      expect(findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('normalises endDate to empty when endForever is true', async () => {
      stubWrite({ popups: [] });
      const service = await buildService();
      await service.replaceAll({
        popups: [inputItem({ endForever: true, endDate: '2020-01-01' })],
      });
      const [, update] = findOneAndUpdate.mock.calls[0];
      expect(update.$set.popups[0].end_date).toBe('');
    });

    it('trims incidental whitespace out of urls and dates', async () => {
      stubWrite({ popups: [] });
      const service = await buildService();
      await service.replaceAll({
        popups: [
          inputItem({
            link: '  https://app.gogocash.co/quest  ',
            startDate: ' 2026-04-13 ',
            endForever: false,
            endDate: ' 2026-04-15 ',
          }),
        ],
      });
      const [, update] = findOneAndUpdate.mock.calls[0];
      expect(update.$set.popups[0]).toEqual(
        expect.objectContaining({
          link: 'https://app.gogocash.co/quest',
          start_date: '2026-04-13',
          end_date: '2026-04-15',
        }),
      );
    });

    it('replaceAll > given chosen platforms > then stores them once each, in the fixed order (#5117)', async () => {
      stubWrite({ popups: [] });
      const service = await buildService();
      await service.replaceAll({
        popups: [
          inputItem({ id: 'web-only', platforms: ['web'] }),
          inputItem({ id: 'apps', platforms: ['android', 'ios'] }),
        ],
      });
      const [, update] = findOneAndUpdate.mock.calls[0];
      expect(
        update.$set.popups.map((p: any) => [p.popup_id, p.platforms]),
      ).toEqual([
        ['web-only', ['web']],
        ['apps', ['ios', 'android']],
      ]);
    });

    it('returns the canonical set the client should now render', async () => {
      stubWrite({
        popups: [storedItem({ popup_id: 'saved', order: 1 })],
      });
      const service = await buildService();
      const result = await service.replaceAll({ popups: [inputItem()] });
      expect(result.popups.map((p) => p.id)).toEqual(['saved']);
    });

    it('replaceAll > with actor > appends app_open_popups.replaced', async () => {
      append.mockClear();
      stubRead({ popups: [storedItem({ popup_id: 'old' })] });
      stubWrite({
        popups: [storedItem({ popup_id: 'saved', order: 1 })],
      });
      const service = await buildService();
      await service.replaceAll(
        { popups: [inputItem()] },
        HQ_ACCESS,
        undefined,
        { id: 'admin-1', label: 'Ops' },
      );
      expect(append).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'app_open_popups.replaced',
          metadata: expect.objectContaining({
            changes: expect.arrayContaining([
              expect.objectContaining({ field: 'popups' }),
            ]),
          }),
        }),
      );
    });
  });

  describe('getActive', () => {
    it('returns only popups inside their Asia/Bangkok window, ordered', async () => {
      stubRead({
        popups: [
          storedItem({ popup_id: 'live', order: 2 }),
          storedItem({ popup_id: 'off', order: 1, enabled: false }),
          storedItem({
            popup_id: 'expired',
            order: 3,
            end_forever: false,
            end_date: '2026-07-25',
          }),
          storedItem({
            popup_id: 'ends-today',
            order: 4,
            end_forever: false,
            end_date: '2026-07-26',
          }),
          storedItem({
            popup_id: 'future',
            order: 5,
            start_date: '2026-08-01',
          }),
        ],
      });
      const service = await buildService();
      const result = await service.getActive(BKK_2026_07_26_2300);
      expect(result.popups.map((p) => p.id)).toEqual(['live', 'ends-today']);
    });

    // #5117: the popup App Review saw. Web-only artwork with store badges must
    // never reach a native app, and each app gets only what is marked for it.
    describe('platform filter (#5117)', () => {
      const SET = {
        popups: [
          storedItem({
            popup_id: 'download-the-app',
            order: 1,
            platforms: ['web'],
          }),
          storedItem({ popup_id: 'ios-only', order: 2, platforms: ['ios'] }),
          // Saved before #5117: no platforms field at all.
          storedItem({ popup_id: 'legacy', order: 3 }),
        ],
      };

      it('getActive > given platform ios > then never a popup that is not marked for ios', async () => {
        stubRead(SET);
        const service = await buildService();
        const result = await service.getActive(
          BKK_2026_07_26_2300,
          undefined,
          'ios',
        );
        expect(result.popups.map((p) => p.id)).toEqual(['ios-only', 'legacy']);
      });

      it('getActive > given platform android > then never a popup that is not marked for android', async () => {
        stubRead(SET);
        const service = await buildService();
        const result = await service.getActive(
          BKK_2026_07_26_2300,
          undefined,
          'android',
        );
        expect(result.popups.map((p) => p.id)).toEqual(['legacy']);
      });

      it('getActive > given platform web > then never a popup that is not marked for web', async () => {
        stubRead(SET);
        const service = await buildService();
        const result = await service.getActive(
          BKK_2026_07_26_2300,
          undefined,
          'web',
        );
        expect(result.popups.map((p) => p.id)).toEqual([
          'download-the-app',
          'legacy',
        ]);
      });

      // Founder decision 6 Nov 2026: installed app builds send no platform, so
      // the public route reads React Native's default User-Agent instead.
      describe('public route with no platform query', () => {
        const IOS_APP = 'GoGoCash/50 CFNetwork/1568 Darwin/25.0.0';
        // React Native 0.88's Android default: `<app label>/<versionName>`.
        const ANDROID_APP = 'GoGoCash/1.0.12';
        const SAFARI_IPHONE =
          'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

        async function listActive(platform?: string, userAgent?: string) {
          stubRead(SET);
          const controller = new AppOpenPopupController(await buildService());
          const result = await controller.listActive(
            undefined,
            platform,
            userAgent,
          );
          return result.popups.map((p) => p.id);
        }

        it("given the iOS app's User-Agent > then never the web-only popup", async () => {
          await expect(listActive(undefined, IOS_APP)).resolves.toEqual([
            'ios-only',
            'legacy',
          ]);
        });

        it("given the Android app's User-Agent > then never the web-only popup", async () => {
          await expect(listActive(undefined, ANDROID_APP)).resolves.toEqual([
            'legacy',
          ]);
        });

        it('given a browser User-Agent > then every active popup, the web-only one included', async () => {
          await expect(listActive(undefined, SAFARI_IPHONE)).resolves.toEqual([
            'download-the-app',
            'ios-only',
            'legacy',
          ]);
        });

        it('given an explicit platform > then it wins over the User-Agent', async () => {
          await expect(listActive('web', IOS_APP)).resolves.toEqual([
            'download-the-app',
            'legacy',
          ]);
        });
      });

      it('getActive > given no platform > then every active popup, as before #5117 (a browser or an unnamed caller)', async () => {
        stubRead(SET);
        const service = await buildService();
        const result = await service.getActive(BKK_2026_07_26_2300);
        expect(result.popups.map((p) => p.id)).toEqual([
          'download-the-app',
          'ios-only',
          'legacy',
        ]);
      });
    });

    it('returns an empty set when nothing has ever been saved', async () => {
      stubRead(null);
      const service = await buildService();
      await expect(service.getActive(BKK_2026_07_26_2300)).resolves.toEqual({
        popups: [],
      });
    });

    it('getActive > given country VN and no VN doc > then returns empty not the TH set', async () => {
      findOne.mockImplementation((filter: { market?: string }) => ({
        lean: () => ({
          exec: async () =>
            filter.market === 'VN'
              ? null
              : { popups: [storedItem({ popup_id: 'th-only' })] },
        }),
      }));
      const service = await buildService();
      await expect(
        service.getActive(BKK_2026_07_26_2300, 'VN'),
      ).resolves.toEqual({ popups: [] });
    });

    it('getActive > given country SG in the live registry and no SG doc > then keeps the Thai public read', async () => {
      listCountries.mockResolvedValue({
        countries: [...COMPILED_COUNTRIES, ...IDENTITY_COUNTRIES],
      });
      findOne.mockImplementation((filter: { market?: string }) => ({
        lean: () => ({
          exec: async () =>
            filter.market === 'SG'
              ? null
              : { popups: [storedItem({ popup_id: 'th-only' })] },
        }),
      }));
      const service = await buildService();
      const result = await service.getActive(BKK_2026_07_26_2300, 'SG');
      expect(result.popups.map((p) => p.id)).toEqual(['th-only']);
    });

    it('getActive > given country US in the live registry and no US doc > then keeps the Thai public read', async () => {
      listCountries.mockResolvedValue({
        countries: [...COMPILED_COUNTRIES, { iso2: 'US' }],
      });
      findOne.mockImplementation((filter: { market?: string }) => ({
        lean: () => ({
          exec: async () =>
            filter.market === 'US'
              ? null
              : { popups: [storedItem({ popup_id: 'th-only' })] },
        }),
      }));
      const service = await buildService();
      const result = await service.getActive(BKK_2026_07_26_2300, 'US');
      expect(result.popups.map((p) => p.id)).toEqual(['th-only']);
    });

    it('getActive > given country MM > then returns empty not TH', async () => {
      findOne.mockImplementation((filter: { market?: string }) => ({
        lean: () => ({
          exec: async () =>
            filter.market === 'MM'
              ? null
              : { popups: [storedItem({ popup_id: 'th-only' })] },
        }),
      }));
      const service = await buildService();
      await expect(
        service.getActive(BKK_2026_07_26_2300, 'MM'),
      ).resolves.toEqual({ popups: [] });
    });

    it('getActive > given country PH at 16:00Z with endDate 2026-07-26 > then empty (Manila already the 27th)', async () => {
      findOne.mockImplementation((filter: { market?: string }) => ({
        lean: () => ({
          exec: async () =>
            filter.market === 'PH'
              ? {
                  popups: [
                    storedItem({
                      popup_id: 'ends-26',
                      end_forever: false,
                      end_date: '2026-07-26',
                    }),
                  ],
                }
              : null,
        }),
      }));
      const service = await buildService();
      await expect(
        service.getActive(BKK_2026_07_26_2300, 'PH'),
      ).resolves.toEqual({ popups: [] });
    });

    it('getActive > given countries.list throws > then still filters with the compiled timezone', async () => {
      listCountries.mockRejectedValue(new Error('mongo down'));
      stubRead({
        popups: [
          storedItem({
            popup_id: 'ends-26',
            end_forever: false,
            end_date: '2026-07-26',
          }),
        ],
      });
      const service = await buildService();
      const result = await service.getActive(BKK_2026_07_26_2300);
      expect(result.popups.map((popup) => popup.id)).toEqual(['ends-26']);
    });

    it('getActive > given countries.list throws for PH > then still uses compiled Manila', async () => {
      listCountries.mockRejectedValue(new Error('mongo down'));
      findOne.mockImplementation((filter: { market?: string }) => ({
        lean: () => ({
          exec: async () =>
            filter.market === 'PH'
              ? {
                  popups: [
                    storedItem({
                      popup_id: 'ends-26',
                      end_forever: false,
                      end_date: '2026-07-26',
                    }),
                  ],
                }
              : null,
        }),
      }));
      const service = await buildService();
      await expect(
        service.getActive(BKK_2026_07_26_2300, 'PH'),
      ).resolves.toEqual({ popups: [] });
    });

    it('getActive > given country VN at the same instant > then still includes ends-today', async () => {
      findOne.mockImplementation((filter: { market?: string }) => ({
        lean: () => ({
          exec: async () =>
            filter.market === 'VN'
              ? {
                  popups: [
                    storedItem({
                      popup_id: 'ends-26',
                      end_forever: false,
                      end_date: '2026-07-26',
                    }),
                  ],
                }
              : null,
        }),
      }));
      const service = await buildService();
      const result = await service.getActive(BKK_2026_07_26_2300, 'VN');
      expect(result.popups.map((popup) => popup.id)).toEqual(['ends-26']);
    });
  });

  describe('uploadArtwork', () => {
    it('reuses the shared R2 stored-media path under the popup folder', async () => {
      upload.mockResolvedValue(
        'https://cdn.gogocash.co/app-open-popups/x.webp',
      );
      const service = await buildService();
      const file = { originalname: 'x.png' } as Express.Multer.File;
      await expect(service.uploadArtwork(file)).resolves.toEqual({
        url: 'https://cdn.gogocash.co/app-open-popups/x.webp',
      });
      expect(upload).toHaveBeenCalledWith(file, MEDIA_FOLDER.APP_OPEN_POPUPS);
    });

    it('rejects a missing file rather than calling storage with undefined', async () => {
      const service = await buildService();
      await expect(
        service.uploadArtwork(undefined as unknown as Express.Multer.File),
      ).rejects.toThrow(/file/i);
      expect(upload).not.toHaveBeenCalled();
    });

    it('blocks a country team from uploading worldwide popup artwork', async () => {
      const service = await buildService();
      await expect(
        service.uploadArtwork(
          { originalname: 'x.png' } as Express.Multer.File,
          {
            scope: { kind: 'country', countryCodes: ['TH'] },
            countrySet: ['TH'],
          },
        ),
      ).rejects.toThrow(
        'Country teams cannot change worldwide brand settings.',
      );
      expect(upload).not.toHaveBeenCalled();
    });
  });
});
