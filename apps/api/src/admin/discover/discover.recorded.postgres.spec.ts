import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import type { Connection } from 'mongoose';
import request from 'supertest';

import { ADMIN_ACTIVITY_PORT_PROVIDER } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from 'src/admin/activity/schemas/admin-activity-event.schema';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import {
  RECORDED_BOOT_BUDGET_MS,
  RECORDED_BOOT_HOOK_TIMEOUT_MS,
  RECORDED_TEARDOWN_HOOK_TIMEOUT_MS,
  bootProgress,
  tearDownRecordedApp,
  withBootBudget,
} from 'src/test-support/recorded-boot';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  RECORDED_HQ_ADMIN,
  startRecordedApp,
  type BootHandles,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import {
  prismaOnPool,
  type SpecPrismaClient,
} from 'src/test-support/prisma-on-pool';

import { PostgresDiscoverSectionAdapter } from './discover-section.postgres.adapter';
import { DISCOVER_SECTION_PORT_PROVIDER } from './discover-section.mongo.adapter';
import { DiscoverSectionPort } from './discover-section.port';
import { DiscoverController } from './discover.controller';
import { DiscoverService } from './discover.service';
import {
  DiscoverSection,
  DiscoverSectionSchema,
} from './schemas/discover-section.schema';

/**
 * #6417 Part 1a: the recorded responses of the discover routes, with
 * `DiscoverSectionPort` on PostgreSQL and every other port on MongoDB.
 *
 * The files are `discover.recorded.mongo.spec.ts`'s files
 * (`src/test-support/recorded/admin-discover/`). Each step is compared byte
 * for byte on `response` (status, headers, body text) and on every effect
 * that is not this port's own store. `sections` and `saveCommands` are
 * MongoDB driver output for `discoversections`; they are left out.
 * `activity` stays on MongoDB and is compared. Nothing here re-records.
 *
 * `AdminScopeModule` stays on MongoDB. The port provider is replaced in this
 * test module only; `admin.module.ts` is untouched.
 */
externalPostgresConfigured();

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const skipReason: string | null = !baseMongoUri
  ? 'no real MongoDB: QA_LOCAL_MONGO_URI is not a loopback URI (use npm run test:mongo)'
  : ((reason) => (reason === null ? null : `no PostgreSQL: ${reason}`))(
      postgresTestSkipReason(),
    );
const describeBoth = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[discover recorded postgres spec] skipped: ${skipReason}`);
}

/** This port's own store. The replay does not compare these effect keys. */
const LEFT_OUT_EFFECTS = ['sections', 'saveCommands'] as const;

const RECORDINGS_DIR = path.resolve(
  __dirname,
  '../../test-support/recorded/admin-discover',
);

const HERO_ID = '6557d1000000000000000001';
const TRENDING_ID = '6557d1000000000000000002';
const RECORDED_AT = new Date('2026-11-15T05:00:00.000Z');

const TRANSPORT_HEADERS = new Set(['connection', 'date', 'keep-alive']);

const DO_NOT_FAKE = [
  'hrtime',
  'nextTick',
  'performance',
  'queueMicrotask',
  'setImmediate',
  'clearImmediate',
  'setInterval',
  'clearInterval',
  'setTimeout',
  'clearTimeout',
] as const;

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: DiscoverSection.name, schema: DiscoverSectionSchema },
      { name: AdminActivityEvent.name, schema: AdminActivityEventSchema },
    ]),
    AdminScopeModule,
  ],
  controllers: [DiscoverController],
  providers: [
    DiscoverService,
    DISCOVER_SECTION_PORT_PROVIDER,
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
    RolesGuard,
  ],
})
class DiscoverRecordedModule {}

const caller: Record<string, unknown> = { ...RECORDED_HQ_ADMIN };

type Recording = {
  request: RecordedRequest;
  response: { status: number; headers: Record<string, unknown>; body: unknown };
  effects?: { activity?: unknown };
};

const get = (requestPath: string): RecordedRequest => ({
  method: 'GET',
  path: requestPath,
});
const put = (requestPath: string, body: unknown): RecordedRequest => ({
  method: 'PUT',
  path: requestPath,
  body,
});
const post = (requestPath: string, body: unknown): RecordedRequest => ({
  method: 'POST',
  path: requestPath,
  body,
});
const del = (requestPath: string): RecordedRequest => ({
  method: 'DELETE',
  path: requestPath,
});

describeBoth('admin discover routes on PostgreSQL (#6417)', () => {
  jest.setTimeout(180_000);
  let server: TestPostgres;
  let pool: ReturnType<TestPostgres['newPool']>;
  let prisma: SpecPrismaClient;
  let schema: string;
  let adapter: PostgresDiscoverSectionAdapter | undefined;
  let bumpAfterRead = false;
  const handles: BootHandles = {};
  let booting: Promise<unknown> | undefined;
  let booted = false;
  let connection: Connection | undefined;
  const replayed = new Set<string>();
  let clockStep = 0;

  const port: DiscoverSectionPort = {
    listSections: () => adapter!.listSections(),
    findByType: async (type) => {
      const found = await adapter!.findByType(type);
      if (bumpAfterRead && found) {
        bumpAfterRead = false;
        await pool.query(
          `UPDATE "${schema}".discover_sections
           SET version = COALESCE(version, 0) + 1
           WHERE id = $1`,
          [found.id],
        );
      }
      return found;
    },
    findByTypeAndItem: (type, itemId) =>
      adapter!.findByTypeAndItem(type, itemId),
    replaceItems: (id, version, items) =>
      adapter!.replaceItems(id, version, items),
    addItem: (type, item) => adapter!.addItem(type, item),
    updateItem: (type, itemId, data) => adapter!.updateItem(type, itemId, data),
    removeItem: (type, itemId) => adapter!.removeItem(type, itemId),
  };

  const activity = changedRowsIn(
    () => {
      if (!connection) throw new Error('recorded app is not booted');
      return connection;
    },
    'admin_activity_events',
    { omitInsertedId: true },
  );

  beforeAll(async () => {
    jest.useFakeTimers({ now: RECORDED_AT, doNotFake: [...DO_NOT_FAKE] });
    server = await startTestPostgres();
    schema = await server.createSchema('recorded');
    pool = server.newPool(4);
    prisma = await prismaOnPool(pool);
    await applyMigrationFile(pool, '0016_discover_sections.sql', schema);
    adapter = new PostgresDiscoverSectionAdapter(prisma, schema);

    const database = `recorded_admin_discover_${process.pid}_${Date.now()}`;
    const progress = bootProgress();
    booting = startRecordedApp(
      localMongoDatabaseUri(baseMongoUri!, database),
      {
        modules: [DiscoverRecordedModule],
        guards: [AuthAdminGuard],
        user: caller,
        providers: [[DiscoverSectionPort as never, port]],
      },
      handles,
      progress,
    );
    const started = await withBootBudget(
      booting as Promise<{ connection: Connection }>,
      RECORDED_BOOT_BUDGET_MS,
      progress,
    );
    connection = started.connection;
    booted = true;
  }, RECORDED_BOOT_HOOK_TIMEOUT_MS);

  afterAll(async () => {
    await tearDownRecordedApp({
      booting,
      handles,
      booted,
      restore: () => {
        jest.restoreAllMocks();
        jest.useRealTimers();
      },
      unreplayed: () =>
        existsSync(RECORDINGS_DIR)
          ? readdirSync(RECORDINGS_DIR)
              .filter((file) => file.endsWith('.json') && !replayed.has(file))
              .sort()
          : [],
      dir: RECORDINGS_DIR,
    });
    await prisma?.$disconnect().catch(() => undefined);
    await server?.stop();
  }, RECORDED_TEARDOWN_HOOK_TIMEOUT_MS);

  beforeEach(() => {
    clockStep += 1;
    jest.setSystemTime(new Date(RECORDED_AT.getTime() + clockStep * 60_000));
  });

  async function replay(name: string, req: RecordedRequest): Promise<void> {
    replayed.add(`${name}.json`);
    await activity.begin();
    const http = connection ? handles.app?.getHttpServer() : undefined;
    if (!http) throw new Error(`${name}: recorded app is not booted`);
    const method = req.method.toLowerCase() as
      'get' | 'post' | 'put' | 'patch' | 'delete';
    const call = request(http)[method](req.path);
    const res = await (req.body === undefined
      ? call
      : call.send(req.body as object));
    const json = /\bjson\b/.test(String(res.headers['content-type']));
    const liveResponse = {
      status: res.status,
      headers: Object.fromEntries(
        Object.keys(res.headers)
          .filter((header) => !TRANSPORT_HEADERS.has(header))
          .sort()
          .map((header) => [header, res.headers[header]]),
      ),
      body: json ? JSON.parse(res.text) : res.text,
    };
    const liveActivity = JSON.parse(JSON.stringify(await activity.end()));
    const file = path.join(RECORDINGS_DIR, `${name}.json`);
    if (!existsSync(file)) {
      throw new Error(
        `${name}: no recording at ${file}. Never re-record this folder.`,
      );
    }
    const recorded = JSON.parse(readFileSync(file, 'utf8')) as Recording;
    const body = recorded.response.body;
    const bodyText = json ? JSON.stringify(body) : body;
    if (res.text !== bodyText) {
      throw new Error(
        `${name}: response body differs\n live: ${res.text}\n file: ${bodyText}`,
      );
    }
    expect(liveResponse).toStrictEqual(recorded.response);
    expect(liveActivity).toStrictEqual(recorded.effects?.activity);
  }

  it('01-get-sections-empty', () =>
    replay('01-get-sections-empty', get('/admin/discover/sections')));

  it('seed hero first, then trending, each with two items', async () => {
    const section = (
      id: string,
      type: string,
      sortOrder: number,
      items: unknown[],
    ) => ({ id, type, sortOrder, items });
    const hero = section(HERO_ID, 'hero_banner', 1, [
      {
        _id: 'hero-1',
        offer_id: 'offer-hero-1',
        custom_title: 'Hero one',
        sort_order: 0,
      },
      {
        _id: 'hero-2',
        offer_id: 'offer-hero-2',
        custom_title: 'Hero two',
        sort_order: 1,
      },
    ]);
    const trending = section(TRENDING_ID, 'trending_offer', 0, [
      {
        _id: 'trend-1',
        offer_id: 'offer-trend-1',
        custom_title: 'Trend one',
        sort_order: 0,
      },
      {
        _id: 'trend-2',
        offer_id: 'offer-trend-2',
        custom_title: 'Trend two',
        sort_order: 1,
      },
    ]);
    for (const row of [hero, trending]) {
      await pool.query(
        `INSERT INTO "${schema}".discover_sections
           (id, type, title, sort_order, is_active, items, version, created_at, updated_at)
         VALUES ($1, $2, $2, $3, true, $4::json, 0, $5, $5)`,
        [
          row.id,
          row.type,
          row.sortOrder,
          JSON.stringify(row.items),
          RECORDED_AT,
        ],
      );
    }
  });

  it('02-get-sections', () =>
    replay('02-get-sections', get('/admin/discover/sections')));

  it('03-reorder-trending', () =>
    replay(
      '03-reorder-trending',
      put('/admin/discover/sections/trending_offer/reorder', {
        order: ['offer-trend-2', 'offer-trend-1'],
      }),
    ));

  it('04-reorder-version-conflict', async () => {
    bumpAfterRead = true;
    try {
      await replay(
        '04-reorder-version-conflict',
        put('/admin/discover/sections/trending_offer/reorder', {
          order: ['offer-trend-1', 'offer-trend-2'],
        }),
      );
    } finally {
      bumpAfterRead = false;
    }
  });

  it('05-add-item', () =>
    replay(
      '05-add-item',
      post('/admin/discover/sections/trending_offer/items', {
        offer_id: 'offer-trend-3',
        custom_title: 'Trend three',
      }),
    ));

  it('06-update-item', () =>
    replay(
      '06-update-item',
      put('/admin/discover/sections/hero_banner/items/hero-1', {
        custom_title: 'Hero one edited',
        sort_order: 4,
      }),
    ));

  it('07-delete-item', () =>
    replay(
      '07-delete-item',
      del('/admin/discover/sections/hero_banner/items/hero-2'),
    ));

  it('08-get-sections-after-edits', () =>
    replay('08-get-sections-after-edits', get('/admin/discover/sections')));

  it.each<[string, RecordedRequest]>([
    [
      '09-reorder-unknown-section',
      put('/admin/discover/sections/no-such-section/reorder', {
        order: ['trend-1'],
      }),
    ],
    [
      '10-reorder-order-empty',
      put('/admin/discover/sections/hero_banner/reorder', { order: [] }),
    ],
    [
      '11-reorder-order-not-strings',
      put('/admin/discover/sections/hero_banner/reorder', { order: [1] }),
    ],
    [
      '12-reorder-order-not-array',
      put('/admin/discover/sections/hero_banner/reorder', { order: 'hero-1' }),
    ],
    [
      '13-reorder-unknown-field',
      put('/admin/discover/sections/hero_banner/reorder', {
        order: ['hero-1', 'hero-2'],
        extra: true,
      }),
    ],
    [
      '14-reorder-same-order',
      put('/admin/discover/sections/trending_offer/reorder', {
        order: ['offer-trend-2', 'offer-trend-1', 'offer-trend-3'],
      }),
    ],
    [
      '15-add-item-missing-offer',
      post('/admin/discover/sections/hero_banner/items', {
        custom_title: 'No offer',
      }),
    ],
    [
      '16-add-item-offer-not-string',
      post('/admin/discover/sections/hero_banner/items', { offer_id: 12 }),
    ],
    [
      '17-add-item-title-not-string',
      post('/admin/discover/sections/hero_banner/items', {
        offer_id: 'offer-hero-9',
        custom_title: 9,
      }),
    ],
    [
      '18-add-item-unknown-section',
      post('/admin/discover/sections/no-such-section/items', {
        offer_id: 'offer-x',
      }),
    ],
    [
      '19-update-unknown-item',
      put('/admin/discover/sections/hero_banner/items/missing-item', {
        custom_title: 'Nope',
      }),
    ],
    [
      '20-update-unknown-section',
      put('/admin/discover/sections/no-such-section/items/hero-1', {
        custom_title: 'Nope',
      }),
    ],
    [
      '21-update-sort-below-zero',
      put('/admin/discover/sections/hero_banner/items/hero-1', {
        sort_order: -1,
      }),
    ],
    [
      '22-update-sort-not-integer',
      put('/admin/discover/sections/hero_banner/items/hero-1', {
        sort_order: 1.5,
      }),
    ],
    [
      '23-update-title-not-string',
      put('/admin/discover/sections/hero_banner/items/hero-1', {
        custom_title: 9,
      }),
    ],
    [
      '24-delete-unknown-item',
      del('/admin/discover/sections/hero_banner/items/missing-item'),
    ],
    [
      '25-delete-unknown-section',
      del('/admin/discover/sections/no-such-section/items/hero-1'),
    ],
  ])('%s', (name, req) => replay(name, req));

  it('26-viewer-reorder-refused', async () => {
    caller.role = 'viewer';
    try {
      await replay(
        '26-viewer-reorder-refused',
        put('/admin/discover/sections/hero_banner/reorder', {
          order: ['hero-2', 'hero-1'],
        }),
      );
    } finally {
      caller.role = RECORDED_HQ_ADMIN.role;
    }
  });

  it('27-viewer-get-sections', async () => {
    caller.role = 'viewer';
    try {
      await replay('27-viewer-get-sections', get('/admin/discover/sections'));
    } finally {
      caller.role = RECORDED_HQ_ADMIN.role;
    }
  });

  it.each<[string, RecordedRequest]>([
    [
      '28-reorder-skips-items',
      put('/admin/discover/sections/trending_offer/reorder', {
        order: ['offer-trend-2'],
      }),
    ],
    [
      '29-reorder-unknown-id',
      put('/admin/discover/sections/trending_offer/reorder', {
        order: ['offer-trend-1', 'offer-trend-2', 'offer-x'],
      }),
    ],
    [
      '30-reorder-repeated-id',
      put('/admin/discover/sections/trending_offer/reorder', {
        order: ['offer-trend-1', 'offer-trend-1', 'offer-trend-2'],
      }),
    ],
  ])('%s', (name, req) => replay(name, req));

  it.each<[string, RecordedRequest]>([
    [
      '31-country-reorder-refused',
      put('/admin/discover/sections/trending_offer/reorder', {
        order: ['offer-trend-2', 'offer-trend-1', 'offer-trend-3'],
      }),
    ],
    [
      '32-country-add-refused',
      post('/admin/discover/sections/trending_offer/items', {
        offer_id: 'offer-country-1',
        custom_title: 'Country item',
      }),
    ],
    [
      '33-country-update-refused',
      put('/admin/discover/sections/hero_banner/items/hero-1', {
        custom_title: 'Country edit',
      }),
    ],
    [
      '34-country-delete-refused',
      del('/admin/discover/sections/hero_banner/items/hero-1'),
    ],
  ])('%s', async (name, req) => {
    caller.scope = { kind: 'country', countryCodes: ['TH'] };
    try {
      await replay(name, req);
    } finally {
      caller.scope = RECORDED_HQ_ADMIN.scope;
    }
  });

  it('35-update-item-sort-only', () =>
    replay(
      '35-update-item-sort-only',
      put('/admin/discover/sections/hero_banner/items/hero-1', {
        sort_order: 2,
      }),
    ));

  it('36-add-item-empty-offer', () =>
    replay(
      '36-add-item-empty-offer',
      post('/admin/discover/sections/hero_banner/items', {
        offer_id: '',
        custom_title: 'Blank offer',
      }),
    ));

  it('37-reorder-invalid-offer-fails', () =>
    replay(
      '37-reorder-invalid-offer-fails',
      put('/admin/discover/sections/hero_banner/reorder', {
        order: ['offer-hero-1', ''],
      }),
    ));

  it('leaves the port store effects out of the byte comparison', () => {
    expect([...LEFT_OUT_EFFECTS]).toEqual(['sections', 'saveCommands']);
  });

  it('the replay wrote its sections to PostgreSQL and none to MongoDB', async () => {
    const result = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM "${schema}".discover_sections`,
    );
    expect(Number(result.rows[0].count)).toBeGreaterThanOrEqual(2);
    expect(
      await connection!.collection('discoversections').countDocuments({}),
    ).toBe(0);
  });
});
