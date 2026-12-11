import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import {
  FLOATING_WIDGET_ANIMATED_MAX_BYTES,
  SEEDED_COUNTRY_CODES,
} from '@gogocash/contracts';

import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  HQ_ACCESS,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import { CountriesService } from 'src/countries/countries.service';
import {
  TRANSACTION_PORT_PROVIDER,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import { MEDIA_FOLDER } from 'src/media/media-folders.config';
import { R2ObjectStorageService } from 'src/media/r2-object-storage.service';
import { StoredMediaService } from 'src/media/stored-media.service';

import type { ReplaceFloatingWidgetSetDto } from './dto/floating-widget.dto';
import { FLOATING_WIDGET_PORT_PROVIDER } from './floating-widget.mongo.adapter';
import { FloatingWidgetService } from './floating-widget.service';
import { FloatingWidgetSet } from './schemas/floating-widget-set.schema';

const MEDIA = 'https://media.gogocash.co';
/** 2026-09-27 12:00 Asia/Bangkok. */
const NOW = new Date('2026-09-27T05:00:00.000Z');
const ACTOR = { id: 'admin-1', label: 'ops@gogocash.co' };
const VN_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['VN'] },
  countrySet: ['VN'],
};
const TH_COUNTRY_TEAM: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const MAINLAND_REGION: AdminGeoAccess = {
  scope: { kind: 'region', regionIds: ['sea-mainland'] },
  countrySet: ['TH', 'VN', 'LA'],
};

function storedRow(overrides: Record<string, unknown> = {}) {
  return {
    widget_id: 'fw-a',
    enabled: true,
    priority: 10,
    label: 'Daily quest',
    image_static_url: `${MEDIA}/floating-widget/a.webp`,
    image_animated_url: null,
    motion: 'bob',
    link_kind: 'app',
    link: 'quest',
    starts_at: new Date('2026-09-26T17:00:00.000Z'),
    ends_at: new Date('2026-09-28T17:00:00.000Z'),
    ...overrides,
  };
}

function input(overrides: Record<string, unknown> = {}) {
  return {
    widgetId: 'fw-a',
    enabled: true,
    priority: 10,
    label: 'Daily quest',
    imageStaticUrl: `${MEDIA}/floating-widget/a.webp`,
    imageAnimatedUrl: null,
    motion: 'bob',
    link: { kind: 'app', destination: 'quest' },
    startsAt: '2026-09-27T00:00:00+07:00',
    endsAt: '2026-09-29T00:00:00+07:00',
    ...overrides,
  } as unknown as ReplaceFloatingWidgetSetDto['widgets'][number];
}

const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);

function gif(size = 64): Buffer {
  const buffer = Buffer.alloc(size, 0);
  buffer.write('GIF89a', 0, 'latin1');
  return buffer;
}

function file(buffer: Buffer, overrides: Partial<Express.Multer.File> = {}) {
  return {
    fieldname: 'file',
    originalname: 'Promo Bubble.png',
    encoding: '7bit',
    mimetype: 'image/png',
    size: buffer.length,
    buffer,
    ...overrides,
  } as Express.Multer.File;
}

describe('FloatingWidgetService', () => {
  it('round trips appearance and preserves omitted values by stable id on replacement', async () => {
    let doc = { key: 'TH', widgets: [storedRow()] };
    findOne.mockImplementation(() => {
      const q = { session: () => q, lean: () => ({ exec: async () => doc }) };
      return q;
    });
    findOneAndUpdate.mockImplementation((_filter, update) => {
      doc = { ...doc, ...update.$set };
      return { lean: () => ({ exec: async () => doc }) };
    });
    const appearance = { size: 80, shape: 'artwork', corner: 'top-left' };
    const save = (value: Record<string, unknown>) =>
      service.replaceSet('TH', { widgets: [input(value)] }, ACTOR, HQ_ACCESS);
    expect((await save({ appearance })).widgets[0].appearance).toEqual(
      appearance,
    );
    expect(
      (await save({ label: 'Updated label' })).widgets[0].appearance,
    ).toEqual(appearance);
    expect((await service.getActive('TH', NOW)).widget?.appearance).toEqual(
      appearance,
    );
    expect((await save({ appearance: null })).widgets[0].appearance).toBeNull();
    expect((await save({ appearance })).widgets[0].widgetId).toBe('fw-a');
    expect(
      (await save({ widgetId: 'fw-new' })).widgets[0].appearance ?? null,
    ).toBeNull();
  });

  it('rejects unsupported widget geometry', async () => {
    await expect(
      service.replaceSet(
        'TH',
        {
          widgets: [
            input({
              appearance: { size: 100, shape: 'circle', corner: 'top-left' },
            }),
          ],
        },
        ACTOR,
        HQ_ACCESS,
      ),
    ).rejects.toThrow();
    expect(findOneAndUpdate).not.toHaveBeenCalled();
  });
  const findOne = jest.fn();
  const findOneAndUpdate = jest.fn();
  const upload = jest.fn();
  const uploadFile = jest.fn();
  const listIso2Codes = jest.fn();
  const append = jest.fn();
  const appendRequired = jest.fn();
  const session = {
    withTransaction: jest.fn(async (work: () => Promise<unknown>) => work()),
    endSession: jest.fn(async () => undefined),
  };
  const startSession = jest.fn();
  const previousFlag = process.env.FLOATING_WIDGET_ENABLED;
  const previousMediaBase = process.env.R2_PUBLIC_BASE_URL;

  let service: FloatingWidgetService;

  /** Sessions each `findOne` was bound to, in call order (undefined = none). */
  let readSessions: unknown[] = [];
  let recordedActivitySessions: unknown[] = [];

  function stubRead(docsByKey: Record<string, unknown>) {
    findOne.mockImplementation((filter: { key?: string }) => {
      const index = readSessions.push(undefined) - 1;
      const q = {
        session: (bound: unknown) => {
          readSessions[index] = bound;
          return q;
        },
        lean: () => ({
          exec: async () => docsByKey[filter.key ?? ''] ?? null,
        }),
      };
      return q;
    });
  }

  function stubWrite(doc: unknown) {
    findOneAndUpdate.mockReturnValue({
      lean: () => ({ exec: async () => doc }),
    });
  }

  beforeEach(async () => {
    jest.resetAllMocks();
    process.env.FLOATING_WIDGET_ENABLED = '1';
    delete process.env.R2_PUBLIC_BASE_URL;
    listIso2Codes.mockResolvedValue([...SEEDED_COUNTRY_CODES]);
    append.mockResolvedValue(undefined);
    appendRequired.mockImplementation(async (_entry: unknown, tx: unknown) => {
      if (tx && typeof tx === 'object' && 'kind' in tx) {
        recordedActivitySessions.push(mongoSessionOf(tx as never));
      }
    });
    session.withTransaction.mockImplementation(
      async (work: () => Promise<unknown>) => work(),
    );
    session.endSession.mockResolvedValue(undefined);
    startSession.mockResolvedValue(session);
    readSessions = [];
    recordedActivitySessions = [];
    stubRead({});

    const moduleRef = await Test.createTestingModule({
      providers: [
        FloatingWidgetService,
        FLOATING_WIDGET_PORT_PROVIDER,
        TRANSACTION_PORT_PROVIDER,
        {
          provide: getModelToken(FloatingWidgetSet.name),
          useValue: { findOne, findOneAndUpdate },
        },
        { provide: StoredMediaService, useValue: { upload } },
        { provide: R2ObjectStorageService, useValue: { uploadFile } },
        { provide: CountriesService, useValue: { listIso2Codes } },
        {
          provide: AdminActivityService,
          useValue: { append, appendRequiredInTx: appendRequired },
        },
        { provide: getConnectionToken(), useValue: { startSession } },
      ],
    }).compile();
    service = moduleRef.get(FloatingWidgetService);
  });

  afterAll(() => {
    if (previousFlag === undefined) delete process.env.FLOATING_WIDGET_ENABLED;
    else process.env.FLOATING_WIDGET_ENABLED = previousFlag;
    if (previousMediaBase === undefined) delete process.env.R2_PUBLIC_BASE_URL;
    else process.env.R2_PUBLIC_BASE_URL = previousMediaBase;
  });

  describe('getActive (public)', () => {
    it('returns { widget: null } with the flag off and never touches Mongo or the registry', async () => {
      for (const value of [undefined, '0', 'true']) {
        if (value === undefined) delete process.env.FLOATING_WIDGET_ENABLED;
        else process.env.FLOATING_WIDGET_ENABLED = value;
        await expect(service.getActive('TH', NOW)).resolves.toEqual({
          widget: null,
        });
      }
      expect(findOne).not.toHaveBeenCalled();
      expect(listIso2Codes).not.toHaveBeenCalled();
    });

    it('serves the TH set for an omitted, blank or TH country', async () => {
      stubRead({ TH: { widgets: [storedRow()] } });
      for (const country of [undefined, '', '  ', 'TH', 'th']) {
        const result = await service.getActive(country, NOW);
        expect(result.widget?.id).toBe('fw-a');
      }
      expect(findOne).toHaveBeenCalledWith({ key: 'TH' });
    });

    it('serves a CMS market its own set and never another market', async () => {
      stubRead({
        TH: { widgets: [storedRow({ widget_id: 'th' })] },
        VN: { widgets: [storedRow({ widget_id: 'vn' })] },
      });
      await expect(service.getActive('vn', NOW)).resolves.toMatchObject({
        widget: { id: 'vn' },
      });
    });

    it('keeps a CMS market without a set empty instead of leaking Thai widgets', async () => {
      stubRead({ TH: { widgets: [storedRow({ widget_id: 'th' })] } });
      await expect(service.getActive('VN', NOW)).resolves.toEqual({
        widget: null,
      });
      expect(findOne).not.toHaveBeenCalledWith({ key: 'TH' });
    });

    it('falls a registered browse region without a set back to TH, like the popup feed', async () => {
      stubRead({ TH: { widgets: [storedRow({ widget_id: 'th' })] } });
      await expect(service.getActive('SG', NOW)).resolves.toMatchObject({
        widget: { id: 'th' },
      });
    });

    it('returns null for an unregistered or malformed country without reading a set', async () => {
      stubRead({ TH: { widgets: [storedRow()] } });
      for (const country of ['ZZ', 'THA', '1', '../TH']) {
        await expect(service.getActive(country, NOW)).resolves.toEqual({
          widget: null,
        });
      }
      expect(findOne).not.toHaveBeenCalled();
    });

    it('uses the compiled seed when the country registry is unreachable instead of 500ing', async () => {
      listIso2Codes.mockRejectedValue(new Error('mongo down'));
      stubRead({ TH: { widgets: [storedRow()] } });
      await expect(service.getActive('TH', NOW)).resolves.toMatchObject({
        widget: { id: 'fw-a' },
      });
    });

    it('returns null when the market has no document or nothing is live', async () => {
      await expect(service.getActive('TH', NOW)).resolves.toEqual({
        widget: null,
      });
      stubRead({
        TH: {
          widgets: [
            storedRow({
              starts_at: new Date('2026-09-28T00:00:00.000Z'),
              ends_at: new Date('2026-09-29T00:00:00.000Z'),
            }),
          ],
        },
      });
      await expect(service.getActive('TH', NOW)).resolves.toEqual({
        widget: null,
      });
    });

    it('checks media against the configured R2 origin', async () => {
      process.env.R2_PUBLIC_BASE_URL = 'https://pub-abc.r2.dev';
      stubRead({ TH: { widgets: [storedRow()] } });
      await expect(service.getActive('TH', NOW)).resolves.toEqual({
        widget: null,
      });
      stubRead({
        TH: {
          widgets: [
            storedRow({
              image_static_url: 'https://pub-abc.r2.dev/floating-widget/a.webp',
            }),
          ],
        },
      });
      await expect(service.getActive('TH', NOW)).resolves.toMatchObject({
        widget: { imageUrl: 'https://pub-abc.r2.dev/floating-widget/a.webp' },
      });
    });
  });

  describe('getSet (admin)', () => {
    it('returns the whole set for the market, including disabled rows, in set order', async () => {
      stubRead({
        VN: {
          widgets: [
            storedRow({ widget_id: 'a', enabled: false }),
            storedRow({ widget_id: 'b' }),
          ],
        },
      });
      const result = await service.getSet('vn', HQ_ACCESS);
      expect(result.market).toBe('VN');
      expect(result.widgets.map((w) => [w.widgetId, w.enabled])).toEqual([
        ['a', false],
        ['b', true],
      ]);
    });

    it('returns an empty set for a market without a document', async () => {
      await expect(service.getSet('TH', HQ_ACCESS)).resolves.toEqual({
        market: 'TH',
        widgets: [],
      });
    });

    it('400s a blank, malformed or unregistered market', async () => {
      for (const market of ['', ' ', 'THA', 'ZZ', '../x']) {
        await expect(service.getSet(market, HQ_ACCESS)).rejects.toBeInstanceOf(
          BadRequestException,
        );
      }
    });

    it('403s a country-scoped admin reading another market', async () => {
      await expect(service.getSet('TH', VN_ONLY)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      await expect(service.getSet('VN', VN_ONLY)).resolves.toMatchObject({
        market: 'VN',
      });
    });
  });

  describe('replaceSet (admin)', () => {
    it('upserts the per-market singleton with stored rows and returns the saved set', async () => {
      stubWrite({ key: 'VN', market: 'VN', widgets: [storedRow()] });

      const result = await service.replaceSet(
        'vn',
        { widgets: [input()] },
        ACTOR,
        HQ_ACCESS,
      );

      expect(findOneAndUpdate).toHaveBeenCalledTimes(1);
      const [filter, update, options] = findOneAndUpdate.mock.calls[0];
      expect(filter).toEqual({ key: 'VN' });
      expect(update.$set.key).toBe('VN');
      expect(update.$set.market).toBe('VN');
      expect(update.$set.widgets).toHaveLength(1);
      expect(update.$set.widgets[0]).toMatchObject({
        widget_id: 'fw-a',
        link_kind: 'app',
        link: 'quest',
      });
      expect(update.$set.widgets[0].starts_at).toEqual(
        new Date('2026-09-26T17:00:00.000Z'),
      );
      expect(options).toMatchObject({
        upsert: true,
        returnDocument: 'after',
        runValidators: true,
      });
      expect(result).toEqual({
        market: 'VN',
        widgets: [expect.objectContaining({ widgetId: 'fw-a' })],
      });
    });

    it('writes one admin activity row with ids and enums only — no URLs, labels or links', async () => {
      stubRead({ VN: { widgets: [storedRow({ widget_id: 'old' })] } });
      stubWrite({ widgets: [storedRow()] });

      await service.replaceSet(
        'VN',
        {
          widgets: [
            input(),
            input({
              widgetId: 'fw-b',
              enabled: false,
              link: { kind: 'external', url: 'https://www.gogocash.co/p' },
            }),
          ],
        },
        ACTOR,
        HQ_ACCESS,
      );

      expect(appendRequired).toHaveBeenCalledTimes(1);
      const row = appendRequired.mock.calls[0][0];
      expect(row).toMatchObject({
        actor_type: 'admin',
        actor_id: 'admin-1',
        actor_label: 'ops@gogocash.co',
        action: 'floating_widget.replaced',
        entity_type: 'floating_widget_set',
        entity_id: 'VN',
        metadata: {
          market: 'VN',
          widget_count: 2,
          enabled_count: 1,
          widget_ids: ['fw-a', 'fw-b'],
          previous_widget_ids: ['old'],
          link_kinds: ['app', 'external'],
        },
      });
      const serialized = JSON.stringify(row);
      expect(serialized).not.toMatch(/https?:/);
      expect(serialized).not.toMatch(/Daily quest/);
      expect(serialized).not.toMatch(/quest"/);
    });

    it('clears a market with an empty set, still audited', async () => {
      stubWrite({ widgets: [] });
      await expect(
        service.replaceSet('TH', { widgets: [] }, ACTOR, HQ_ACCESS),
      ).resolves.toEqual({ market: 'TH', widgets: [] });
      expect(findOneAndUpdate.mock.calls[0][1].$set.widgets).toEqual([]);
      expect(appendRequired).toHaveBeenCalledTimes(1);
    });

    it('reads the previous set, writes the new one and its audit row in one transaction', async () => {
      stubRead({ VN: { widgets: [storedRow({ widget_id: 'old' })] } });
      stubWrite({ widgets: [storedRow()] });

      await service.replaceSet('VN', { widgets: [input()] }, ACTOR, HQ_ACCESS);

      expect(startSession).toHaveBeenCalledTimes(1);
      expect(session.withTransaction).toHaveBeenCalledTimes(1);
      // The previous-ids snapshot is read inside the same transaction.
      expect(readSessions).toEqual([session]);
      expect(findOneAndUpdate.mock.calls[0][2]).toMatchObject({ session });
      expect(appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'floating_widget.replaced' }),
        expect.objectContaining({ kind: 'transaction-token' }),
      );
      expect(recordedActivitySessions).toEqual([session]);
      expect(append).not.toHaveBeenCalled();
      expect(session.endSession).toHaveBeenCalledTimes(1);
    });

    it('fails the whole replace when the audit row cannot be written, so no set changes unaudited', async () => {
      stubWrite({ widgets: [] });
      appendRequired.mockRejectedValue(new Error('audit down'));
      let committed = false;
      session.withTransaction.mockImplementation(
        async (work: () => Promise<unknown>) => {
          await work();
          committed = true;
        },
      );

      await expect(
        service.replaceSet('TH', { widgets: [] }, ACTOR, HQ_ACCESS),
      ).rejects.toThrow('audit down');
      // The set write ran inside the transaction that the audit failure aborts.
      expect(findOneAndUpdate.mock.calls[0][2]).toMatchObject({ session });
      expect(committed).toBe(false);
      expect(session.endSession).toHaveBeenCalledTimes(1);
    });

    it.each([
      [
        'an unknown app destination',
        input({ link: { kind: 'app', destination: 'withdraw' } }),
        /widgets\[0\]\.link/,
      ],
      [
        'a parameterised key without its id',
        input({ link: { kind: 'app', destination: 'shop:' } }),
        /widgets\[0\]\.link/,
      ],
      [
        'an http external link',
        input({ link: { kind: 'external', url: 'http://www.gogocash.co' } }),
        /widgets\[0\]\.link/,
      ],
      [
        'a javascript: external link',
        input({ link: { kind: 'external', url: 'javascript:alert(1)' } }),
        /widgets\[0\]\.link/,
      ],
      [
        'a window that ends before it starts',
        input({
          startsAt: '2026-09-29T00:00:00+07:00',
          endsAt: '2026-09-28T00:00:00+07:00',
        }),
        /widgets\[0\].*window/,
      ],
      [
        'a static image off the media host',
        input({ imageStaticUrl: 'https://evil.example/a.webp' }),
        /widgets\[0\]\.imageStaticUrl.*media host/,
      ],
      [
        'an animated image off the media host',
        input({ imageAnimatedUrl: 'https://evil.example/a.gif' }),
        /widgets\[0\]\.imageAnimatedUrl.*media host/,
      ],
      [
        'a static image from another media-host folder (never byte-checked)',
        input({ imageStaticUrl: `${MEDIA}/app-open-popups/1-hero.png` }),
        /widgets\[0\]\.imageStaticUrl.*media host/,
      ],
      [
        'a multi-MB animated image from another media-host folder',
        input({ imageAnimatedUrl: `${MEDIA}/app-open-popups/1-10mb-loop.gif` }),
        /widgets\[0\]\.imageAnimatedUrl.*media host/,
      ],
      [
        'animated art in the static slot (Reduce Motion would animate)',
        input({
          imageStaticUrl: `${MEDIA}/floating-widget-animated/1-loop.gif`,
        }),
        /widgets\[0\]\.imageStaticUrl.*media host/,
      ],
      [
        'still art in the animated slot',
        input({ imageAnimatedUrl: `${MEDIA}/floating-widget/1-bubble.webp` }),
        /widgets\[0\]\.imageAnimatedUrl.*media host/,
      ],
    ])(
      '400s %s without writing or auditing',
      async (_name, widget, message) => {
        const run = service.replaceSet(
          'TH',
          { widgets: [widget] },
          ACTOR,
          HQ_ACCESS,
        );
        await expect(run).rejects.toBeInstanceOf(BadRequestException);
        await expect(
          service.replaceSet('TH', { widgets: [widget] }, ACTOR, HQ_ACCESS),
        ).rejects.toThrow(message);
        expect(findOneAndUpdate).not.toHaveBeenCalled();
        expect(appendRequired).not.toHaveBeenCalled();
      },
    );

    it('saves an animated image from the animated upload folder', async () => {
      stubWrite({ widgets: [] });
      await service.replaceSet(
        'TH',
        {
          widgets: [
            input({
              imageAnimatedUrl: `${MEDIA}/floating-widget-animated/1-floating-widget-animated.gif`,
            }),
          ],
        },
        ACTOR,
        HQ_ACCESS,
      );
      expect(
        findOneAndUpdate.mock.calls[0][1].$set.widgets[0].image_animated_url,
      ).toBe(
        `${MEDIA}/floating-widget-animated/1-floating-widget-animated.gif`,
      );
    });

    it('400s duplicate widget ids and more than three widgets even if the DTO is bypassed', async () => {
      await expect(
        service.replaceSet(
          'TH',
          { widgets: [input(), input()] },
          ACTOR,
          HQ_ACCESS,
        ),
      ).rejects.toThrow(/duplicate/i);
      await expect(
        service.replaceSet(
          'TH',
          {
            widgets: [
              input({ widgetId: 'a' }),
              input({ widgetId: 'b' }),
              input({ widgetId: 'c' }),
              input({ widgetId: 'd' }),
            ],
          },
          ACTOR,
          HQ_ACCESS,
        ),
      ).rejects.toThrow(/at most 3/);
      expect(findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('403s a country-scoped admin writing another market, before any write', async () => {
      await expect(
        service.replaceSet('TH', { widgets: [input()] }, ACTOR, VN_ONLY),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(findOneAndUpdate).not.toHaveBeenCalled();
      expect(appendRequired).not.toHaveBeenCalled();
    });

    it('lets a country team write its own CMS market', async () => {
      stubWrite({ widgets: [storedRow()] });
      await expect(
        service.replaceSet('VN', { widgets: [input()] }, ACTOR, VN_ONLY),
      ).resolves.toMatchObject({ market: 'VN' });
    });

    it('403s a TH country team on the TH set, which is also the fallback other markets read', async () => {
      await expect(
        service.replaceSet(
          'TH',
          { widgets: [input()] },
          ACTOR,
          TH_COUNTRY_TEAM,
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(findOneAndUpdate).not.toHaveBeenCalled();
      expect(appendRequired).not.toHaveBeenCalled();
      // Reading it stays inside the team's scope.
      await expect(
        service.getSet('TH', TH_COUNTRY_TEAM),
      ).resolves.toMatchObject({ market: 'TH' });
    });

    it('lets a region lead covering TH write the TH set', async () => {
      stubWrite({ widgets: [storedRow()] });
      await expect(
        service.replaceSet(
          'TH',
          { widgets: [input()] },
          ACTOR,
          MAINLAND_REGION,
        ),
      ).resolves.toMatchObject({ market: 'TH' });
    });

    it('400s an unregistered market before any write', async () => {
      await expect(
        service.replaceSet('ZZ', { widgets: [] }, ACTOR, HQ_ACCESS),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('surfaces an audit failure instead of reporting a silent success', async () => {
      stubWrite({ widgets: [] });
      appendRequired.mockRejectedValue(new Error('audit down'));
      await expect(
        service.replaceSet('TH', { widgets: [] }, ACTOR, HQ_ACCESS),
      ).rejects.toThrow('audit down');
    });
  });

  describe('uploadMedia (admin)', () => {
    beforeEach(() => {
      upload.mockResolvedValue(`${MEDIA}/floating-widget/1-promo-bubble.webp`);
      uploadFile.mockResolvedValue({
        bucket: 'media',
        objectKey: 'floating-widget-animated/1-floating-widget-animated.gif',
        publicUrl: `${MEDIA}/floating-widget-animated/1-floating-widget-animated.gif`,
      });
    });

    it('400s a missing file', async () => {
      await expect(
        service.uploadMedia(undefined, undefined, ACTOR),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('400s bytes that are not PNG, WebP or GIF, whatever the declared type says', async () => {
      const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]);
      await expect(
        service.uploadMedia(
          file(jpeg, { mimetype: 'image/png' }),
          undefined,
          ACTOR,
        ),
      ).rejects.toThrow(/PNG, WebP or GIF/);
      expect(upload).not.toHaveBeenCalled();
      expect(uploadFile).not.toHaveBeenCalled();
    });

    it('sends a static PNG through the optimising media pipeline into the floating-widget folder', async () => {
      const result = await service.uploadMedia(
        file(PNG, { mimetype: 'text/html' }),
        'static',
        ACTOR,
      );
      expect(result).toEqual({
        url: `${MEDIA}/floating-widget/1-promo-bubble.webp`,
      });
      expect(upload).toHaveBeenCalledTimes(1);
      const [sentFile, folder] = upload.mock.calls[0];
      expect(folder).toBe(MEDIA_FOLDER.FLOATING_WIDGET);
      // The stored Content-Type comes from the bytes, not the client label.
      expect(sentFile.mimetype).toBe('image/png');
      expect(uploadFile).not.toHaveBeenCalled();
    });

    it('stores an animated GIF byte-identical (the optimiser would drop frames) in the animated folder', async () => {
      const bytes = gif(2048);
      const result = await service.uploadMedia(
        file(bytes, {
          originalname: 'Dancing Mascot!!.GIF',
          mimetype: 'application/octet-stream',
        }),
        undefined,
        ACTOR,
      );
      expect(result.url).toBe(
        `${MEDIA}/floating-widget-animated/1-floating-widget-animated.gif`,
      );
      expect(upload).not.toHaveBeenCalled();
      expect(uploadFile).toHaveBeenCalledTimes(1);
      const [sentFile, prefix, access] = uploadFile.mock.calls[0];
      // Its own folder: only this byte-checked path writes there, so a save
      // can require the animated slot to point into it.
      expect(prefix).toBe('floating-widget-animated');
      expect(access).toBe('public');
      expect(sentFile.buffer).toBe(bytes);
      expect(sentFile.mimetype).toBe('image/gif');
      expect(sentFile.originalname).toBe('floating-widget-animated.gif');
    });

    it('400s an animated upload over 300 KB without storing it', async () => {
      await expect(
        service.uploadMedia(
          file(gif(FLOATING_WIDGET_ANIMATED_MAX_BYTES + 1)),
          'animated',
          ACTOR,
        ),
      ).rejects.toThrow(/300 KB/);
      expect(uploadFile).not.toHaveBeenCalled();
    });

    it('400s a GIF sent to the static slot', async () => {
      await expect(
        service.uploadMedia(file(gif()), 'static', ACTOR),
      ).rejects.toThrow(/PNG or a still WebP/);
      expect(upload).not.toHaveBeenCalled();
    });

    it('audits the upload with kind, format and size only — never the URL or file name', async () => {
      await service.uploadMedia(file(PNG), undefined, ACTOR);
      expect(append).toHaveBeenCalledTimes(1);
      const row = append.mock.calls[0][0];
      expect(row).toMatchObject({
        actor_type: 'admin',
        actor_id: 'admin-1',
        action: 'floating_widget.media_uploaded',
        entity_type: 'floating_widget_media',
        metadata: { kind: 'static', format: 'png', bytes: PNG.length },
      });
      const serialized = JSON.stringify(row);
      expect(serialized).not.toMatch(/https?:/);
      expect(serialized).not.toMatch(/Promo Bubble/);
    });
  });
});
