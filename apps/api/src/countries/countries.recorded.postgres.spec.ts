import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import {
  ValidationPipe,
  type ExecutionContext,
  type INestApplication,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';
import request from 'supertest';

import { AdminActivityPort } from 'src/admin/activity/admin-activity.port';
import { PostgresAdminActivityAdapter } from 'src/admin/activity/admin-activity.postgres.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopePort } from 'src/admin/scope/admin-scope.port';
import { PostgresAdminScopeAdapter } from 'src/admin/scope/admin-scope.postgres.adapter';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import {
  RECORDED_HQ_ADMIN,
  type RecordedRequest,
} from 'src/test-support/recorded-response';

import { AdminCountriesWithRegionsController } from './admin-countries-with-regions.controller';
import { AdminCountriesController } from './admin-countries.controller';
import { CountriesController } from './countries.controller';
import { CountriesPort } from './countries.port';
import { PostgresCountriesAdapter } from './countries.postgres.adapter';
import { CountriesService } from './countries.service';

const mockSeed = { everyRow: false };

jest.mock('@gogocash/contracts', () => {
  const actual = jest.requireActual<typeof import('@gogocash/contracts')>(
    '@gogocash/contracts',
  );
  const launch = new Set(actual.SEEDED_COUNTRY_CODES);
  return {
    ...actual,
    buildIso3166CountrySeed: () => {
      const rows = actual.buildIso3166CountrySeed();
      return mockSeed.everyRow
        ? rows.map((row) =>
            launch.has(row.iso2)
              ? row
              : { ...row, name: `Country ${row.iso2}` },
          )
        : rows.filter((row) => launch.has(row.iso2));
    },
  };
});

const RECORDED_NOW = new Date('2026-11-15T05:00:00.000Z');
const TRANSPORT_HEADERS = new Set(['connection', 'date', 'keep-alive']);

const BRUNEI = {
  iso2: 'bn',
  name: ' Brunei ',
  timezone: 'Asia/Brunei',
  locale_ids: ['en'],
  payout_rails: ['crypto'],
  fee_lane: 'USD',
};

const STEPS: Array<[string, RecordedRequest]> = [
  ['01-public-list-seeded', { method: 'GET', path: '/countries' }],
  ['02-admin-list-seeded', { method: 'GET', path: '/admin/countries' }],
  [
    '03-with-regions-seeded',
    { method: 'GET', path: '/admin/countries-with-regions' },
  ],
  [
    '04-create-invalid-timezone',
    {
      method: 'POST',
      path: '/admin/countries',
      body: { ...BRUNEI, timezone: 'Brunei' },
    },
  ],
  [
    '05-create-existing',
    {
      method: 'POST',
      path: '/admin/countries',
      body: { ...BRUNEI, iso2: 'TH', name: 'Thailand again' },
    },
  ],
  [
    '06-create-brunei',
    { method: 'POST', path: '/admin/countries', body: BRUNEI },
  ],
  [
    '07-create-brunei-again',
    { method: 'POST', path: '/admin/countries', body: BRUNEI },
  ],
  ['08-public-list-created', { method: 'GET', path: '/countries' }],
  ['09-admin-list-created', { method: 'GET', path: '/admin/countries' }],
  [
    '10-with-regions-created',
    { method: 'GET', path: '/admin/countries-with-regions' },
  ],
];

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}

async function createCountriesApp(pool: Pool, schema: string) {
  const modRef = await Test.createTestingModule({
    controllers: [
      CountriesController,
      AdminCountriesController,
      AdminCountriesWithRegionsController,
    ],
    providers: [
      CountriesService,
      {
        provide: CountriesPort,
        useValue: new PostgresCountriesAdapter(pool, schema),
      },
      AdminActivityService,
      {
        provide: AdminActivityPort,
        useValue: new PostgresAdminActivityAdapter(pool, schema),
      },
      AdminScopeService,
      {
        provide: AdminScopePort,
        useValue: new PostgresAdminScopeAdapter(pool, schema),
      },
    ],
  })
    .overrideGuard(AuthAdminGuard)
    .useValue({
      canActivate(ctx: ExecutionContext) {
        ctx.switchToHttp().getRequest().user = RECORDED_HQ_ADMIN;
        return true;
      },
    })
    .overrideGuard(RolesGuard)
    .useValue({ canActivate: () => true })
    .compile();

  const app = modRef.createNestApplication();
  app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
  app.useGlobalFilters(new SanitisedExceptionFilter());
  await app.init();
  return app;
}

async function assertRecordedHttp(
  app: INestApplication,
  recordingDir: string,
  seenFiles: Set<string>,
  name: string,
  req: RecordedRequest,
) {
  seenFiles.add(`${name}.json`);
  const agent = request(app.getHttpServer());
  const res =
    req.method === 'POST'
      ? await agent.post(req.path).send(req.body as object)
      : await agent.get(req.path);

  const headers: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(res.headers)) {
    if (!TRANSPORT_HEADERS.has(k)) headers[k] = v;
  }

  const recorded = JSON.parse(
    readFileSync(path.join(recordingDir, `${name}.json`), 'utf8'),
  ) as {
    request: RecordedRequest;
    response: {
      status: number;
      headers: Record<string, unknown>;
      body: unknown;
    };
  };

  expect(req).toEqual(recorded.request);
  expect(res.status).toBe(recorded.response.status);
  expect(headers).toEqual(recorded.response.headers);
  expect(res.body).toEqual(recorded.response.body);
}

(skipReason ? describe.skip : describe)(
  'countries, every ISO-3166 row (Postgres)',
  () => {
    jest.setTimeout(120_000);
    const recordingDir = path.join(
      __dirname,
      '../test-support/recorded/countries-iso-seed',
    );
    let pg: TestPostgres;
    let pool: Pool;
    let app: INestApplication;
    const seenFiles = new Set<string>();

    beforeAll(async () => {
      mockSeed.everyRow = true;
      jest.useFakeTimers({
        now: RECORDED_NOW,
        doNotFake: [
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
        ],
      });
      pg = await startTestPostgres();
      const schema = await pg.createSchema('countriesiso');
      pool = pg.newPool(4);
      await applyAllMigrations(pool, schema);
      app = await createCountriesApp(pool, schema);
    });

    afterAll(async () => {
      mockSeed.everyRow = false;
      await app?.close();
      await pool?.end().catch(() => undefined);
      await pg?.stop().catch(() => undefined);
      jest.useRealTimers();
      const missing = existsSync(recordingDir)
        ? readdirSync(recordingDir)
            .filter((f) => f.endsWith('.json') && !seenFiles.has(f))
            .sort()
        : [];
      checkEveryStepReplayed(missing, recordingDir, jestRunFilter());
    });

    it('01-public-list-every-row', () =>
      assertRecordedHttp(
        app,
        recordingDir,
        seenFiles,
        '01-public-list-every-row',
        { method: 'GET', path: '/countries' },
      ));
  },
);

(skipReason ? describe.skip : describe)(
  'countries, recorded parity (Postgres)',
  () => {
    jest.setTimeout(120_000);
    const recordingDir = path.join(
      __dirname,
      '../test-support/recorded/countries',
    );
    let pg: TestPostgres;
    let pool: Pool;
    let app: INestApplication;
    const seenFiles = new Set<string>();

    beforeAll(async () => {
      mockSeed.everyRow = false;
      jest.useFakeTimers({
        now: RECORDED_NOW,
        doNotFake: [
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
        ],
      });
      pg = await startTestPostgres();
      const schema = await pg.createSchema('countriesrec');
      pool = pg.newPool(4);
      await applyAllMigrations(pool, schema);
      app = await createCountriesApp(pool, schema);
    });

    afterAll(async () => {
      await app?.close();
      await pool?.end().catch(() => undefined);
      await pg?.stop().catch(() => undefined);
      jest.useRealTimers();
      const missing = existsSync(recordingDir)
        ? readdirSync(recordingDir)
            .filter((f) => f.endsWith('.json') && !seenFiles.has(f))
            .sort()
        : [];
      checkEveryStepReplayed(missing, recordingDir, jestRunFilter());
    });

    it.each(STEPS)('%s', (name, req) =>
      assertRecordedHttp(app, recordingDir, seenFiles, name, req),
    );
  },
);
