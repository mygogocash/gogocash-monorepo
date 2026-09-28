import 'reflect-metadata';
import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  ValidationPipe,
} from '@nestjs/common';
import mongoose from 'mongoose';
import type { Model } from 'mongoose';
import {
  SEEDED_COUNTRY_CODES,
  type FloatingWidgetInput,
} from '@gogocash/contracts';

import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from '../src/admin/activity/schemas/admin-activity-event.schema';
import { AdminActivityService } from '../src/admin/activity/admin-activity.service';
import {
  HQ_ACCESS,
  type AdminGeoAccess,
} from '../src/admin/scope/admin-geo-scope';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from '../src/common/validation-pipe.options';
import type { CountriesService } from '../src/countries/countries.service';
import { ReplaceFloatingWidgetSetDto } from '../src/floating-widget/dto/floating-widget.dto';
import { resolveFloatingWidgetMediaHost } from '../src/floating-widget/floating-widget-media';
import { FloatingWidgetService } from '../src/floating-widget/floating-widget.service';
import {
  FloatingWidgetSet,
  FloatingWidgetSetSchema,
} from '../src/floating-widget/schemas/floating-widget-set.schema';
import type { R2ObjectStorageService } from '../src/media/r2-object-storage.service';
import type { StoredMediaService } from '../src/media/stored-media.service';

import {
  describeLocalMongo,
  dropPerRunDatabase,
  perRunDatabaseUri,
} from './local-mongo-e2e';

/**
 * Stress suite for the v2 Home floating widget (plan D11/D12) against a REAL
 * replica set: the real `FloatingWidgetService`, real transactions with a
 * real audit append, the real unique `key` index and real query plans.
 *
 * Link safety is the headline: a widget opens a closed in-app key or an https
 * URL, and nothing else may be saved or served. Runs only when MONGO_URI is
 * a loopback URI (describe.skip otherwise, so CI stays green), in a per-run
 * database dropped afterwards (local-mongo-e2e.ts):
 *   MONGO_URI='mongodb://127.0.0.1:27017/<db>?replicaSet=rs0' \
 *     npm run test:e2e -w gogocash-api -- floating-widget-stress
 * Every collection is suffixed with this run's id and dropped in afterAll.
 */
const suite = describeLocalMongo;

const RUN = Date.now();
/** Index builds on a fresh database can be slow on a loaded machine. */
const SETUP_TIMEOUT_MS = 120_000;
const ACTOR = { id: `e2e-admin-${RUN}`, label: 'E2E Admin' };
/** Bangkok midnight 2026-10-01 is 2026-09-30T17:00:00Z. */
const START_ISO = '2026-10-01T00:00:00+07:00';
const END_ISO = '2026-10-02T00:00:00+07:00';
const START = Date.parse('2026-09-30T17:00:00.000Z');
const END = START + 24 * 3_600_000;

function statusOf(error: unknown): number | string {
  if (error instanceof HttpException) return error.getStatus();
  return error instanceof Error ? `${error.name}: ${error.message}` : 'unknown';
}

function planStages(plan: unknown): string[] {
  const stages: string[] = [];
  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    const record = node as Record<string, unknown>;
    if (typeof record.stage === 'string') stages.push(record.stage);
    for (const key of ['inputStage', 'queryPlan']) walk(record[key]);
    if (Array.isArray(record.inputStages)) record.inputStages.forEach(walk);
  };
  walk(plan);
  return stages;
}

suite('floating widget — real Mongo stress', () => {
  let connection: mongoose.Connection;
  let setModel: Model<FloatingWidgetSet>;
  let activityModel: Model<AdminActivityEvent>;
  let activity: AdminActivityService;
  let countries: CountriesService;
  const previousFlag = process.env.FLOATING_WIDGET_ENABLED;
  const previousMedia = process.env.R2_PUBLIC_BASE_URL;

  const host = () => resolveFloatingWidgetMediaHost();
  const staticUrl = (name = 'bubble-1.webp') =>
    `${host().origin}${host().staticPathPrefix}${name}`;
  const animatedUrl = (name = 'bubble-1.gif') =>
    `${host().origin}${host().animatedPathPrefix}${name}`;

  const newService = (activityService: AdminActivityService = activity) =>
    new FloatingWidgetService(
      setModel,
      {} as StoredMediaService,
      {} as R2ObjectStorageService,
      countries,
      activityService,
      connection,
    );

  function widget(
    overrides: Partial<FloatingWidgetInput> & Record<string, unknown> = {},
  ): FloatingWidgetInput {
    return {
      widgetId: 'fw-songkran',
      enabled: true,
      priority: 10,
      label: 'สงกรานต์ quest 💦',
      imageStaticUrl: staticUrl(),
      imageAnimatedUrl: null,
      motion: 'bob',
      link: { kind: 'app', destination: 'quest' },
      startsAt: START_ISO,
      endsAt: END_ISO,
      ...overrides,
    } as FloatingWidgetInput;
  }

  beforeAll(async () => {
    process.env.FLOATING_WIDGET_ENABLED = '1';
    delete process.env.R2_PUBLIC_BASE_URL;
    connection = await mongoose
      // autoIndex off: the set's unique indexes are built explicitly below.
      .createConnection(perRunDatabaseUri('floating_widget'), {
        autoIndex: false,
      })
      .asPromise();
    setModel = connection.model(
      FloatingWidgetSet.name,
      FloatingWidgetSetSchema,
      `floating_widget_sets_e2e_${RUN}`,
    );
    activityModel = connection.model(
      AdminActivityEvent.name,
      AdminActivityEventSchema,
      `admin_activity_events_fw_e2e_${RUN}`,
    );
    for (const model of [setModel, activityModel] as Model<any>[]) {
      await model.createCollection();
    }
    // The unique `key` index is what makes concurrent first saves converge.
    await setModel.createIndexes();
    activity = new AdminActivityService(activityModel);
    countries = {
      listIso2Codes: async () => SEEDED_COUNTRY_CODES,
    } as unknown as CountriesService;
  }, SETUP_TIMEOUT_MS);

  afterAll(async () => {
    if (previousFlag === undefined) delete process.env.FLOATING_WIDGET_ENABLED;
    else process.env.FLOATING_WIDGET_ENABLED = previousFlag;
    if (previousMedia === undefined) delete process.env.R2_PUBLIC_BASE_URL;
    else process.env.R2_PUBLIC_BASE_URL = previousMedia;
    if (!connection) return;
    await setModel?.collection.drop().catch(() => undefined);
    await activityModel?.collection.drop().catch(() => undefined);
    await dropPerRunDatabase(connection);
    await connection.close();
  }, SETUP_TIMEOUT_MS);

  it('persists appearance by stable id across old-client updates and a fresh reader; null resets', async () => {
    const service = newService();
    const appearance = {
      size: 80,
      shape: 'rounded-square',
      corner: 'top-left',
    } as const;
    const save = (overrides: Partial<FloatingWidgetInput>) =>
      service.replaceSet(
        'PH',
        { widgets: [widget(overrides)] },
        ACTOR,
        HQ_ACCESS,
      );
    await save({ appearance });
    expect(
      (await newService().getSet('PH', HQ_ACCESS)).widgets[0].appearance,
    ).toEqual(appearance);
    await save({ label: 'Old client edit' });
    expect(
      (await newService().getSet('PH', HQ_ACCESS)).widgets[0].appearance,
    ).toEqual(appearance);
    await save({ appearance: null });
    expect(
      (await newService().getSet('PH', HQ_ACCESS)).widgets[0].appearance,
    ).toBeNull();
    await service.replaceSet('PH', { widgets: [] }, ACTOR, HQ_ACCESS);
  });

  describe('link safety at save time', () => {
    async function save(link: unknown): Promise<number | 'saved'> {
      try {
        await newService().replaceSet(
          'LA',
          { widgets: [widget({ link: link as FloatingWidgetInput['link'] })] },
          ACTOR,
          HQ_ACCESS,
        );
        return 'saved';
      } catch (error) {
        return statusOf(error) as number;
      }
    }

    it.each([
      ['javascript:', 'javascript:alert(document.cookie)'],
      ['mixed-case javascript:', 'JaVaScRiPt:alert(1)'],
      [
        'data: URI',
        'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
      ],
      ['vbscript:', 'vbscript:msgbox(1)'],
      ['file:', 'file:///etc/passwd'],
      ['custom app scheme', 'gogocash://wallet/withdraw'],
      ['android intent', 'intent://scan/#Intent;scheme=zxing;end'],
      ['protocol-relative', '//evil.example/phish'],
      ['plain http', 'http://evil.example/'],
      ['credentials (host confusion)', 'https://gogocash.co@evil.example/'],
      ['user and password', 'https://user:pass@evil.example/'],
      ['leading space', ' https://ok.example/'],
      ['trailing newline', 'https://ok.example/\n'],
      ['bare scheme', 'https://'],
      ['relative path', '/wallet'],
      ['over 2048 characters', `https://ok.example/${'a'.repeat(2048)}`],
    ])('refuses an external %s link', async (_label, url) => {
      expect(await save({ kind: 'external', url })).toBe(400);
    });

    it.each([
      ['unknown key', 'evil'],
      ['a URL disguised as a key', 'https://evil.example'],
      ['javascript as a key', 'javascript:alert(1)'],
      ['param key without id', 'shop:'],
      ['param key alone', 'shop'],
      ['blank', '   '],
      ['prototype name', '__proto__'],
      ['prototype method', 'toString'],
      ['operator object', { $gt: '' }],
      ['array', ['quest']],
    ])('refuses an app destination: %s', async (_label, destination) => {
      expect(await save({ kind: 'app', destination })).toBe(400);
    });

    it.each([
      ['wrong kind', { kind: 'webview', url: 'https://ok.example/' }],
      ['missing url', { kind: 'external' }],
      ['null link', null],
    ])('refuses a malformed link: %s', async (_label, link) => {
      expect(await save(link)).toBe(400);
    });

    it.each([
      ['fixed key', { kind: 'app', destination: 'quest' }],
      [
        'shop id',
        { kind: 'app', destination: 'shop:64b000000000000000000003' },
      ],
      [
        'category with spaces and Thai',
        { kind: 'app', destination: 'category:อาหาร & Drinks' },
      ],
      ['quest round', { kind: 'app', destination: 'questRound:42' }],
      [
        'https with Thai path',
        { kind: 'external', url: 'https://gogocash.co/โปรโมชั่น?utm=fw' },
      ],
    ])('accepts %s', async (_label, link) => {
      expect(await save(link)).toBe('saved');
    });

    it('refuses images off the media host or in the wrong slot folder', async () => {
      const service = newService();
      for (const overrides of [
        { imageStaticUrl: 'https://evil.example/floating-widget/a.webp' },
        {
          imageStaticUrl: `${host().origin}.evil.example${host().staticPathPrefix}a.webp`,
        },
        { imageStaticUrl: animatedUrl() },
        {
          imageStaticUrl: `${host().origin}${host().staticPathPrefix}..%2Fbanner%2Fx.webp`,
        },
        { imageAnimatedUrl: staticUrl() },
        { imageAnimatedUrl: 'javascript:alert(1)' },
        {
          imageStaticUrl: `http://${new URL(host().origin).host}${host().staticPathPrefix}a.webp`,
        },
      ]) {
        const error = await service
          .replaceSet('LA', { widgets: [widget(overrides)] }, ACTOR, HQ_ACCESS)
          .catch((e) => e);
        expect(statusOf(error)).toBe(400);
      }
    });
  });

  describe('DTO boundary (the global ValidationPipe)', () => {
    const viaPipe = (value: unknown) =>
      new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS).transform(value, {
        type: 'body',
        metatype: ReplaceFloatingWidgetSetDto,
      });

    it.each([
      [
        '4 widgets',
        {
          widgets: Array.from({ length: 4 }, (_, i) =>
            widget({ widgetId: `fw-${i}` }),
          ),
        },
      ],
      ['unknown widget field', { widgets: [{ ...widget(), createdBy: 'x' }] }],
      ['unknown top-level field', { widgets: [widget()], market: 'VN' }],
      [
        'extra link key',
        {
          widgets: [
            widget({
              link: {
                kind: 'app',
                destination: 'quest',
                url: 'https://x',
              } as never,
            }),
          ],
        },
      ],
      ['priority 101', { widgets: [widget({ priority: 101 })] }],
      ['priority -1', { widgets: [widget({ priority: -1 })] }],
      ['priority 1.5', { widgets: [widget({ priority: 1.5 })] }],
      ['priority as string', { widgets: [widget({ priority: '5' as never })] }],
      ['41-character label', { widgets: [widget({ label: 'x'.repeat(41) })] }],
      ['blank label', { widgets: [widget({ label: '   ' })] }],
      ['widgetId with a slash', { widgets: [widget({ widgetId: 'fw/../x' })] }],
      [
        '65-character widgetId',
        { widgets: [widget({ widgetId: 'a'.repeat(65) })] },
      ],
      [
        'local-time window',
        { widgets: [widget({ startsAt: '2026-10-01T00:00:00' })] },
      ],
      ['unknown motion', { widgets: [widget({ motion: 'spin' as never })] }],
      [
        'image as operator',
        { widgets: [widget({ imageStaticUrl: { $ne: null } as never })] },
      ],
      ['widgets as operator', { widgets: { $size: 0 } }],
    ])('refuses %s', async (_label, value) => {
      await expect(viaPipe(value)).rejects.toBeInstanceOf(BadRequestException);
    });

    it('accepts a full set of three', async () => {
      await expect(
        viaPipe({
          widgets: [1, 2, 3].map((i) => widget({ widgetId: `fw-${i}` })),
        }),
      ).resolves.toBeDefined();
    });
  });

  describe('windows, priority and the public shape', () => {
    beforeAll(async () => {
      await newService().replaceSet(
        'VN',
        {
          widgets: [
            widget({ widgetId: 'fw-low', priority: 5, label: 'Low' }),
            widget({
              widgetId: 'fw-disabled-high',
              priority: 100,
              enabled: false,
              label: 'Disabled',
            }),
            widget({
              widgetId: 'fw-high',
              priority: 50,
              label: 'High',
              imageAnimatedUrl: animatedUrl(),
              link: { kind: 'external', url: 'https://gogocash.co/promo' },
              startsAt: '2026-10-01T06:00:00+07:00',
              endsAt: '2026-10-01T18:00:00+07:00',
            }),
          ],
        },
        ACTOR,
        HQ_ACCESS,
      );
    }, SETUP_TIMEOUT_MS);

    it.each([
      ['1 ms before Bangkok midnight', START - 1, null],
      ['exactly Bangkok midnight (start inclusive)', START, 'fw-low'],
      [
        '06:00 Bangkok: the higher priority opens',
        START + 6 * 3_600_000,
        'fw-high',
      ],
      ['17:59:59.999 Bangkok', START + 18 * 3_600_000 - 1, 'fw-high'],
      [
        '18:00 Bangkok: high ends (exclusive)',
        START + 18 * 3_600_000,
        'fw-low',
      ],
      ['1 ms before end', END - 1, 'fw-low'],
      ['exactly end (exclusive)', END, null],
    ])('%s -> %s', async (_label, nowMs, expected) => {
      const { widget: live } = await newService().getActive(
        'vn',
        new Date(nowMs),
      );
      expect(live?.id ?? null).toBe(expected);
    });

    it('serves only the public fields, never priority, enabled or the window start', async () => {
      const { widget: live } = await newService().getActive(
        'VN',
        new Date(START + 7 * 3_600_000),
      );
      expect(Object.keys(live ?? {}).sort()).toEqual(
        [
          'animatedImageUrl',
          'endsAt',
          'id',
          'imageUrl',
          'label',
          'link',
          'motion',
        ].sort(),
      );
      expect(live?.link).toEqual({
        kind: 'external',
        url: 'https://gogocash.co/promo',
      });
      expect(live?.endsAt).toBe('2026-10-01T11:00:00.000Z');
    });

    it('a tie in priority keeps set order', async () => {
      await newService().replaceSet(
        'PH',
        {
          widgets: [
            widget({ widgetId: 'fw-first', priority: 7 }),
            widget({ widgetId: 'fw-second', priority: 7 }),
          ],
        },
        ACTOR,
        HQ_ACCESS,
      );
      for (let i = 0; i < 5; i += 1) {
        const { widget: live } = await newService().getActive(
          'PH',
          new Date(START),
        );
        expect(live?.id).toBe('fw-first');
      }
    });

    it('rejects an empty or inverted window at save time', async () => {
      for (const window of [
        { startsAt: START_ISO, endsAt: START_ISO },
        { startsAt: END_ISO, endsAt: START_ISO },
      ]) {
        const error = await newService()
          .replaceSet('LA', { widgets: [widget(window)] }, ACTOR, HQ_ACCESS)
          .catch((e) => e);
        expect(statusOf(error)).toBe(400);
      }
    });

    it('hides hand-edited rows with an unsafe link or a foreign image, but shows them to the admin', async () => {
      const row = (overrides: Record<string, unknown>) => ({
        widget_id: 'fw-hand',
        enabled: true,
        priority: 99,
        label: 'Hand edited',
        image_static_url: staticUrl(),
        image_animated_url: null,
        motion: 'none',
        link_kind: 'app',
        link: 'quest',
        starts_at: new Date(START),
        ends_at: new Date(END),
        ...overrides,
      });
      for (const bad of [
        { link_kind: 'external', link: 'javascript:alert(1)' },
        { link_kind: 'external', link: '//evil.example' },
        { link_kind: 'app', link: 'https://evil.example' },
        { image_static_url: 'https://evil.example/x.webp' },
        { motion: 'spin' },
        { priority: 1000 },
        { widget_id: { $gt: '' } },
      ]) {
        await setModel.collection.updateOne(
          { key: 'MM' },
          { $set: { key: 'MM', market: 'MM', widgets: [row(bad)] } },
          { upsert: true },
        );
        const { widget: live } = await newService().getActive(
          'MM',
          new Date(START + 1000),
        );
        expect({ bad, live }).toEqual({ bad, live: null });
      }
      const admin = await newService().getSet('MM', HQ_ACCESS);
      expect(admin.widgets).toHaveLength(1);
    });
  });

  describe('market resolution and fail-closed reads', () => {
    it('never leaks another market and never reads when the flag is off', async () => {
      const service = newService();
      // SG has no set and is not a CMS market: it reads the TH set.
      await service.replaceSet(
        'TH',
        { widgets: [widget({ widgetId: 'fw-th' })] },
        ACTOR,
        HQ_ACCESS,
      );
      expect((await service.getActive('SG', new Date(START))).widget?.id).toBe(
        'fw-th',
      );
      // ID is a CMS market with no set: empty, never the Thai widget.
      expect(
        (await service.getActive('ID', new Date(START))).widget,
      ).toBeNull();
      for (const country of ['XX', '{"$gt":""}', 'Thailand; drop']) {
        expect(
          (await service.getActive(country, new Date(START))).widget,
        ).toBeNull();
      }

      const spy = jest.spyOn(setModel, 'findOne');
      process.env.FLOATING_WIDGET_ENABLED = 'true';
      try {
        expect(await service.getActive('TH', new Date(START))).toEqual({
          widget: null,
        });
        expect(spy).not.toHaveBeenCalled();
      } finally {
        process.env.FLOATING_WIDGET_ENABLED = '1';
        spy.mockRestore();
      }
    });
  });

  describe('concurrency and failure injection', () => {
    it('50 parallel first-ever saves of one market all succeed and leave exactly one document', async () => {
      const service = newService();
      const results = await Promise.allSettled(
        Array.from({ length: 50 }, (_, i) =>
          service.replaceSet(
            'ID',
            { widgets: [widget({ widgetId: `fw-race-${i}`, priority: i })] },
            ACTOR,
            HQ_ACCESS,
          ),
        ),
      );
      const failures = results
        .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
        .map((r) => statusOf(r.reason));
      expect(failures).toEqual([]);
      expect(await setModel.countDocuments({ key: 'ID' })).toBe(1);
      const saved = await setModel.findOne({ key: 'ID' }).lean();
      expect(saved?.widgets).toHaveLength(1);
      expect(saved?.widgets[0].widget_id).toMatch(/^fw-race-\d+$/);
      expect(
        await activityModel.countDocuments({
          action: 'floating_widget.replaced',
          entity_id: 'ID',
        }),
      ).toBe(50);
    }, 120_000);

    it('a thrown audit write leaves the stored set untouched and creates nothing for a new market', async () => {
      const failing = new AdminActivityService(activityModel);
      jest
        .spyOn(failing, 'appendRequired')
        .mockRejectedValue(new Error('audit store down'));
      const service = newService(failing);

      const before = await setModel.findOne({ key: 'VN' }).lean();
      await expect(
        service.replaceSet('VN', { widgets: [] }, ACTOR, HQ_ACCESS),
      ).rejects.toThrow('audit store down');
      const after = await setModel.findOne({ key: 'VN' }).lean();
      expect(after?.widgets).toEqual(before?.widgets);

      await expect(
        service.replaceSet('MY', { widgets: [widget()] }, ACTOR, HQ_ACCESS),
      ).rejects.toThrow('audit store down');
      expect(await setModel.countDocuments({ key: 'MY' })).toBe(0);
    });
  });

  describe('authorization and IDOR', () => {
    const vnCountryTeam: AdminGeoAccess = {
      scope: { kind: 'country', countryCodes: ['VN'] },
      countrySet: ['VN'],
    };

    it('a VN country team may manage VN only: TH (the shared fallback) and PH are refused', async () => {
      const service = newService();
      const thBefore = await setModel.findOne({ key: 'TH' }).lean();
      const phBefore = await setModel.findOne({ key: 'PH' }).lean();
      const attempts = await Promise.all([
        service
          .replaceSet('TH', { widgets: [] }, ACTOR, vnCountryTeam)
          .catch((e) => e),
        service
          .replaceSet('PH', { widgets: [] }, ACTOR, vnCountryTeam)
          .catch((e) => e),
        service.getSet('PH', vnCountryTeam).catch((e) => e),
        service.getSet('TH', vnCountryTeam).catch((e) => e),
      ]);
      for (const attempt of attempts) {
        expect(attempt).toBeInstanceOf(ForbiddenException);
      }
      expect((await setModel.findOne({ key: 'TH' }).lean())?.widgets).toEqual(
        thBefore?.widgets,
      );
      expect((await setModel.findOne({ key: 'PH' }).lean())?.widgets).toEqual(
        phBefore?.widgets,
      );
      await expect(service.getSet('VN', vnCountryTeam)).resolves.toMatchObject({
        market: 'VN',
      });
    });

    it('refuses malformed and operator-shaped market path segments', async () => {
      const service = newService();
      for (const market of ['', 'THA', '{"$gt":""}', 'T', 'ZZ', '../TH']) {
        await expect(service.getSet(market, HQ_ACCESS)).rejects.toBeInstanceOf(
          BadRequestException,
        );
      }
    });
  });

  describe('index use', () => {
    it('the public and admin read by market key is an index lookup', async () => {
      const plan = (await setModel.collection
        .find({ key: 'TH' })
        .limit(1)
        .explain('queryPlanner')) as Record<string, any>;
      const stages = planStages(plan.queryPlanner.winningPlan);
      // Mongo 8 answers a unique-index equality with EXPRESS_IXSCAN.
      expect(
        stages.some((stage) => ['IXSCAN', 'EXPRESS_IXSCAN'].includes(stage)),
      ).toBe(true);
      expect(stages).not.toContain('COLLSCAN');
    });
  });
});
