import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';

import { MEDIA_FOLDER } from 'src/media/media-folders.config';
import { StoredMediaService } from 'src/media/stored-media.service';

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
    ...overrides,
  } as unknown as ReplaceAppOpenPopupsDto['popups'][number];
}

describe('AppOpenPopupService', () => {
  const findOne = jest.fn();
  const findOneAndUpdate = jest.fn();
  const upload = jest.fn();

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
  });

  async function buildService() {
    const moduleRef = await Test.createTestingModule({
      providers: [
        AppOpenPopupService,
        {
          provide: getModelToken(AppOpenPopupSet.name),
          useValue: { findOne, findOneAndUpdate },
        },
        { provide: StoredMediaService, useValue: { upload } },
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
          },
        ],
      });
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
      expect(options).toEqual(expect.objectContaining({ upsert: true }));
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

    it('returns the canonical set the client should now render', async () => {
      stubWrite({
        popups: [storedItem({ popup_id: 'saved', order: 1 })],
      });
      const service = await buildService();
      const result = await service.replaceAll({ popups: [inputItem()] });
      expect(result.popups.map((p) => p.id)).toEqual(['saved']);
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

    it('returns an empty set when nothing has ever been saved', async () => {
      stubRead(null);
      const service = await buildService();
      await expect(service.getActive(BKK_2026_07_26_2300)).resolves.toEqual({
        popups: [],
      });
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
