import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import {
  ValidationPipe,
  type ExecutionContext,
  type INestApplication,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import type { Pool } from 'pg';
import request from 'supertest';

import { AdminActivityPort } from 'src/admin/activity/admin-activity.port';
import { PostgresAdminActivityAdapter } from 'src/admin/activity/admin-activity.postgres.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { AdminRoleService } from 'src/admin/roles/admin-role.service';
import { AdminRolesPort } from 'src/admin/roles/admin-roles.port';
import { PostgresAdminRolesAdapter } from 'src/admin/roles/admin-roles.postgres.adapter';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopePort } from 'src/admin/scope/admin-scope.port';
import { PostgresAdminScopeAdapter } from 'src/admin/scope/admin-scope.postgres.adapter';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { WebMcpBudgetGuard } from 'src/auth/webmcp-budget.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { CountriesPort } from 'src/countries/countries.port';
import { PostgresCountriesAdapter } from 'src/countries/countries.postgres.adapter';
import { CountriesService } from 'src/countries/countries.service';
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

import { AdminMarketAvailabilityController } from './admin-market-availability.controller';
import { MarketAvailabilityPort } from './market-availability.port';
import { PostgresMarketAvailabilityAdapter } from './market-availability.postgres.adapter';
import { MarketAvailabilityService } from './market-availability.service';
import { MarketsSummaryPort } from './markets-summary.port';
import { PostgresMarketsSummaryAdapter } from './markets-summary.postgres.adapter';
import { MarketsSummaryService } from './markets-summary.service';

const RECORDED_NOW = new Date('2026-11-15T05:00:00.000Z');
const IN_WINDOW = new Date('2026-11-14T05:00:00.000Z');
const OLD = new Date('2020-01-01T00:00:00.000Z');
const RECORDING_DIR = path.join(
  __dirname,
  '../test-support/recorded/market-availability',
);
const TRANSPORT_HEADERS = new Set(['connection', 'date', 'keep-alive']);

const caller: Record<string, unknown> = { ...RECORDED_HQ_ADMIN };

function asHq(): void {
  for (const key of Object.keys(caller)) delete caller[key];
  Object.assign(caller, RECORDED_HQ_ADMIN);
}

function asCountry(code: string): void {
  asHq();
  caller.scope = { kind: 'country', countryCodes: [code] };
}

function asEmptyAssignment(): void {
  asHq();
  caller.scope = { kind: 'region', regionIds: ['missing-region'] };
}

function asNoSub(): void {
  asHq();
  delete caller.sub;
}

const get = (pathUrl: string): RecordedRequest => ({
  method: 'GET',
  path: pathUrl,
});
const patch = (body: unknown): RecordedRequest => ({
  method: 'PATCH',
  path: '/admin/market-availability',
  body,
});

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}

(skipReason ? describe.skip : describe)(
  'market availability routes, recorded parity (Postgres)',
  () => {
    jest.setTimeout(120_000);
    let pg: TestPostgres;
    let pool: Pool;
    let schema = '';
    let app: INestApplication;
    const seenFiles = new Set<string>();

    beforeAll(async () => {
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
      schema = await pg.createSchema('markethttp');
      pool = pg.newPool(6);
      await applyAllMigrations(pool, schema);

      const moduleRef = await Test.createTestingModule({
        controllers: [AdminMarketAvailabilityController],
        providers: [
          {
            provide: MarketAvailabilityPort,
            useFactory: () =>
              new PostgresMarketAvailabilityAdapter(pool, schema),
          },
          {
            provide: MarketsSummaryPort,
            useFactory: () => new PostgresMarketsSummaryAdapter(pool, schema),
          },
          {
            provide: CountriesPort,
            useFactory: () => new PostgresCountriesAdapter(pool, schema),
          },
          {
            provide: AdminActivityPort,
            useFactory: () => new PostgresAdminActivityAdapter(pool, schema),
          },
          {
            provide: AdminScopePort,
            useFactory: () => new PostgresAdminScopeAdapter(pool, schema),
          },
          {
            provide: AdminRolesPort,
            useFactory: () => new PostgresAdminRolesAdapter(pool, schema),
          },
          AdminActivityService,
          AdminScopeService,
          AdminRoleService,
          CountriesService,
          MarketAvailabilityService,
          MarketsSummaryService,
        ],
      })
        .overrideGuard(AuthAdminGuard)
        .useValue({
          canActivate(context: ExecutionContext) {
            const req = context
              .switchToHttp()
              .getRequest<{ user?: Record<string, unknown> }>();
            req.user = { ...caller };
            return true;
          },
        })
        .overrideGuard(RolesGuard)
        .useValue({ canActivate: () => true })
        .overrideGuard(WebMcpBudgetGuard)
        .useValue({ canActivate: () => true })
        .compile();

      app = moduleRef.createNestApplication({ logger: false });
      app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
      app.useGlobalFilters(new SanitisedExceptionFilter());
      await app.init();

      await app.get(CountriesService).seedCompiledCountries();

      const members = [
        { id: 'th-member', market: 'TH', disabled: false, at: IN_WINDOW },
        { id: 'th-disabled', market: 'TH', disabled: true, at: IN_WINDOW },
        { id: 'th-old', market: 'TH', disabled: false, at: OLD },
        { id: 'vn-member', market: 'VN', disabled: false, at: IN_WINDOW },
        { id: 'null-market', market: null, disabled: false, at: IN_WINDOW },
      ];
      for (const m of members) {
        await pool.query(
          `INSERT INTO "${schema}".users (
            id, id_firebase, market, disabled, created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5::timestamptz, $5::timestamptz)`,
          [
            new Types.ObjectId().toHexString(),
            m.id,
            m.market,
            m.disabled,
            m.at.toISOString(),
          ],
        );
      }

      const withdraws = [
        { market: 'TH', status: 'pending', parentHex: null },
        { market: 'VN', status: 'pending', parentHex: null },
        {
          market: 'TH',
          status: 'pending',
          parentHex: 'bbbbbbbbbbbbbbbbbbbbbbbb',
        },
        { market: 'TH', status: 'approved', parentHex: null },
      ];
      for (const w of withdraws) {
        await pool.query(
          `INSERT INTO "${schema}".withdraws (
            id, amount_total, amount_net, percent_fee, status, method,
            user_id, conversion_id, currency, market, parent_withdraw_id,
            created_at, updated_at
          ) VALUES (
            $1, 0, 0, 0, $2, 'bank',
            $3, $4::bigint[], 'THB', $5, $6,
            $7::timestamptz, $7::timestamptz
          )`,
          [
            new Types.ObjectId().toHexString(),
            w.status,
            new Types.ObjectId().toHexString(),
            [],
            w.market,
            w.parentHex,
            IN_WINDOW.toISOString(),
          ],
        );
      }
    }, 120_000);

    afterAll(async () => {
      try {
        await app?.close().catch(() => undefined);
      } finally {
        await pool?.end().catch(() => undefined);
        await pg?.stop().catch(() => undefined);
        jest.useRealTimers();
      }
      const missing = existsSync(RECORDING_DIR)
        ? readdirSync(RECORDING_DIR)
            .filter((f) => f.endsWith('.json') && !seenFiles.has(f))
            .sort()
        : [];
      checkEveryStepReplayed(missing, RECORDING_DIR, jestRunFilter());
    });

    async function step(
      name: string,
      req: RecordedRequest,
      prepare?: () => Promise<void>,
    ): Promise<void> {
      seenFiles.add(`${name}.json`);
      asHq();
      if (prepare) await prepare();
      const agent = request(app.getHttpServer());
      const res =
        req.method === 'GET'
          ? await agent.get(req.path)
          : await agent.patch(req.path).send((req.body ?? {}) as object);
      const headers = Object.fromEntries(
        Object.keys(res.headers)
          .filter((h) => !TRANSPORT_HEADERS.has(h))
          .sort()
          .map((h) => [h, res.headers[h]]),
      );
      const recorded = JSON.parse(
        readFileSync(path.join(RECORDING_DIR, `${name}.json`), 'utf8'),
      ) as {
        request: unknown;
        response: { status: number; headers: unknown; body: unknown };
      };
      expect(req).toStrictEqual(recorded.request);
      expect(res.status).toBe(recorded.response.status);
      expect(res.body).toStrictEqual(recorded.response.body);
      expect(headers).toStrictEqual(recorded.response.headers);
    }

    it('records every route answer', async () => {
      await step('01-get-empty', get('/admin/market-availability'));
      await step(
        '02-patch-market-invalid',
        patch({ market: '1', launched: true }),
      );
      await step('03-patch-empty', patch({ market: 'TH' }));
      await step(
        '04-patch-home-closed',
        patch({ market: 'TH', launched: false }),
      );
      await step(
        '05-patch-unknown-country',
        patch({ market: 'ZZ', launched: true }),
      );
      await step(
        '06-patch-vn-unpause-without-fee',
        patch({ market: 'VN', withdrawalsEnabled: true }),
        async () => {
          await pool.query(
            `UPDATE "${schema}".countries SET fee_lane = 'THB' WHERE iso2 = 'VN'`,
          );
        },
      );
      await step(
        '07-patch-vn-unpause',
        patch({ market: 'VN', withdrawalsEnabled: true }),
        async () => {
          await pool.query(
            `INSERT INTO "${schema}".fee_rates (
              id, withdraw_regions, created_at, updated_at
            ) VALUES ($1, $2::jsonb, $3::timestamptz, $3::timestamptz)`,
            [
              new Types.ObjectId().toHexString(),
              JSON.stringify([
                {
                  id: 'vn-thb',
                  countryCode: 'VN',
                  currency: 'THB',
                  feeWithdraw: 0,
                  minimumWithdraw: 1,
                },
              ]),
              RECORDED_NOW.toISOString(),
            ],
          );
        },
      );
      await step('08-get-after-write', get('/admin/market-availability'));
      await step(
        '09-patch-th-pause',
        patch({ market: 'TH', withdrawalsEnabled: false }),
      );
      await step('10-summary-hq', get('/admin/market-availability/summary'));
      await step(
        '11-summary-country-th',
        get('/admin/market-availability/summary'),
        async () => {
          asCountry('TH');
        },
      );
      await step(
        '12-summary-empty-assignment',
        get('/admin/market-availability/summary'),
        async () => {
          asEmptyAssignment();
        },
      );
      await step(
        '13-patch-out-of-scope',
        patch({ market: 'VN', launched: true }),
        async () => {
          asCountry('TH');
        },
      );
      await step(
        '14-summary-no-actor',
        get('/admin/market-availability/summary'),
        async () => {
          asNoSub();
        },
      );
      await step(
        '15-patch-hold-reason',
        patch({ market: 'TH', holdReason: 'Recorded hold' }),
      );
      await step(
        '16-patch-extra-field',
        patch({ market: 'TH', launched: true, extra: true }),
      );
    });
  },
);
