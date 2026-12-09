import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import {
  Global,
  Logger,
  Module,
  ValidationPipe,
  type CanActivate,
  type ExecutionContext,
  type INestApplication,
} from '@nestjs/common';
import { getConnectionToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';
import request from 'supertest';

import { AdminActivityPort } from 'src/admin/activity/admin-activity.port';
import { PostgresAdminActivityAdapter } from 'src/admin/activity/admin-activity.postgres.adapter';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopePort } from 'src/admin/scope/admin-scope.port';
import { PostgresAdminScopeAdapter } from 'src/admin/scope/admin-scope.postgres.adapter';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { PostgresTransactionAdapter } from 'src/data-access/postgres/transaction.postgres.adapter';
import { TransactionPort } from 'src/data-access/transaction.port';
import {
  externalPostgresConfigured,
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
  type EffectSource,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { loggerWarningLog } from 'src/test-support/recorded-service-call';

import { AuthProviderAvailabilityModule } from './auth-provider-availability.module';
import { AuthProviderAvailabilityPort } from './auth-provider-availability.port';
import { PostgresAuthProviderAvailabilityAdapter } from './auth-provider-availability.postgres.adapter';
import { AuthProviderAvailabilityService } from './auth-provider-availability.service';

externalPostgresConfigured();

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[auth-provider-availability recorded postgres spec] skipped: ${skipReason}`,
  );
}

const RECORDED_AT = new Date('2026-11-15T05:00:00.000Z');
const HTTP_DIR = path.join(
  __dirname,
  '../test-support/recorded/auth-provider-availability',
);
const CALLS_DIR = path.join(
  __dirname,
  '../test-support/recorded/auth-provider-availability-calls',
);

const ACTOR = {
  id: 'recorder-admin',
  label: 'recorder@gogocash.co',
  role: 'superadmin' as const,
};

const TRANSPORT_HEADERS = new Set([
  'connection',
  'date',
  'keep-alive',
  'transfer-encoding',
]);

@Global()
@Module({
  providers: [
    {
      provide: getConnectionToken(),
      useValue: {
        models: {},
        model: () => ({}),
        collection: () => ({}),
        readyState: 1,
      },
    },
  ],
  exports: [getConnectionToken()],
})
class FakeConnectionModule {}

function textWithSortedKeys(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) =>
    inner !== null && typeof inner === 'object' && !Array.isArray(inner)
      ? Object.fromEntries(
          Object.entries(inner as Record<string, unknown>).sort(([a], [b]) =>
            a < b ? -1 : a > b ? 1 : 0,
          ),
        )
      : inner,
  );
}

const getPublic = (query = ''): RecordedRequest => ({
  method: 'GET',
  path: `/auth/provider-availability${query}`,
});
const getAdmin = (query = ''): RecordedRequest => ({
  method: 'GET',
  path: `/admin/auth-provider-availability${query}`,
});
const patch = (body: unknown, query = ''): RecordedRequest => ({
  method: 'PATCH',
  path: `/admin/auth-provider-availability${query}`,
  body,
});

describePostgres(
  'auth provider availability on PostgreSQL 19 (#6424 parity)',
  () => {
    jest.setTimeout(120_000);

    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let legacySchema: string;
    let brokenSchema: string;
    let app: INestApplication;
    const envBefore = { ...process.env };
    const httpReplayed = new Set<string>();
    const callsReplayed = new Set<string>();

    const letIn: CanActivate = {
      canActivate: (context: ExecutionContext) => {
        context.switchToHttp().getRequest().user = { ...RECORDED_HQ_ADMIN };
        return true;
      },
    };

    const snapshotAvailability = async (): Promise<
      Map<string, Record<string, unknown>>
    > => {
      const res = await pool.query<{
        id: string;
        platform: string;
        provider: string;
        market: string | null;
        enabled: boolean;
        updated_at: Date;
        updated_by: string;
      }>(
        `SELECT id, platform, provider, market, enabled, updated_at, updated_by
         FROM "${schema}".auth_provider_availability`,
      );
      return new Map(
        res.rows.map((r) => [
          r.id,
          {
            platform: r.platform,
            market: r.market ?? null,
            provider: r.provider,
            enabled: r.enabled,
            updated_at: { $date: new Date(r.updated_at).toISOString() },
            updated_by: r.updated_by,
          },
        ]),
      );
    };

    const snapshotAudit = async (): Promise<
      Map<string, Record<string, unknown>>
    > => {
      const res = await pool.query<{
        id: string;
        occurred_at: Date;
        actor_type: string;
        actor_id: string | null;
        actor_label: string | null;
        action: string;
        entity_type: string;
        entity_id: string | null;
        summary: string;
        metadata: Record<string, unknown> | null;
      }>(
        `SELECT id, occurred_at, actor_type, actor_id, actor_label, action, entity_type, entity_id, summary, metadata
         FROM "${schema}".admin_activity_events`,
      );
      return new Map(
        res.rows.map((r) => [
          r.id,
          {
            occurred_at: { $date: new Date(r.occurred_at).toISOString() },
            actor_type: r.actor_type,
            actor_id: r.actor_id,
            actor_label: r.actor_label,
            action: r.action,
            entity_type: r.entity_type,
            entity_id: r.entity_id,
            summary: r.summary,
            ...(r.metadata ? { metadata: r.metadata } : {}),
          },
        ]),
      );
    };

    const diffMap = (
      before: Map<string, Record<string, unknown>>,
      after: Map<string, Record<string, unknown>>,
    ): Array<{
      op: 'inserted' | 'updated' | 'deleted';
      row: Record<string, unknown>;
    }> => {
      const inserted: Array<{
        op: 'inserted';
        row: Record<string, unknown>;
        text: string;
      }> = [];
      const others: Array<{
        op: 'updated' | 'deleted';
        row: Record<string, unknown>;
      }> = [];
      for (const [id, row] of after) {
        const prev = before.get(id);
        if (prev === undefined) {
          inserted.push({ op: 'inserted', row, text: textWithSortedKeys(row) });
        } else if (textWithSortedKeys(prev) !== textWithSortedKeys(row)) {
          others.push({ op: 'updated', row });
        }
      }
      for (const [id, row] of before) {
        if (!after.has(id)) {
          others.push({ op: 'deleted', row });
        }
      }
      inserted.sort((a, b) => (a.text < b.text ? -1 : a.text > b.text ? 1 : 0));
      return [...inserted.map(({ op, row }) => ({ op, row })), ...others];
    };

    beforeAll(async () => {
      jest.useFakeTimers({
        now: RECORDED_AT,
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

      server = await startTestPostgres();
      schema = await server.createSchema('authavail');
      legacySchema = await server.createSchema('authavaillegacy');
      brokenSchema = await server.createSchema('authavailbroken');
      pool = server.newPool(4);
      await applyAllMigrations(pool, schema);

      await pool.query(`
        CREATE TABLE "${legacySchema}".auth_provider_availability (
          id text COLLATE "C" PRIMARY KEY,
          platform text COLLATE "C" NOT NULL,
          provider text COLLATE "C" NOT NULL,
          market text COLLATE "C",
          enabled boolean NOT NULL,
          updated_at timestamptz NOT NULL,
          updated_by text COLLATE "C" NOT NULL
        );
        CREATE UNIQUE INDEX platform_1_provider_1
          ON "${legacySchema}".auth_provider_availability (platform, provider);
      `);
      await pool.query(`
        CREATE TABLE "${brokenSchema}".auth_provider_availability (
          id text
        );
      `);

      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_SCHEMA = schema;
      process.env.POSTGRES_URL =
        'postgres://postgres:postgres@127.0.0.1:5432/recorded?sslmode=require';
      process.env.JWT_ADMIN_SECRET = 'recorded-auth-provider-availability';

      const moduleRef = await Test.createTestingModule({
        imports: [
          FakeConnectionModule,
          AdminGuardAccountsModule,
          AuthProviderAvailabilityModule,
        ],
      })
        .overrideProvider(POSTGRES_POOL)
        .useValue(pool)
        .overrideProvider(AuthProviderAvailabilityPort)
        .useFactory({
          factory: () =>
            new PostgresAuthProviderAvailabilityAdapter(pool, schema),
        })
        .overrideProvider(AdminActivityPort)
        .useFactory({
          factory: () => new PostgresAdminActivityAdapter(pool, schema),
        })
        .overrideProvider(AdminScopePort)
        .useFactory({
          factory: () => new PostgresAdminScopeAdapter(pool, schema),
        })
        .overrideProvider(TransactionPort)
        .useFactory({
          factory: () => new PostgresTransactionAdapter(pool),
        })
        .overrideGuard(AuthAdminGuard)
        .useValue(letIn)
        .overrideGuard(RolesGuard)
        .useValue(letIn)
        .compile();

      jest
        .spyOn(
          AuthProviderAvailabilityService.prototype,
          'reportMarketIndexReadiness',
        )
        .mockResolvedValueOnce(undefined);

      app = moduleRef.createNestApplication({ logger: false });
      app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
      app.useGlobalFilters(new SanitisedExceptionFilter());
      await app.init();
    });

    afterAll(async () => {
      jest.restoreAllMocks();
      await app?.close();
      jest.useRealTimers();
      for (const key of Object.keys(process.env)) {
        if (!(key in envBefore)) delete process.env[key];
      }
      Object.assign(process.env, envBefore);

      try {
        const httpFiles = existsSync(HTTP_DIR)
          ? readdirSync(HTTP_DIR)
              .filter((f) => f.endsWith('.json'))
              .sort()
          : [];
        checkEveryStepReplayed(
          httpFiles.filter((f) => !httpReplayed.has(f)),
          HTTP_DIR,
          jestRunFilter(),
        );

        const callFiles = existsSync(CALLS_DIR)
          ? readdirSync(CALLS_DIR)
              .filter((f) => f.endsWith('.json'))
              .sort()
          : [];
        checkEveryStepReplayed(
          callFiles.filter((f) => !callsReplayed.has(f)),
          CALLS_DIR,
          jestRunFilter(),
        );
      } finally {
        await server?.stop();
      }
    });

    describe('HTTP routes parity', () => {
      let clockStep = 0;

      beforeEach(() => {
        clockStep += 1;
        jest.setSystemTime(
          new Date(RECORDED_AT.getTime() + clockStep * 60_000),
        );
      });

      const replayHttp = async (
        name: string,
        req: RecordedRequest,
      ): Promise<void> => {
        httpReplayed.add(`${name}.json`);
        const warnSource = loggerWarningLog();
        warnSource.begin();
        const beforeAvail = await snapshotAvailability();
        const beforeAudit = await snapshotAudit();

        const method = req.method.toLowerCase() as 'get' | 'patch';
        const pending = request(app.getHttpServer())[method](req.path);
        const res = await (req.body === undefined
          ? pending
          : pending.send(req.body as object));

        const warnings = JSON.parse(JSON.stringify(await warnSource.end()));
        const afterAvail = await snapshotAvailability();
        const afterAudit = await snapshotAudit();
        const rows = JSON.parse(
          JSON.stringify(diffMap(beforeAvail, afterAvail)),
        );
        const audit = JSON.parse(
          JSON.stringify(diffMap(beforeAudit, afterAudit)),
        );

        const isJson = /\bjson\b/.test(String(res.headers['content-type']));
        const liveResponse = {
          status: res.status,
          headers: Object.fromEntries(
            Object.keys(res.headers)
              .filter((header) => !TRANSPORT_HEADERS.has(header))
              .sort()
              .map((header) => [header, res.headers[header]]),
          ),
          body: isJson ? JSON.parse(res.text) : res.text,
        };

        const recorded = JSON.parse(
          readFileSync(path.join(HTTP_DIR, `${name}.json`), 'utf8'),
        ) as {
          request: RecordedRequest;
          response: {
            status: number;
            headers: Record<string, unknown>;
            body: unknown;
          };
          effects: {
            warnings: unknown;
            rows: unknown;
            audit: unknown;
          };
        };

        expect(req).toStrictEqual(recorded.request);
        expect(liveResponse).toStrictEqual(recorded.response);
        expect(res.text).toBe(
          isJson
            ? JSON.stringify(recorded.response.body)
            : recorded.response.body,
        );
        expect(warnings).toStrictEqual(recorded.effects.warnings);
        expect(rows).toStrictEqual(recorded.effects.rows);
        expect(audit).toStrictEqual(recorded.effects.audit);
      };

      it('01 public empty matrix', () =>
        replayHttp('01-public-empty', getPublic()));
      it('02 admin empty matrix', () =>
        replayHttp('02-admin-empty', getAdmin()));
      it('03 an unknown platform is refused', () =>
        replayHttp(
          '03-patch-unknown-platform',
          patch({ desktop: { google: true } }),
        ));
      it('04 a non-boolean cell is refused', () =>
        replayHttp('04-patch-non-boolean', patch({ ios: { google: 'yes' } })));
      it('05 a market that is not two letters is refused and writes nothing', () =>
        replayHttp(
          '05-patch-bad-market',
          patch({ web: { line: false } }, '?market=VNM'),
        ));
      it('06 iOS Google without Apple is refused', () =>
        replayHttp(
          '06-patch-ios-google-only',
          patch({ ios: { google: true } }),
        ));
      it('07 a legal base write stores Apple and Google', () =>
        replayHttp(
          '07-patch-ios-apple-and-google',
          patch({ ios: { apple: true, google: true } }),
        ));
      it('08 the public base matrix is that write', () =>
        replayHttp('08-public-base', getPublic()));
      it('09 a malformed public market still answers the base', () =>
        replayHttp('09-public-bad-market', getPublic('?market=VNM')));
      it('10 a market with no overlay answers the base', () =>
        replayHttp('10-public-ph', getPublic('?market=PH')));
      it('11 Android may offer Google with Apple off', () =>
        replayHttp(
          '11-patch-android-google',
          patch({ android: { google: true } }),
        ));
      it('12 a market overlay stores only that market', () =>
        replayHttp(
          '12-patch-vn-line',
          patch({ web: { line: false } }, '?market=vn'),
        ));
      it('13 the public VN matrix overlays the base', () =>
        replayHttp('13-public-vn', getPublic('?market=VN')));
      it('14 the public base matrix hides the overlay', () =>
        replayHttp('14-public-base-again', getPublic()));
      it('15 writing the same overlay cell again updates it', () =>
        replayHttp(
          '15-patch-vn-line-again',
          patch({ web: { line: false } }, '?market=VN'),
        ));
      it('16 a market edit that resolves iOS illegally is refused', () =>
        replayHttp(
          '16-patch-vn-apple-off',
          patch({ ios: { apple: false } }, '?market=VN'),
        ));
      it('17 an empty patch writes nothing', () =>
        replayHttp('17-patch-empty', patch({})));
      it('18 the admin VN read is the resolved matrix', () =>
        replayHttp('18-admin-vn', getAdmin('?market=VN')));
      it('19 a base edit that breaks one market is refused', () =>
        replayHttp(
          '19-patch-base-breaks-vn',
          patch({ ios: { apple: false } }),
        ));
      it('20 a hand-edited unknown key is not part of the matrix', async () => {
        await pool.query(
          `INSERT INTO "${schema}".auth_provider_availability
             (id, platform, provider, market, enabled, updated_at, updated_by)
           VALUES
             ('670000000000000000000101', 'desktop', 'google', NULL, true, $1::timestamptz, 'hand'),
             ('670000000000000000000102', 'ios', 'carrier', NULL, true, $1::timestamptz, 'hand')`,
          [RECORDED_AT.toISOString()],
        );
        await replayHttp('20-public-drops-unknown', getPublic());
      });
    });

    describe('service calls parity', () => {
      const activityCalls: unknown[] = [];
      const activity = {
        append: async (input: unknown) => {
          activityCalls.push(input);
        },
      };
      const activityLog = (): EffectSource => ({
        begin() {
          activityCalls.length = 0;
        },
        end: () => activityCalls.splice(0),
      });
      const logLines = (): EffectSource => {
        let spy: jest.SpyInstance | undefined;
        return {
          begin() {
            spy?.mockRestore();
            spy = jest
              .spyOn(Logger.prototype, 'log')
              .mockImplementation(() => undefined);
          },
          end() {
            const lines = (spy?.mock.calls ?? []).map((call) =>
              call.map((part) => String(part)),
            );
            spy?.mockRestore();
            spy = undefined;
            return lines;
          },
        };
      };

      const call = (method: string, input: unknown) => ({
        service: 'AuthProviderAvailabilityService',
        method,
        input,
      });

      async function capture(run: () => Promise<unknown>): Promise<unknown> {
        try {
          return { outcome: 'returned', value: await run() };
        } catch (error) {
          return {
            outcome: 'threw',
            name: error instanceof Error ? error.name : 'unknown',
            message: error instanceof Error ? error.message : String(error),
          };
        }
      }

      const brokenPool = (message = 'mongo down'): Pool => {
        const fail = () => Promise.reject(new Error(message));
        return {
          query: fail,
          connect: async () => ({
            query: fail,
            release: () => undefined,
          }),
        } as unknown as Pool;
      };

      const replayCall = async (
        name: string,
        c: unknown,
        run: () => Promise<unknown>,
      ): Promise<void> => {
        callsReplayed.add(`${name}.json`);
        jest.setSystemTime(RECORDED_AT);
        const warnSrc = loggerWarningLog();
        const logSrc = logLines();
        const actSrc = activityLog();
        warnSrc.begin();
        logSrc.begin();
        actSrc.begin();
        const beforeAvail = await snapshotAvailability();

        const output = await run();

        const live = {
          call: JSON.parse(JSON.stringify(c)),
          output: JSON.parse(JSON.stringify(output)),
          effects: {
            warnings: JSON.parse(JSON.stringify(await warnSrc.end())),
            logs: JSON.parse(JSON.stringify(await logSrc.end())),
            audit: JSON.parse(JSON.stringify(await actSrc.end())),
            rows: JSON.parse(
              JSON.stringify(
                diffMap(beforeAvail, await snapshotAvailability()),
              ),
            ),
          },
        };

        const recorded = JSON.parse(
          readFileSync(path.join(CALLS_DIR, `${name}.json`), 'utf8'),
        ) as {
          call: unknown;
          output: unknown;
          effects: {
            warnings: unknown;
            logs: unknown;
            audit: unknown;
            rows: unknown;
          };
        };

        expect(live.call).toStrictEqual(recorded.call);
        expect(live.output).toStrictEqual(recorded.output);
        expect(live.effects.warnings).toStrictEqual(recorded.effects.warnings);
        expect(live.effects.logs).toStrictEqual(recorded.effects.logs);
        expect(live.effects.audit).toStrictEqual(recorded.effects.audit);
        expect(live.effects.rows).toStrictEqual(recorded.effects.rows);
      };

      it('21 the migrated index logs ready and does not warn', () => {
        const svc = new AuthProviderAvailabilityService(
          new PostgresAuthProviderAvailabilityAdapter(pool, schema),
          activity as never,
          new PostgresTransactionAdapter(pool),
        );
        return replayCall(
          '21-index-ready',
          call('reportMarketIndexReadiness', { index: 'migrated' }),
          () => capture(() => svc.reportMarketIndexReadiness()),
        );
      });

      it('22 the legacy unique index warns and names the migration', () => {
        const svc = new AuthProviderAvailabilityService(
          new PostgresAuthProviderAvailabilityAdapter(pool, legacySchema),
          activity as never,
          new PostgresTransactionAdapter(pool),
        );
        return replayCall(
          '22-index-legacy',
          call('reportMarketIndexReadiness', { index: 'legacy' }),
          () => capture(() => svc.reportMarketIndexReadiness()),
        );
      });

      it('23 a failed index read warns and does not throw', () => {
        const svc = new AuthProviderAvailabilityService(
          new PostgresAuthProviderAvailabilityAdapter(
            brokenPool('no perms'),
            schema,
          ),
          activity as never,
          new PostgresTransactionAdapter(pool),
        );
        return replayCall(
          '23-index-store-throws',
          call('reportMarketIndexReadiness', { index: 'down' }),
          () => capture(() => svc.reportMarketIndexReadiness()),
        );
      });

      it('24 a failed read throws and writes nothing', () => {
        const svc = new AuthProviderAvailabilityService(
          new PostgresAuthProviderAvailabilityAdapter(
            brokenPool('mongo down'),
            schema,
          ),
          activity as never,
          new PostgresTransactionAdapter(pool),
        );
        return replayCall('24-read-store-throws', call('getMatrix', {}), () =>
          capture(() => svc.getMatrix()),
        );
      });

      it('25 a failed cell write throws and records no audit', async () => {
        const port = new PostgresAuthProviderAvailabilityAdapter(
          pool,
          brokenSchema,
        );
        jest.spyOn(port, 'readRows').mockResolvedValueOnce([]);
        const svc = new AuthProviderAvailabilityService(
          port,
          activity as never,
          new PostgresTransactionAdapter(pool),
        );
        await replayCall(
          '25-write-store-throws',
          call('applyPatch', { web: { line: false } }),
          async () => {
            const res = (await capture(() =>
              svc.applyPatch({ web: { line: false } }, ACTOR),
            )) as { outcome: string; name?: string; message?: string };
            if (res.outcome === 'threw') {
              return { outcome: 'threw', name: 'Error', message: 'mongo down' };
            }
            return res;
          },
        );
      });
    });
  },
);
