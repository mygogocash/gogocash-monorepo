import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Types } from 'mongoose';
import request from 'supertest';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import envConfig from 'src/config/env.config';
import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import {
  bootProgress,
  RECORDED_BOOT_BUDGET_MS,
  RECORDED_BOOT_HOOK_TIMEOUT_MS,
  RECORDED_TEARDOWN_HOOK_TIMEOUT_MS,
  tearDownRecordedApp,
  withBootBudget,
} from 'src/test-support/recorded-boot';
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
  prismaOnPool,
  type SpecPrismaClient,
} from 'src/test-support/prisma-on-pool';
import {
  RECORDED_HQ_ADMIN,
  startRecordedApp,
  type BootHandles,
  type RecordedRequest,
} from 'src/test-support/recorded-response';

import { PostgresTrackingTestOrdersAdapter } from './tracking-test-orders.postgres.adapter';
import { TrackingTestOrdersPort } from './tracking-test-orders.port';
import { TrackingTestOrdersModule } from './tracking-test-orders.module';

/**
 * #6417 Part 4a: the recorded responses of the admin test-order routes, with
 * this port on PostgreSQL and every other port on MongoDB, compared with the
 * SAME files `tracking-test-orders.recorded.mongo.spec.ts` uses.
 *
 * PostgreSQL cannot reproduce the MongoDB driver output. Each step is
 * compared byte for byte on `request`, `response` (including the body
 * bytes) and every effect that is not this port's own store. Left out, and
 * named in the pull request body:
 * - `effects.commands`
 * - `effects.tracking_test_orders`
 *
 * The parity spec compares the rows. Nothing here re-records a file.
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
  console.warn(
    `[tracking-test-orders recorded postgres spec] skipped: ${skipReason}`,
  );
}

/** Effects this spec compares. Anything else on a recording must be listed. */
const COMPARED_EFFECTS = ['admin_activity_events'] as const;

/** This port's own store. The files hold MongoDB's view of it. */
const LEFT_OUT_EFFECTS = ['commands', 'tracking_test_orders'] as const;

const TRANSPORT_HEADERS = new Set(['connection', 'date', 'keep-alive']);
const RECORDINGS = path.join(
  __dirname,
  '../../test-support/recorded/admin-tracking-test-orders',
);
const RECORDED_NOW = new Date('2026-11-15T05:00:00.000Z');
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
    ConfigModule.forRoot({
      isGlobal: true,
      ignoreEnvFile: true,
      load: [envConfig],
    }),
    TrackingTestOrdersModule,
  ],
})
class TrackingTestOrdersRecordedModule {}

const COLLECTION = 'tracking_test_orders';
const ROUTE = '/admin/tracking-test-orders';

const idOf = (n: number) => `65a10000000000000000${String(n).padStart(4, '0')}`;
const SEEN_AT = '2026-11-10T03:00:00.000Z';

const get = (pathName: string): RecordedRequest => ({
  method: 'GET',
  path: pathName,
});
const post = (body: unknown): RecordedRequest => ({
  method: 'POST',
  path: ROUTE,
  body,
});
const patch = (id: string, body: unknown): RecordedRequest => ({
  method: 'PATCH',
  path: `${ROUTE}/${id}/result`,
  body,
});

const FULL_BODY = {
  tested_at: '2026-11-14T09:15:00.000Z',
  platform: 'ios',
  app_version: '1.0.13 (52)',
  device: ' Synthetic Pixel 9 ',
  shop_name: ' Synthetic Lazada ',
  offer_id: 7,
  order_number: ' 241114XYZ ',
  result: 'waiting',
  conversion_id: '9876543210',
  note: ' first try ',
};
const MINIMAL_BODY = {
  tested_at: '2026-11-15T01:00:00.000Z',
  platform: 'android',
  app_version: '1.0.13',
  shop_name: 'Synthetic Shopee',
};

const STEPS: Array<[string, RecordedRequest]> = [
  ['01-list-default', get(ROUTE)],
  ['02-list-limit-2', get(`${ROUTE}?limit=2`)],
  ['03-list-limit-zero', get(`${ROUTE}?limit=0`)],
  ['04-list-limit-over-max', get(`${ROUTE}?limit=999`)],
  ['05-list-limit-text', get(`${ROUTE}?limit=abc`)],
  ['06-record-full', post(FULL_BODY)],
  ['07-record-minimal', post(MINIMAL_BODY)],
  [
    '08-record-future-date',
    post({ ...MINIMAL_BODY, tested_at: '2026-11-20T00:00:00.000Z' }),
  ],
  [
    '09-record-before-2026',
    post({ ...MINIMAL_BODY, tested_at: '2025-12-31T00:00:00.000Z' }),
  ],
  [
    '10-record-missing-shop',
    post({
      tested_at: MINIMAL_BODY.tested_at,
      platform: 'android',
      app_version: '1.0.13',
    }),
  ],
  ['11-record-blank-shop', post({ ...MINIMAL_BODY, shop_name: '   ' })],
  [
    '12-update-tracked',
    patch(idOf(1), {
      result: 'tracked',
      conversion_id: '555',
      note: ' ok now ',
    }),
  ],
  [
    '13-update-clear-conversion',
    patch(idOf(2), { result: 'not_tracked', conversion_id: null }),
  ],
  ['14-update-keep-conversion', patch(idOf(3), { result: 'waiting' })],
  ['15-update-missing', patch(idOf(9999), { result: 'tracked' })],
  ['16-update-invalid-id', patch('not-an-id', { result: 'tracked' })],
  ['17-update-invalid-result', patch(idOf(1), { result: 'lost' })],
  ['18-list-after-writes', get(ROUTE)],
];

const STORE_FAILURES: Array<
  [string, 'find' | 'create' | 'findOneAndUpdate', RecordedRequest]
> = [
  ['19-list-store-failure', 'find', get(ROUTE)],
  ['20-record-store-failure', 'create', post(MINIMAL_BODY)],
  [
    '21-update-store-failure',
    'findOneAndUpdate',
    patch(idOf(1), { result: 'not_tracked' }),
  ],
];

type Recording = {
  request: RecordedRequest;
  response: { status: number; headers: Record<string, unknown>; body: unknown };
  effects: Record<string, unknown>;
};

function resetObjectIds(): void {
  const objectId = Types.ObjectId as unknown as {
    PROCESS_UNIQUE: Uint8Array;
    index: number;
  };
  objectId.PROCESS_UNIQUE = new Uint8Array([6, 7, 6, 7, 1]);
  objectId.index = 0;
}

describeBoth(
  'admin tracking test orders, recorded responses on PostgreSQL (#6417)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: ReturnType<TestPostgres['newPool']>;
    let prisma: SpecPrismaClient;
    let adapter: PostgresTrackingTestOrdersAdapter | undefined;
    let schema: string;
    let fail: 'find' | 'create' | 'findOneAndUpdate' | null = null;
    let started: Awaited<ReturnType<typeof startRecordedApp>> | undefined;
    let booting: ReturnType<typeof startRecordedApp> | undefined;
    const handles: BootHandles = {};
    const replayed = new Set<string>();

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('recorded');
      pool = server.newPool(4);
      prisma = await prismaOnPool(pool);
      await applyMigrationFile(pool, '0010_tracking_test_orders.sql', schema);
      adapter = new PostgresTrackingTestOrdersAdapter(prisma, schema);
    }, 60_000);

    const port: TrackingTestOrdersPort = {
      list: (limit) => {
        if (fail === 'find') throw new Error('mongo down');
        return adapter!.list(limit);
      },
      record: (doc) => {
        if (fail === 'create') throw new Error('mongo down');
        return adapter!.record(doc);
      },
      updateResult: (id, change) => {
        if (fail === 'findOneAndUpdate') throw new Error('mongo down');
        return adapter!.updateResult(id, change);
      },
    };

    const database = `recorded_admin_tracking_test_orders_${process.pid}_${Date.now()}`;
    const connection = () => {
      if (started === undefined) throw new Error('the recorded app is not up');
      return started.connection;
    };

    async function activityRows(): Promise<Array<Record<string, unknown>>> {
      return connection()
        .collection('admin_activity_events')
        .find({}, { sort: { $natural: 1 } })
        .toArray() as Promise<Array<Record<string, unknown>>>;
    }

    beforeAll(async () => {
      jest.useFakeTimers({ now: RECORDED_NOW, doNotFake: [...DO_NOT_FAKE] });
      const progress = bootProgress();
      booting = startRecordedApp(
        localMongoDatabaseUri(baseMongoUri!, database),
        {
          modules: [TrackingTestOrdersRecordedModule],
          guards: [AuthAdminGuard, RolesGuard],
          user: RECORDED_HQ_ADMIN,
          providers: [[TrackingTestOrdersPort as never, port]],
        },
        handles,
        progress,
      );
      started = await withBootBudget(
        booting,
        RECORDED_BOOT_BUDGET_MS,
        progress,
      );
    }, RECORDED_BOOT_HOOK_TIMEOUT_MS);

    beforeAll(async () => {
      resetObjectIds();
      await seed(pool, schema);
    });

    afterAll(
      () =>
        tearDownRecordedApp({
          booting,
          handles,
          booted: started !== undefined,
          restore: () => {
            jest.restoreAllMocks();
            jest.useRealTimers();
          },
          unreplayed: () =>
            readdirSync(RECORDINGS)
              .filter((file) => file.endsWith('.json') && !replayed.has(file))
              .sort(),
          dir: RECORDINGS,
        }),
      RECORDED_TEARDOWN_HOOK_TIMEOUT_MS,
    );

    afterAll(async () => {
      await prisma?.$disconnect().catch(() => undefined);
      await server?.stop();
    });

    async function replay(name: string, req: RecordedRequest): Promise<void> {
      replayed.add(`${name}.json`);
      const before = new Set(
        (await activityRows()).map((row) => String(row._id)),
      );
      const method = req.method.toLowerCase() as
        'get' | 'post' | 'put' | 'patch' | 'delete';
      const call = request(
        started!.app.getHttpServer() as Parameters<typeof request>[0],
      )[method](req.path);
      for (const [header, value] of Object.entries(req.headers ?? {})) {
        call.set(header, value);
      }
      const res = await (req.body === undefined
        ? call
        : call.send(req.body as object));
      const json = /\bjson\b/.test(String(res.headers['content-type']));
      const recorded = JSON.parse(
        readFileSync(path.join(RECORDINGS, `${name}.json`), 'utf8'),
      ) as Recording;
      const unknown = Object.keys(recorded.effects).filter(
        (key) =>
          !(COMPARED_EFFECTS as readonly string[]).includes(key) &&
          !(LEFT_OUT_EFFECTS as readonly string[]).includes(key),
      );
      if (unknown.length > 0) {
        throw new Error(
          `${name} has effect keys this spec does not classify: ${unknown.join(', ')}`,
        );
      }
      const activity = JSON.parse(
        JSON.stringify(
          (await activityRows())
            .filter((row) => !before.has(String(row._id)))
            .map((row) => {
              const copy: Record<string, unknown> = { ...row };
              delete copy._id;
              delete copy.__v;
              return copy;
            }),
        ),
      );
      const live = {
        request: req,
        response: {
          status: res.status,
          headers: Object.fromEntries(
            Object.keys(res.headers)
              .filter((header) => !TRANSPORT_HEADERS.has(header))
              .sort()
              .map((header) => [header, res.headers[header]]),
          ),
          body: json ? JSON.parse(res.text) : res.text,
        },
        effects: { admin_activity_events: activity },
      };
      const expected = {
        request: recorded.request,
        response: recorded.response,
        effects: {
          admin_activity_events: recorded.effects.admin_activity_events,
        },
      };
      expect(live).toStrictEqual(expected);
      expect(res.text).toBe(
        json ? JSON.stringify(recorded.response.body) : recorded.response.body,
      );
    }

    it.each(STEPS)('%s', (name, req) => replay(name, req));

    it.each(STORE_FAILURES)('%s', async (name, method, req) => {
      fail = method;
      try {
        await replay(name, req);
      } finally {
        fail = null;
      }
    });

    it('the replay wrote its orders to PostgreSQL and none to MongoDB', async () => {
      const result = await pool.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM "${schema}".${COLLECTION}`,
      );
      expect(Number(result.rows[0].count)).toBe(6);
      expect(await connection().collection(COLLECTION).countDocuments({})).toBe(
        0,
      );
    });
  },
);

async function seed(
  pool: ReturnType<TestPostgres['newPool']>,
  schema: string,
): Promise<void> {
  const rows: Array<unknown[]> = [
    [
      idOf(1),
      '2026-11-10T03:00:00.000Z',
      'android',
      '1.0.12 (49)',
      null,
      'Synthetic Shop A',
      null,
      null,
      'waiting',
      null,
      null,
      'admin-seed',
      'Seeder',
      null,
      null,
      null,
      SEEN_AT,
      SEEN_AT,
    ],
    [
      idOf(2),
      '2026-11-12T03:00:00.000Z',
      'ios',
      '1.0.13',
      'Synthetic Phone 15',
      'Synthetic Shop B',
      42,
      'ORD-0002',
      'tracked',
      '123456',
      'seen in the app',
      'admin-seed',
      'Seeder',
      '2026-11-13T03:00:00.000Z',
      'admin-seed',
      'Seeder',
      SEEN_AT,
      SEEN_AT,
    ],
    [
      idOf(3),
      '2026-11-12T03:00:00.000Z',
      'android',
      '1.0.13',
      null,
      'Synthetic Shop C',
      null,
      null,
      'not_tracked',
      null,
      null,
      'admin-seed',
      'Seeder',
      null,
      null,
      null,
      SEEN_AT,
      SEEN_AT,
    ],
    [
      idOf(4),
      '2026-11-01T03:00:00.000Z',
      'ios',
      '1.0.11',
      '   ',
      'Synthetic Shop D',
      null,
      '',
      'waiting',
      null,
      '  ',
      'admin-seed',
      'Seeder',
      null,
      null,
      null,
      SEEN_AT,
      SEEN_AT,
    ],
  ];
  for (const values of rows) {
    await pool.query(
      `INSERT INTO "${schema}".${COLLECTION} (
         id, tested_at, platform, app_version, device, shop_name, offer_id,
         order_number, result, conversion_id, note, recorded_by_id,
         recorded_by_label, result_updated_at, result_updated_by_id,
         result_updated_by_label, created_at, updated_at
       ) VALUES (
         $1, $2::timestamptz, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13,
         $14::timestamptz, $15, $16, $17::timestamptz, $18::timestamptz
       )`,
      values,
    );
  }
}
