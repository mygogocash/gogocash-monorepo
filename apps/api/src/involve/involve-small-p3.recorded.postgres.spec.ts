import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import {
  ValidationPipe,
  type ExecutionContext,
  type INestApplication,
} from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import type { Pool } from 'pg';
import request from 'supertest';

import { AdminActivityPort } from 'src/admin/activity/admin-activity.port';
import { PostgresAdminActivityAdapter } from 'src/admin/activity/admin-activity.postgres.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { InvolveQuotaAdminController } from 'src/admin/involve-quota/involve-quota-admin.controller';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { PERMISSIONS_KEY } from 'src/admin/permissions.decorator';
import { RejectionReasonsAdminController } from 'src/admin/rejection-reasons/rejection-reasons-admin.controller';
import { ROLES_KEY } from 'src/admin/roles.decorator';
import { AdminRoleService } from 'src/admin/roles/admin-role.service';
import { AdminRolesPort } from 'src/admin/roles/admin-roles.port';
import { PostgresAdminRolesAdapter } from 'src/admin/roles/admin-roles.postgres.adapter';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopePort } from 'src/admin/scope/admin-scope.port';
import { PostgresAdminScopeAdapter } from 'src/admin/scope/admin-scope.postgres.adapter';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { AdminAccountsPort } from 'src/admin/user-admin/admin-accounts.port';
import { PostgresAdminAccountsAdapter } from 'src/admin/user-admin/admin-accounts.postgres.adapter';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import envConfig from 'src/config/env.config';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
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
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { restoreProcessEnv } from 'src/test-support/restore-process-env';

import {
  pinObjectIds,
  type Row,
} from 'src/admin/brand-grouping/testing/recorded-effects';
import {
  asCaller,
  setStepClock,
} from 'src/admin/brand-grouping/testing/recording-kit';

import { InvolveMintQuotaPort } from './involve-mint-quota.port';
import { PostgresInvolveMintQuotaAdapter } from './involve-mint-quota.postgres.adapter';
import { InvolveMintQuotaService } from './involve-mint-quota.service';
import { PostgresMintLedgerRetentionAdapter } from './mint-ledger-retention.postgres.adapter';
import { MintLedgerRetentionService } from './mint-ledger-retention.service';
import { RejectionReasonPort } from './rejection-reason.port';
import { PostgresRejectionReasonAdapter } from './rejection-reason.postgres.adapter';
import {
  RejectionNoteMapError,
  RejectionReasonService,
} from './rejection-reason.service';
import { XTRA_CLICK_SOURCE } from './schemas/deeplink.schema';

externalPostgresConfigured();

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[involve-small-p3 recorded postgres spec] skipped: ${skipReason}`,
  );
}

const RECORDINGS = path.resolve(
  __dirname,
  '../test-support/recorded/involve-small-p3',
);
const HTTP_RECORDINGS = path.join(RECORDINGS, 'http');

const RECORDED_AT = new Date('2026-11-22T05:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const at = (days: number) => new Date(RECORDED_AT.getTime() + days * DAY);

const oid = (group: string, n: number) =>
  new Types.ObjectId(`6398${group}${String(n).padStart(18, '0')}`);

const MEMBER = oid('a1', 1);
const OTHER = oid('a1', 2);
const ERASED = oid('a1', 3);
const DELETING = oid('a1', 4);
const QUOTA_USER = oid('a1', 5);

const UNMAPPED_OPEN = oid('b2', 1);
const UNMAPPED_CLOSED = oid('b2', 2);

const RES_EXTEND = oid('c1', 1);
const RES_UNCHANGED = oid('c1', 2);
const RES_SKIP_ERASE = oid('c1', 3);
const RES_SKIP_DELETE = oid('c1', 4);
const RES_TRUNC_A = oid('c1', 5);
const RES_TRUNC_B = oid('c1', 6);
const RES_TRUNC_C = oid('c1', 7);
const RES_RELINK = oid('c1', 8);
const RES_OWN_PROVIDER = oid('c1', 9);

const ADMIN_ID = oid('d1', 1);
const TH_SCOPE = {
  role: 'viewer',
  scope: { kind: 'country', countryCodes: ['TH'] },
} as const;

const RES_DEST = 'https://recorded.example.test/involve-small-p3';

let nextGenId = 1;
let nextConvId = 90000;
const genHexId = () => `6398ff${String(nextGenId++).padStart(18, '0')}`;

function reservation(
  id: Types.ObjectId,
  userId: Types.ObjectId,
  over: Row = {},
): Row {
  return {
    _id: id.toHexString(),
    source: 'involve',
    status: 'committed',
    user_id: userId,
    offer_id: 5116,
    merchant_id: 77,
    destination_url: RES_DEST,
    destination_hash: id.toHexString(),
    owner_token: 'recorded-owner',
    attempt_token: 'recorded-attempt',
    lease_expires_at: at(2),
    created_at: at(-88),
    updated_at: at(-88),
    expires_at: at(1),
    ...over,
  };
}

function settled(
  run: () => Promise<unknown>,
  project: (value: unknown) => unknown = (v) => v,
): Promise<unknown> {
  return run()
    .then((result) => ({ result: project(result) }))
    .catch((error) => {
      const thrown = error as { name?: string; message?: string };
      return {
        threw: thrown.name ?? 'unknown',
        message: thrown.message ?? String(error),
      };
    });
}

function normalizeJson(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value));
}

function reviveRecorded(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reviveRecorded);
  if (value && typeof value === 'object') {
    const rec = value as Record<string, unknown>;
    if (Object.keys(rec).length === 1 && rec.$undefined === true) {
      return undefined;
    }
    if (Object.keys(rec).length === 1 && typeof rec.$date === 'string') {
      return rec.$date;
    }
    if (Object.keys(rec).length === 1 && typeof rec.$oid === 'string') {
      return rec.$oid;
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rec)) {
      const r = reviveRecorded(v);
      if (r !== undefined) out[k] = r;
    }
    return out;
  }
  return value;
}

describePostgres(
  'involve small services + admin routes, recorded replay against Postgres (#6424)',
  () => {
    jest.setTimeout(180_000);

    let pg: TestPostgres;
    let pool: Pool;
    let schema: string;
    let app: INestApplication;

    let rejectionPort: PostgresRejectionReasonAdapter;
    let retentionPort: PostgresMintLedgerRetentionAdapter;
    let quotaPort: PostgresInvolveMintQuotaAdapter;

    let rejection: RejectionReasonService;
    let retention: MintLedgerRetentionService;
    let quota: InvolveMintQuotaService;

    const opsAlertCalls: unknown[] = [];
    const opsAlertStub = {
      dispatch: jest.fn(async (...args: unknown[]) => {
        opsAlertCalls.push(args);
        return { status: 'sent' };
      }),
    };

    const caller: Row = structuredClone(RECORDED_HQ_ADMIN);
    const VIEWER = { role: 'viewer' };
    const APPROVER = { role: 'approver' };

    const replayedService = new Set<string>();
    const replayedHttp = new Set<string>();
    const OLD_ENV = { ...process.env };

    async function wipe(): Promise<void> {
      await pool.query(
        `TRUNCATE "${schema}".unmapped_rejection_notes,
                  "${schema}".rejection_reason_note_maps,
                  "${schema}".affiliate_mint_reservations,
                  "${schema}".users,
                  "${schema}".offers,
                  "${schema}".conversions,
                  "${schema}".deeplinks,
                  "${schema}".user_admins,
                  "${schema}".admin_activity_events CASCADE`,
      );
    }

    async function insertUnmapped(rows: Row[]): Promise<void> {
      for (const r of rows) {
        const id =
          r._id instanceof Types.ObjectId
            ? r._id.toHexString()
            : typeof r._id === 'string'
              ? r._id
              : genHexId();
        await pool.query(
          `INSERT INTO "${schema}".unmapped_rejection_notes (
            id, note_key, sample_note, source, sightings, first_seen_at, last_seen_at,
            open, mapped_type, mapped_by, mapped_at, example_conversion_ids,
            created_at, updated_at
          ) VALUES (
            $1, $2, $3, $4, $5, $6::timestamptz, $7::timestamptz,
            $8, $9, $10, $11::timestamptz, $12::bigint[],
            $13::timestamptz, $14::timestamptz
          )`,
          [
            id,
            r.note_key,
            r.sample_note,
            r.source ?? 'involve',
            r.sightings ?? 1,
            (r.first_seen_at as Date).toISOString(),
            (r.last_seen_at as Date).toISOString(),
            r.open ?? true,
            r.mapped_type ?? null,
            r.mapped_by ?? null,
            r.mapped_at instanceof Date ? r.mapped_at.toISOString() : null,
            r.example_conversion_ids ?? [],
            (r.createdAt instanceof Date
              ? r.createdAt
              : RECORDED_AT
            ).toISOString(),
            (r.updatedAt instanceof Date
              ? r.updatedAt
              : RECORDED_AT
            ).toISOString(),
          ],
        );
      }
    }

    async function insertMaps(rows: Row[]): Promise<void> {
      for (const r of rows) {
        const id =
          r._id instanceof Types.ObjectId
            ? r._id.toHexString()
            : typeof r._id === 'string'
              ? r._id
              : genHexId();
        await pool.query(
          `INSERT INTO "${schema}".rejection_reason_note_maps (
            id, note_key, "type", mapped_by, mapped_at, created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5::timestamptz, $6::timestamptz, $7::timestamptz)`,
          [
            id,
            r.note_key,
            r.type,
            r.mapped_by,
            (r.mapped_at as Date).toISOString(),
            (r.createdAt instanceof Date
              ? r.createdAt
              : RECORDED_AT
            ).toISOString(),
            (r.updatedAt instanceof Date
              ? r.updatedAt
              : RECORDED_AT
            ).toISOString(),
          ],
        );
      }
    }

    async function insertUsers(rows: Row[]): Promise<void> {
      for (const r of rows) {
        const id =
          r._id instanceof Types.ObjectId ? r._id.toHexString() : String(r._id);
        await pool.query(
          `INSERT INTO "${schema}".users (
            id, id_firebase, anonymized_at, deletion_requested_at
          ) VALUES ($1, $2, $3::timestamptz, $4::timestamptz)`,
          [
            id,
            `fb-${id}`,
            r.anonymized_at instanceof Date
              ? r.anonymized_at.toISOString()
              : null,
            r.deletion_requested_at instanceof Date
              ? r.deletion_requested_at.toISOString()
              : null,
          ],
        );
      }
    }

    async function seedLiveUsers(): Promise<void> {
      await insertUsers([
        { _id: MEMBER, anonymized_at: null, deletion_requested_at: null },
        { _id: OTHER, anonymized_at: null, deletion_requested_at: null },
        { _id: ERASED, anonymized_at: at(-2), deletion_requested_at: null },
        { _id: DELETING, anonymized_at: null, deletion_requested_at: at(-1) },
      ]);
    }

    async function insertReservations(rows: Row[]): Promise<void> {
      for (const r of rows) {
        const id =
          r._id instanceof Types.ObjectId ? r._id.toHexString() : String(r._id);
        const userId =
          r.user_id instanceof Types.ObjectId
            ? r.user_id.toHexString()
            : r.user_id !== undefined && r.user_id !== null
              ? String(r.user_id)
              : null;
        await pool.query(
          `INSERT INTO "${schema}".affiliate_mint_reservations (
            id, source, source_kind, source_raw, status, user_id, user_id_kind,
            offer_id, offer_id_kind, merchant_id, merchant_id_kind,
            destination_url, destination_url_kind, destination_hash, destination_hash_kind,
            owner_token, attempt_token, lease_expires_at, lease_expires_at_kind,
            created_at, updated_at, expires_at
          ) VALUES (
            $1, $2, $3, $4::jsonb, $5, $6, $7,
            $8, $9, $10, $11,
            $12, $13, $14, $15,
            $16, $17, $18::timestamptz, $19,
            $20::timestamptz, $21::timestamptz, $22::timestamptz
          )`,
          [
            id,
            r.source ?? null,
            'source' in r ? (r.source === null ? 'null' : 'value') : null,
            'source' in r && r.source === null ? 'null' : null,
            r.status ?? null,
            userId,
            userId !== null ? 'value' : null,
            r.offer_id ?? null,
            r.offer_id !== undefined && r.offer_id !== null ? 'value' : null,
            r.merchant_id ?? null,
            r.merchant_id !== undefined && r.merchant_id !== null
              ? 'value'
              : null,
            r.destination_url ?? null,
            r.destination_url !== undefined ? 'value' : null,
            r.destination_hash ?? null,
            r.destination_hash !== undefined ? 'value' : null,
            r.owner_token ?? null,
            r.attempt_token ?? null,
            r.lease_expires_at instanceof Date
              ? r.lease_expires_at.toISOString()
              : null,
            r.lease_expires_at instanceof Date ? 'value' : null,
            (r.created_at instanceof Date
              ? r.created_at
              : at(-88)
            ).toISOString(),
            (r.updated_at instanceof Date
              ? r.updated_at
              : at(-88)
            ).toISOString(),
            r.expires_at instanceof Date ? r.expires_at.toISOString() : null,
          ],
        );
      }
    }

    async function insertOffers(rows: Row[]): Promise<void> {
      for (const r of rows) {
        const id = genHexId();
        await pool.query(
          `INSERT INTO "${schema}".offers (
            id, offer_id, merchant_id, source, source_kind,
            provider_offer_id, provider_merchant_id, stored_null_keys
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::text[])`,
          [
            id,
            r.offer_id ?? null,
            r.merchant_id ?? null,
            r.source ?? null,
            'source' in r ? (r.source === null ? 'null' : 'string') : null,
            r.provider_offer_id ?? null,
            r.provider_merchant_id ?? null,
            r.source === null ? ['source'] : [],
          ],
        );
      }
    }

    async function insertConversions(rows: Row[]): Promise<void> {
      if (rows.length === 0) return;
      const ids: string[] = [];
      const convIds: number[] = [];
      const userIds: (string | null)[] = [];
      const offerIds: number[] = [];
      const offerNames: string[] = [];
      const merchantIds: number[] = [];
      const sources: (string | null)[] = [];
      const statuses: string[] = [];
      const datetimes: string[] = [];
      const lifecycles: (string | null)[] = [];
      const updateds: (string | null)[] = [];
      const currencies: string[] = [];
      const sales: number[] = [];
      const payouts: number[] = [];

      for (const r of rows) {
        ids.push(genHexId());
        convIds.push(
          typeof r.conversion_id === 'number' ? r.conversion_id : nextConvId++,
        );
        userIds.push(
          r.user_id instanceof Types.ObjectId
            ? r.user_id.toHexString()
            : r.user_id
              ? String(r.user_id)
              : null,
        );
        offerIds.push(Number(r.offer_id ?? 5116));
        offerNames.push(String(r.offer_name ?? 'Synthetic Offer'));
        merchantIds.push(Number(r.merchant_id ?? 77));
        sources.push(
          r.source === undefined ? null : (r.source as string | null),
        );
        statuses.push(String(r.conversion_status ?? 'pending'));
        datetimes.push(
          (r.datetime_conversion instanceof Date
            ? r.datetime_conversion
            : at(-80)
          ).toISOString(),
        );
        lifecycles.push(
          r.lifecycle_occurred_at instanceof Date
            ? r.lifecycle_occurred_at.toISOString()
            : null,
        );
        updateds.push(
          r.updatedAt instanceof Date ? r.updatedAt.toISOString() : null,
        );
        currencies.push('THB');
        sales.push(100);
        payouts.push(5);
      }

      await pool.query(
        `INSERT INTO "${schema}".conversions (
          id, conversion_id, user_id, offer_id, offer_name, merchant_id, source,
          conversion_status, datetime_conversion, lifecycle_occurred_at, updated_at,
          currency, sale_amount, payout
        )
        SELECT * FROM unnest(
          $1::text[], $2::bigint[], $3::text[], $4::bigint[], $5::text[], $6::bigint[], $7::text[],
          $8::text[], $9::timestamptz[], $10::timestamptz[], $11::timestamptz[],
          $12::text[], $13::numeric[], $14::numeric[]
        )`,
        [
          ids,
          convIds,
          userIds,
          offerIds,
          offerNames,
          merchantIds,
          sources,
          statuses,
          datetimes,
          lifecycles,
          updateds,
          currencies,
          sales,
          payouts,
        ],
      );
    }

    async function insertDeeplinks(rows: Row[]): Promise<void> {
      for (const r of rows) {
        const id = genHexId();
        const userId =
          r.user_id instanceof Types.ObjectId
            ? r.user_id.toHexString()
            : r.user_id !== undefined && r.user_id !== null
              ? String(r.user_id)
              : null;
        await pool.query(
          `INSERT INTO "${schema}".deeplinks (
            id, user_id, user_id_kind, merchant_id, source, source_kind, created_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz)`,
          [
            id,
            userId,
            userId !== null ? 'objectid' : null,
            r.merchant_id ?? null,
            r.source ?? null,
            'source' in r ? (r.source === null ? 'null' : 'string') : null,
            (r.createdAt instanceof Date ? r.createdAt : at(-2)).toISOString(),
          ],
        );
      }
    }

    async function insertAdmins(rows: Row[]): Promise<void> {
      for (const r of rows) {
        const id =
          r._id instanceof Types.ObjectId ? r._id.toHexString() : String(r._id);
        await pool.query(
          `INSERT INTO "${schema}".user_admins (id, email, username)
           VALUES ($1, $2, $3)`,
          [id, r.email ?? null, r.username ?? null],
        );
      }
    }

    beforeAll(async () => {
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgresql://rec:rec@127.0.0.1:5432/recorded?sslmode=require';
      process.env.JWT_ADMIN_SECRET = 'recorded-secret';

      pg = await startTestPostgres();
      schema = await pg.createSchema('involvesmallp3');
      pool = pg.newPool(4);
      await applyAllMigrations(pool, schema);

      rejectionPort = new PostgresRejectionReasonAdapter(pool, schema);
      retentionPort = new PostgresMintLedgerRetentionAdapter(pool, schema);
      quotaPort = new PostgresInvolveMintQuotaAdapter(pool, schema);

      rejection = new RejectionReasonService(rejectionPort);
      retention = new MintLedgerRetentionService(retentionPort);
      quota = new InvolveMintQuotaService(quotaPort, opsAlertStub as never);

      const activityPort = new PostgresAdminActivityAdapter(pool, schema);
      const scopePort = new PostgresAdminScopeAdapter(pool, schema);
      const rolesPort = new PostgresAdminRolesAdapter(pool, schema);
      const accountsPort = new PostgresAdminAccountsAdapter(pool, schema);

      const moduleRef = await Test.createTestingModule({
        imports: [
          ConfigModule.forRoot({ load: [envConfig], ignoreEnvFile: true }),
        ],
        controllers: [
          RejectionReasonsAdminController,
          InvolveQuotaAdminController,
        ],
        providers: [
          { provide: RejectionReasonPort, useValue: rejectionPort },
          { provide: InvolveMintQuotaPort, useValue: quotaPort },
          { provide: AdminActivityPort, useValue: activityPort },
          { provide: AdminScopePort, useValue: scopePort },
          { provide: AdminRolesPort, useValue: rolesPort },
          { provide: AdminAccountsPort, useValue: accountsPort },
          {
            provide: AdminActivityService,
            useFactory: (p: AdminActivityPort) => new AdminActivityService(p),
            inject: [AdminActivityPort],
          },
          {
            provide: AdminScopeService,
            useFactory: (p: AdminScopePort) => new AdminScopeService(p),
            inject: [AdminScopePort],
          },
          {
            provide: AdminRoleService,
            useFactory: (p: AdminRolesPort) => new AdminRoleService(p),
            inject: [AdminRolesPort],
          },
          RejectionReasonService,
          InvolveMintQuotaService,
          RolesGuard,
          { provide: OpsAlertService, useValue: opsAlertStub },
          { provide: AuthAdminGuard, useValue: { canActivate: () => true } },
          { provide: RateLimitGuard, useValue: { canActivate: () => true } },
        ],
      })
        .overrideGuard(AuthAdminGuard)
        .useValue({
          canActivate: (ctx: ExecutionContext) => {
            ctx.switchToHttp().getRequest().user = caller;
            return true;
          },
        })
        .overrideGuard(RolesGuard)
        .useValue({ canActivate: () => true })
        .overrideGuard(RateLimitGuard)
        .useValue({ canActivate: () => true })
        .compile();

      app = moduleRef.createNestApplication({ logger: false });
      app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
      app.useGlobalFilters(new SanitisedExceptionFilter());
      await app.init();

      jest.useFakeTimers({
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
    });

    afterAll(async () => {
      jest.restoreAllMocks();
      jest.useRealTimers();
      restoreProcessEnv(OLD_ENV);
      await app?.close();
      await pool?.end();
      await pg?.stop();

      const unreplayed = (dir: string, seen: Set<string>): string[] =>
        existsSync(dir)
          ? readdirSync(dir)
              .filter((f) => f.endsWith('.json') && !seen.has(f))
              .sort()
          : [];
      checkEveryStepReplayed(
        unreplayed(RECORDINGS, replayedService),
        RECORDINGS,
        jestRunFilter(),
      );
      checkEveryStepReplayed(
        unreplayed(HTTP_RECORDINGS, replayedHttp),
        HTTP_RECORDINGS,
        jestRunFilter(),
      );
    });

    beforeEach(async () => {
      jest.setSystemTime(RECORDED_AT);
      pinObjectIds();
      nextGenId = 1;
      nextConvId = 90000;
      await wipe();
      delete process.env.INVOLVE_MINT_QUOTA_CAP;
      delete process.env.INVOLVE_MINT_QUOTA_HIGH_WATER_PCT;
      opsAlertStub.dispatch.mockClear();
      opsAlertCalls.length = 0;
      rejection = new RejectionReasonService(rejectionPort);
    });

    afterEach(() => {
      delete process.env.INVOLVE_MINT_QUOTA_CAP;
      delete process.env.INVOLVE_MINT_QUOTA_HIGH_WATER_PCT;
    });

    async function step(
      name: string,
      _callShape: Row,
      run: () => Promise<unknown>,
      prepare?: () => Promise<void>,
    ): Promise<void> {
      replayedService.add(`${name}.json`);
      pinObjectIds();
      setStepClock(name.replace(/^[^\d]*/, ''), RECORDED_AT);
      if (prepare) await prepare();

      const recorded = JSON.parse(
        readFileSync(path.join(RECORDINGS, `${name}.json`), 'utf8'),
      ) as { output: unknown };
      const out = await settled(run);
      expect(normalizeJson(out)).toEqual(
        normalizeJson(reviveRecorded(recorded.output)),
      );
    }

    async function httpStepWithSeed(
      name: string,
      req: RecordedRequest,
      seedFn: () => Promise<void>,
    ): Promise<void> {
      replayedHttp.add(`${name}.json`);
      pinObjectIds();
      setStepClock(name, RECORDED_AT);
      await seedFn();

      const recorded = JSON.parse(
        readFileSync(path.join(HTTP_RECORDINGS, `${name}.json`), 'utf8'),
      ) as { response: { status: number; body: unknown } };
      const agent = request(app.getHttpServer());
      const res =
        req.method === 'GET'
          ? await agent.get(req.path)
          : await agent.post(req.path).send((req.body ?? {}) as object);
      expect(res.status).toBe(recorded.response.status);
      expect(normalizeJson(res.body)).toEqual(
        normalizeJson(recorded.response.body),
      );
    }

    const call = (service: string, method: string, args: Row) => ({
      service,
      method,
      args,
    });

    it('01-load-overrides-empty', () =>
      step(
        '01-load-overrides-empty',
        call('RejectionReasonService', 'loadOverrides', {}),
        () => rejection.loadOverrides(),
      ));

    it('02-load-overrides-with-maps', () =>
      step(
        '02-load-overrides-with-maps',
        call('RejectionReasonService', 'loadOverrides', {}),
        () => rejection.loadOverrides(),
        () =>
          insertMaps([
            {
              note_key: 'weird partner wording',
              type: 'item_no_earn',
              mapped_by: 'admin-1',
              mapped_at: at(-10),
            },
            {
              note_key: 'invalid stored type',
              type: 'not_a_real_type',
              mapped_by: 'admin-1',
              mapped_at: at(-11),
            },
          ]),
      ));

    it('03-load-overrides-cached', () =>
      step(
        '03-load-overrides-cached',
        call('RejectionReasonService', 'loadOverrides', {}),
        async () => {
          const first = await rejection.loadOverrides();
          await insertMaps([
            {
              note_key: 'after cache hit',
              type: 'other',
              mapped_by: 'admin-1',
              mapped_at: at(0),
            },
          ]);
          const second = await rejection.loadOverrides();
          return { first, second };
        },
        () =>
          insertMaps([
            {
              note_key: 'cached note',
              type: 'other',
              mapped_by: 'admin-1',
              mapped_at: at(-1),
            },
          ]),
      ));

    it('04-stamp-known-note', () =>
      step(
        '04-stamp-known-note',
        call('RejectionReasonService', 'stampAndQueue', {
          status: 'rejected',
          note: 'Not match with advertiser report',
        }),
        async () => {
          const conversion: Row = {
            conversion_id: 7001,
            conversion_status: 'rejected',
            affiliate_remarks: 'Not match with advertiser report',
          };
          await rejection.stampAndQueue(conversion);
          return { rejection_reason_type: conversion.rejection_reason_type };
        },
      ));

    it('05-stamp-unmapped-queues', () =>
      step(
        '05-stamp-unmapped-queues',
        call('RejectionReasonService', 'stampAndQueue', {
          status: 'rejected',
          note: 'Brand-new partner wording',
        }),
        async () => {
          const conversion: Row = {
            conversion_id: 7002,
            conversion_status: 'rejected',
            affiliate_remarks: '  Brand-new partner wording  ',
          };
          await rejection.stampAndQueue(conversion, 'involve');
          return { rejection_reason_type: conversion.rejection_reason_type };
        },
      ));

    it('06-stamp-skips-open-order', () =>
      step(
        '06-stamp-skips-open-order',
        call('RejectionReasonService', 'stampAndQueue', { status: 'pending' }),
        async () => {
          const conversion: Row = {
            conversion_status: 'pending',
            affiliate_remarks: 'Not match with advertiser report',
          };
          await rejection.stampAndQueue(conversion);
          return { keys: Object.keys(conversion).sort() };
        },
      ));

    it('07-stamp-override-load-fails', () =>
      step(
        '07-stamp-override-load-fails',
        call('RejectionReasonService', 'stampAndQueue', {
          status: 'cancelled',
        }),
        async () => {
          const spy = jest
            .spyOn(rejectionPort, 'loadMappingOverrideRows')
            .mockRejectedValueOnce(new Error('mongo down'));
          const svc = new RejectionReasonService(rejectionPort);
          const conversion: Row = {
            conversion_status: 'cancelled',
            affiliate_remarks: '',
          };
          await svc.stampAndQueue(conversion);
          spy.mockRestore();
          return { rejection_reason_type: conversion.rejection_reason_type };
        },
      ));

    it('08-stamp-queue-fails', () =>
      step(
        '08-stamp-queue-fails',
        call('RejectionReasonService', 'stampAndQueue', { status: 'rejected' }),
        async () => {
          const fail = jest
            .spyOn(rejectionPort, 'queueUnmapped')
            .mockRejectedValueOnce(new Error('write conflict'));
          const conversion: Row = {
            conversion_status: 'rejected',
            affiliate_remarks: 'Queue write refused',
          };
          await rejection.stampAndQueue(conversion);
          fail.mockRestore();
          return { rejection_reason_type: conversion.rejection_reason_type };
        },
      ));

    it('09-queue-closed-row-stays-closed', () =>
      step(
        '09-queue-closed-row-stays-closed',
        call('RejectionReasonService', 'queueUnmapped', { conversionId: 44 }),
        async () => {
          await rejection.queueUnmapped({
            noteKey: 'already mapped note',
            sampleNote: 'Already mapped note',
            source: 'involve',
            conversionId: 44,
          });
          const res = await pool.query(
            `SELECT open, sightings
             FROM "${schema}".unmapped_rejection_notes
             WHERE note_key = 'already mapped note'`,
          );
          const row = res.rows[0] as Row | undefined;
          return {
            open: row?.open,
            sightings: row?.sightings,
          };
        },
        () =>
          insertUnmapped([
            {
              _id: UNMAPPED_CLOSED,
              note_key: 'already mapped note',
              sample_note: 'Already mapped note',
              source: 'involve',
              sightings: 2,
              first_seen_at: at(-5),
              last_seen_at: at(-2),
              open: false,
              mapped_type: 'other',
              mapped_by: ADMIN_ID.toHexString(),
              mapped_at: at(-2),
              example_conversion_ids: [11, 22],
            },
          ]),
      ));

    it('10-queue-duplicate-sighting', () =>
      step(
        '10-queue-duplicate-sighting',
        call('RejectionReasonService', 'queueUnmapped', { conversionId: 55 }),
        async () => {
          await rejection.queueUnmapped({
            noteKey: 'repeat note',
            sampleNote: 'Repeat note',
            source: 'involve',
            conversionId: 55,
          });
          await rejection.queueUnmapped({
            noteKey: 'repeat note',
            sampleNote: 'Repeat note',
            source: 'involve',
            conversionId: 55,
          });
          const res = await pool.query(
            `SELECT sightings, example_conversion_ids
             FROM "${schema}".unmapped_rejection_notes
             WHERE note_key = 'repeat note'`,
          );
          const row = res.rows[0] as Row | undefined;
          return {
            sightings: row?.sightings,
            example_conversion_ids: (
              (row?.example_conversion_ids as unknown[]) ?? []
            ).map(Number),
          };
        },
      ));

    it('11-list-open', () =>
      step(
        '11-list-open',
        call('RejectionReasonService', 'listOpen', { limit: 10 }),
        () => rejection.listOpen(10),
        async () => {
          const openRows = Array.from({ length: 11 }, (_, i) => {
            const n = i + 1;
            const last = at(-n);
            const first = at(-(n + 10));
            return {
              _id: n === 1 ? UNMAPPED_OPEN : oid('b2', n),
              note_key: `open note ${n}`,
              sample_note: `Open note ${n}`,
              source: 'involve',
              sightings: n,
              first_seen_at: n === 2 ? at(-1) : first,
              last_seen_at: last,
              open: true,
              example_conversion_ids: [n],
            };
          });
          await insertUnmapped([...openRows].reverse());
          await insertUnmapped([
            {
              _id: oid('b2', 20),
              note_key: 'closed decoy',
              sample_note: 'Closed decoy',
              source: 'involve',
              sightings: 1,
              first_seen_at: at(-1),
              last_seen_at: at(0),
              open: false,
              example_conversion_ids: [],
            },
          ]);
        },
      ));

    it('12-list-mapped', () =>
      step(
        '12-list-mapped',
        call('RejectionReasonService', 'listMapped', { limit: 50 }),
        () => rejection.listMapped(50),
        async () => {
          const mappedRows = Array.from({ length: 51 }, (_, i) => ({
            note_key: `mapped note ${i + 1}`,
            type: i % 2 === 0 ? 'item_no_earn' : 'other',
            mapped_by: `admin-${i}`,
            mapped_at: at(-(i + 1)),
          }));
          await insertMaps([...mappedRows].reverse());
          await insertMaps([
            {
              note_key: 'invalid type decoy',
              type: 'not_a_real_type',
              mapped_by: 'admin-bad',
              mapped_at: at(0),
            },
          ]);
          await insertUnmapped([
            {
              note_key: 'mapped note 1',
              sample_note: 'Closed most sightings',
              source: 'accesstrade',
              sightings: 9,
              first_seen_at: at(-9),
              last_seen_at: at(-4),
              open: false,
              example_conversion_ids: [12],
            },
          ]);
        },
      ));

    it('13-map-note-upsert', () =>
      step(
        '13-map-note-upsert',
        call('RejectionReasonService', 'mapNote', {
          note: '  Weird partner wording ',
          type: 'item_no_earn',
          actorId: ADMIN_ID.toHexString(),
        }),
        () =>
          rejection.mapNote({
            note: '  Weird partner wording ',
            type: 'item_no_earn',
            actorId: ADMIN_ID.toHexString(),
          }),
        async () => {
          await insertMaps([
            {
              note_key: 'weird partner wording',
              type: 'other',
              mapped_by: 'admin-0',
              mapped_at: at(-50),
            },
          ]);
          await insertUnmapped([
            {
              note_key: 'weird partner wording',
              sample_note: 'Weird partner wording',
              source: 'involve',
              open: true,
              sightings: 1,
              first_seen_at: at(-1),
              last_seen_at: at(-1),
              example_conversion_ids: [],
            },
          ]);
        },
      ));

    it('14-map-note-invalid', () =>
      step(
        '14-map-note-invalid',
        call('RejectionReasonService', 'mapNote', {
          note: '   ',
          type: 'other',
        }),
        () =>
          rejection
            .mapNote({ note: '   ', type: 'other', actorId: 'admin' })
            .then(() => ({ ok: true }))
            .catch((error) => ({
              error: error instanceof RejectionNoteMapError ? error.code : null,
            })),
      ));

    async function seedSweepFilterDecoys(): Promise<void> {
      await insertReservations([
        reservation(oid('c1', 90), MEMBER, { status: 'reserved' }),
        reservation(oid('c1', 91), MEMBER, { status: 'pre_mint_failed' }),
        reservation(oid('c1', 92), MEMBER, {
          status: 'committed',
          expires_at: at(-1),
        }),
        reservation(oid('c1', 93), MEMBER, {
          status: 'committed',
          expires_at: at(10),
        }),
        reservation(oid('c1', 94), OTHER, {
          offer_id: 5116,
          merchant_id: 77,
        }),
      ]);
      await insertOffers([
        {
          offer_id: 5116,
          merchant_id: 77,
          source: 'involve',
          provider_offer_id: 5116,
          provider_merchant_id: 77,
        },
        {
          offer_id: 8001,
          merchant_id: 1,
          source: 'optimise',
          provider_offer_id: 1,
          provider_merchant_id: 1,
        },
        {
          offer_id: 8002,
          merchant_id: 1,
          source: 'accesstrade',
          provider_offer_id: 2,
          provider_merchant_id: 2,
        },
        {
          offer_id: 8003,
          merchant_id: 1,
          source: null,
          provider_offer_id: 3,
          provider_merchant_id: 3,
        },
      ]);
      await insertConversions([
        {
          user_id: MEMBER,
          offer_id: 5116,
          merchant_id: 77,
          source: 'impact',
          conversion_status: 'pending',
          datetime_conversion: at(-80),
        },
        {
          user_id: MEMBER,
          offer_id: 5116,
          merchant_id: 77,
          source: 'involve',
          conversion_status: 'approved',
          datetime_conversion: at(-80),
        },
      ]);
    }

    it('15-sweep-apply-extends', () =>
      step(
        '15-sweep-apply-extends',
        call('MintLedgerRetentionService', 'sweep', { apply: true }),
        () => retention.sweep({ apply: true, now: RECORDED_AT }),
        async () => {
          await seedLiveUsers();
          await seedSweepFilterDecoys();
          await insertReservations([reservation(RES_EXTEND, MEMBER)]);
          await insertConversions([
            {
              user_id: MEMBER,
              offer_id: 5116,
              merchant_id: 77,
              source: 'involve',
              conversion_status: 'pending',
              datetime_conversion: at(-80),
            },
          ]);
        },
      ));

    it('16-sweep-dry-run', () =>
      step(
        '16-sweep-dry-run',
        call('MintLedgerRetentionService', 'sweep', { apply: false }),
        () => retention.sweep({ apply: false, now: RECORDED_AT }),
        async () => {
          await seedLiveUsers();
          await insertReservations([
            reservation(RES_EXTEND, MEMBER, {
              offer_id: 5116,
              expires_at: at(1),
            }),
          ]);
          await insertConversions([
            {
              user_id: MEMBER,
              offer_id: 5116,
              source: 'involve',
              conversion_status: 'pending',
              datetime_conversion: at(-80),
            },
          ]);
        },
      ));

    it('17-sweep-unchanged', () =>
      step(
        '17-sweep-unchanged',
        call('MintLedgerRetentionService', 'sweep', { apply: true }),
        () => retention.sweep({ apply: true, now: RECORDED_AT }),
        async () => {
          await seedLiveUsers();
          await insertReservations([reservation(RES_UNCHANGED, MEMBER)]);
        },
      ));

    it('18-sweep-skipped-erased-member', () =>
      step(
        '18-sweep-skipped-erased-member',
        call('MintLedgerRetentionService', 'sweep', { apply: true }),
        () => retention.sweep({ apply: true, now: RECORDED_AT }),
        async () => {
          await seedLiveUsers();
          await insertReservations([
            reservation(RES_SKIP_ERASE, ERASED, {
              offer_id: 5116,
              expires_at: at(1),
            }),
          ]);
          await insertConversions([
            {
              user_id: ERASED,
              offer_id: 5116,
              source: 'involve',
              conversion_status: 'pending',
              datetime_conversion: at(-80),
            },
          ]);
        },
      ));

    it('19-sweep-skipped-deletion-member', () =>
      step(
        '19-sweep-skipped-deletion-member',
        call('MintLedgerRetentionService', 'sweep', { apply: true }),
        () => retention.sweep({ apply: true, now: RECORDED_AT }),
        async () => {
          await seedLiveUsers();
          await insertReservations([
            reservation(RES_SKIP_DELETE, DELETING, {
              offer_id: 5116,
              expires_at: at(1),
            }),
          ]);
        },
      ));

    it('20-sweep-truncated-max-rows', () =>
      step(
        '20-sweep-truncated-max-rows',
        call('MintLedgerRetentionService', 'sweep', {
          apply: true,
          maxRows: 2,
        }),
        () =>
          retention.sweep({
            apply: true,
            now: RECORDED_AT,
            maxRows: 2,
          }),
        async () => {
          await seedLiveUsers();
          await insertReservations([
            reservation(RES_TRUNC_A, MEMBER, { expires_at: at(3) }),
            reservation(RES_TRUNC_B, MEMBER, { expires_at: at(2) }),
            reservation(RES_TRUNC_C, MEMBER, { expires_at: at(1) }),
          ]);
          await insertConversions([
            {
              user_id: MEMBER,
              offer_id: 5116,
              source: 'involve',
              conversion_status: 'pending',
              datetime_conversion: at(-80),
            },
          ]);
        },
      ));

    it('21-sweep-optimise-network-excluded', () =>
      step(
        '21-sweep-optimise-network-excluded',
        call('MintLedgerRetentionService', 'sweep', { apply: true }),
        () => retention.sweep({ apply: true, now: RECORDED_AT }),
        async () => {
          await seedLiveUsers();
          await insertReservations([
            reservation(oid('c1', 10), MEMBER, {
              source: 'optimise',
              offer_id: 8001,
              merchant_id: 1,
            }),
          ]);
        },
      ));

    it('22-sweep-relinked-offer', () =>
      step(
        '22-sweep-relinked-offer',
        call('MintLedgerRetentionService', 'sweep', { apply: true }),
        () => retention.sweep({ apply: true, now: RECORDED_AT }),
        async () => {
          await seedLiveUsers();
          await insertOffers([
            {
              offer_id: 9001,
              merchant_id: 1001,
              source: 'involve',
              provider_offer_id: 501,
              provider_merchant_id: 777,
            },
            {
              offer_id: 9003,
              merchant_id: 1003,
              source: 'involve',
              provider_offer_id: 503,
              provider_merchant_id: 779,
            },
          ]);
          await insertReservations([
            reservation(RES_RELINK, MEMBER, { offer_id: 9001 }),
            reservation(oid('c1', 10), MEMBER, { offer_id: 9003 }),
          ]);
          await insertConversions([
            {
              user_id: MEMBER,
              offer_id: 501,
              merchant_id: 777,
              source: 'involve',
              conversion_status: 'pending',
              datetime_conversion: at(-80),
            },
            {
              user_id: MEMBER,
              offer_id: 779,
              merchant_id: 779,
              source: 'involve',
              conversion_status: 'pending',
              datetime_conversion: at(-80),
            },
          ]);
        },
      ));

    it('23-quota-snapshot-empty', () =>
      step(
        '23-quota-snapshot-empty',
        call('InvolveMintQuotaService', 'snapshot', {}),
        () => quota.snapshot(),
      ));

    it('24-quota-assert-allows', () =>
      step(
        '24-quota-assert-allows',
        call('InvolveMintQuotaService', 'assertAllows', {
          userId: QUOTA_USER.toHexString(),
          merchantId: 42,
        }),
        async () => {
          await quota.assertAllows(QUOTA_USER.toHexString(), 42);
          return { ok: true };
        },
        () =>
          insertDeeplinks([
            {
              user_id: QUOTA_USER,
              merchant_id: 1,
              source: 'involve',
              createdAt: at(-5),
            },
            {
              user_id: OTHER,
              merchant_id: 90,
              source: 'involve',
              createdAt: at(-5),
            },
            {
              user_id: QUOTA_USER,
              merchant_id: 99,
              source: XTRA_CLICK_SOURCE,
              createdAt: at(-5),
            },
          ]),
      ));

    it('25-quota-assert-rationed', () =>
      step(
        '25-quota-assert-rationed',
        call('InvolveMintQuotaService', 'assertAllows', {
          userId: QUOTA_USER.toHexString(),
          merchantId: 99,
        }),
        async () => {
          process.env.INVOLVE_MINT_QUOTA_CAP = '10';
          process.env.INVOLVE_MINT_QUOTA_HIGH_WATER_PCT = '80';
          try {
            await quota.assertAllows(QUOTA_USER.toHexString(), 99);
            return { ok: true };
          } catch (error) {
            const response = (error as { response?: Row }).response;
            return { code: response?.code ?? null };
          }
        },
        () =>
          insertDeeplinks([
            ...Array.from({ length: 9 }, (_, i) => ({
              user_id: QUOTA_USER,
              merchant_id: i + 1,
              source: 'involve',
              createdAt: at(-2),
            })),
            {
              user_id: OTHER,
              merchant_id: 50,
              source: 'involve',
              createdAt: at(-2),
            },
            {
              user_id: QUOTA_USER,
              merchant_id: 77,
              source: XTRA_CLICK_SOURCE,
              createdAt: at(-2),
            },
          ]),
      ));

    it('26-map-note-first-insert', () =>
      step(
        '26-map-note-first-insert',
        call('RejectionReasonService', 'mapNote', {
          note: 'First mapping ever',
          type: 'other',
        }),
        () =>
          rejection.mapNote({
            note: 'First mapping ever',
            type: 'other',
            actorId: ADMIN_ID.toHexString(),
          }),
        () =>
          insertUnmapped([
            {
              note_key: 'first mapping ever',
              sample_note: 'First mapping ever',
              source: 'involve',
              open: true,
              sightings: 1,
              first_seen_at: at(-1),
              last_seen_at: at(-1),
              example_conversion_ids: [77],
            },
          ]),
      ));

    it('27-queue-unmapped-no-conversion-id', () =>
      step(
        '27-queue-unmapped-no-conversion-id',
        call('RejectionReasonService', 'queueUnmapped', { conversionId: null }),
        async () => {
          await rejection.queueUnmapped({
            noteKey: 'no id note',
            sampleNote: 'No conversion id',
            source: 'involve',
            conversionId: undefined,
          });
          const res = await pool.query(
            `SELECT sightings, example_conversion_ids FROM "${schema}".unmapped_rejection_notes WHERE note_key = 'no id note'`,
          );
          const row = res.rows[0] as Row | undefined;
          return {
            sightings: row?.sightings,
            example_conversion_ids: (
              (row?.example_conversion_ids as unknown[]) ?? []
            ).map(Number),
          };
        },
      ));

    it('28-list-open-limit-zero', () =>
      step(
        '28-list-open-limit-zero',
        call('RejectionReasonService', 'listOpen', { limit: 0 }),
        () => rejection.listOpen(0),
        () =>
          insertUnmapped([
            {
              note_key: 'only open',
              sample_note: 'Only open',
              source: 'involve',
              sightings: 1,
              first_seen_at: at(-2),
              last_seen_at: at(-1),
              open: true,
              example_conversion_ids: [1],
            },
            {
              note_key: 'second open',
              sample_note: 'Second open',
              source: 'involve',
              sightings: 1,
              first_seen_at: at(-3),
              last_seen_at: at(-2),
              open: true,
              example_conversion_ids: [2],
            },
            {
              note_key: 'closed only',
              sample_note: 'Closed only',
              source: 'involve',
              sightings: 1,
              first_seen_at: at(-2),
              last_seen_at: at(-1),
              open: false,
              example_conversion_ids: [],
            },
          ]),
      ));

    it('29-list-open-limit-above-max', () =>
      step(
        '29-list-open-limit-above-max',
        call('RejectionReasonService', 'listOpen', { limit: 501 }),
        async () => {
          const listed = await rejection.listOpen(501);
          return { count: listed.length, first: listed[0]?.note_key };
        },
        () =>
          insertUnmapped(
            Array.from({ length: 501 }, (_, i) => ({
              note_key: `max open ${i}`,
              sample_note: `Max open ${i}`,
              source: 'involve',
              sightings: 1,
              first_seen_at: at(-(501 - i)),
              last_seen_at: at(-(500 - i)),
              open: true,
              example_conversion_ids: [i],
            })),
          ),
      ));

    it('30-list-mapped-limit-above-max', () =>
      step(
        '30-list-mapped-limit-above-max',
        call('RejectionReasonService', 'listMapped', { limit: 501 }),
        async () => {
          const listed = await rejection.listMapped(501);
          return { count: listed.length, first: listed[0]?.note_key };
        },
        () =>
          insertMaps(
            Array.from({ length: 501 }, (_, i) => ({
              note_key: `max mapped ${i}`,
              type: 'other',
              mapped_by: 'admin',
              mapped_at: at(-(501 - i)),
            })),
          ),
      ));

    it('31-quota-assert-held-brand', () =>
      step(
        '31-quota-assert-held-brand',
        call('InvolveMintQuotaService', 'assertAllows', {
          userId: QUOTA_USER.toHexString(),
          merchantId: 42,
        }),
        async () => {
          process.env.INVOLVE_MINT_QUOTA_CAP = '10';
          process.env.INVOLVE_MINT_QUOTA_HIGH_WATER_PCT = '80';
          await quota.assertAllows(QUOTA_USER.toHexString(), 42);
          return { ok: true };
        },
        () =>
          insertDeeplinks([
            ...[40, 41, 42, 43].map((merchantId) => ({
              user_id: QUOTA_USER,
              merchant_id: merchantId,
              source: 'involve',
              createdAt: at(-2),
            })),
            {
              user_id: QUOTA_USER,
              merchant_id: 99,
              source: XTRA_CLICK_SOURCE,
              createdAt: at(-40),
            },
            ...[50, 51, 52, 53, 54].map((merchantId) => ({
              user_id: OTHER,
              merchant_id: merchantId,
              source: 'involve',
              createdAt: at(-2),
            })),
          ]),
      ));

    it('32-sweep-confirmed-unchanged', () =>
      step(
        '32-sweep-confirmed-unchanged',
        call('MintLedgerRetentionService', 'sweep', { apply: true }),
        () => retention.sweep({ apply: true, now: RECORDED_AT }),
        async () => {
          await seedLiveUsers();
          await insertReservations([
            reservation(RES_UNCHANGED, MEMBER, { expires_at: at(1) }),
          ]);
          await insertConversions([
            {
              user_id: MEMBER,
              offer_id: 5116,
              merchant_id: 77,
              source: 'involve',
              conversion_status: 'approved',
              datetime_conversion: at(-35),
              lifecycle_occurred_at: at(-35),
            },
          ]);
        },
      ));

    it('33-load-overrides-cache-expires', () =>
      step(
        '33-load-overrides-cache-expires',
        call('RejectionReasonService', 'loadOverrides', {}),
        async () => {
          await insertMaps([
            {
              note_key: 'before ttl',
              type: 'other',
              mapped_by: 'admin-1',
              mapped_at: at(-2),
            },
          ]);
          await rejection.loadOverrides();
          jest.advanceTimersByTime(61_000);
          await insertMaps([
            {
              note_key: 'after ttl',
              type: 'cancelled_or_returned',
              mapped_by: 'admin-2',
              mapped_at: at(-1),
            },
          ]);
          return rejection.loadOverrides();
        },
      ));

    it('34-stamp-default-source-involve', () =>
      step(
        '34-stamp-default-source-involve',
        call('RejectionReasonService', 'stampAndQueue', {
          status: 'rejected',
          note: 'Default source path',
        }),
        async () => {
          const conversion: Row = {
            conversion_id: 7010,
            conversion_status: 'rejected',
            affiliate_remarks: 'Default source path',
          };
          await rejection.stampAndQueue(conversion);
          const res = await pool.query(
            `SELECT source FROM "${schema}".unmapped_rejection_notes WHERE note_key = 'default source path'`,
          );
          return { source: (res.rows[0] as Row | undefined)?.source ?? null };
        },
      ));

    it('35-quota-assert-cap-zero', () =>
      step(
        '35-quota-assert-cap-zero',
        call('InvolveMintQuotaService', 'assertAllows', {
          userId: QUOTA_USER.toHexString(),
          merchantId: 501,
        }),
        async () => {
          process.env.INVOLVE_MINT_QUOTA_CAP = '0';
          await quota.assertAllows(QUOTA_USER.toHexString(), 501);
          return { ok: true };
        },
        () =>
          insertDeeplinks([
            {
              user_id: QUOTA_USER,
              merchant_id: 1,
              source: 'involve',
              createdAt: at(-1),
            },
          ]),
      ));

    it('36-quota-snapshot-rationing', () =>
      step(
        '36-quota-snapshot-rationing',
        call('InvolveMintQuotaService', 'snapshot', {}),
        async () => {
          process.env.INVOLVE_MINT_QUOTA_CAP = '100';
          process.env.INVOLVE_MINT_QUOTA_HIGH_WATER_PCT = '85';
          const snap = await quota.snapshot();
          return {
            rationing: snap.rationing,
            used: snap.used,
            cap: snap.cap,
          };
        },
        () =>
          insertDeeplinks(
            Array.from({ length: 85 }, (_, i) => ({
              user_id: i % 2 === 0 ? QUOTA_USER : OTHER,
              merchant_id: 1000 + i,
              source: 'involve',
              createdAt: at(-2),
            })),
          ),
      ));

    it('37-quota-assert-rationed-message', () =>
      step(
        '37-quota-assert-rationed-message',
        call('InvolveMintQuotaService', 'assertAllows', {
          userId: QUOTA_USER.toHexString(),
          merchantId: 88,
        }),
        async () => {
          process.env.INVOLVE_MINT_QUOTA_CAP = '10';
          process.env.INVOLVE_MINT_QUOTA_HIGH_WATER_PCT = '80';
          try {
            await quota.assertAllows(QUOTA_USER.toHexString(), 88);
            return { ok: true };
          } catch (error) {
            const response = (error as { response?: Row }).response;
            return {
              code: response?.code ?? null,
              message: response?.message ?? null,
            };
          }
        },
        () =>
          insertDeeplinks(
            Array.from({ length: 9 }, (_, i) => ({
              user_id: QUOTA_USER,
              merchant_id: i + 1,
              source: 'involve',
              createdAt: at(-2),
            })),
          ),
      ));

    it('38-sweep-direct-first-own-mint', () =>
      step(
        '38-sweep-direct-first-own-mint',
        call('MintLedgerRetentionService', 'sweep', { apply: true }),
        () => retention.sweep({ apply: true, now: RECORDED_AT }),
        async () => {
          await seedLiveUsers();
          await insertOffers([
            {
              offer_id: 9001,
              merchant_id: 1001,
              source: 'involve',
              provider_offer_id: 501,
              provider_merchant_id: 777,
            },
          ]);
          await insertReservations([
            reservation(RES_RELINK, MEMBER, { offer_id: 9001 }),
            reservation(RES_OWN_PROVIDER, MEMBER, {
              offer_id: 501,
              merchant_id: 777,
              created_at: at(-95),
              expires_at: at(40),
            }),
          ]);
          await insertConversions([
            {
              user_id: MEMBER,
              offer_id: 501,
              merchant_id: 777,
              source: 'involve',
              conversion_status: 'pending',
              datetime_conversion: at(-80),
            },
          ]);
        },
      ));

    it('39-stamp-optimise-code-and-raw', () =>
      step(
        '39-stamp-optimise-code-and-raw',
        call('RejectionReasonService', 'stampAndQueue', {
          source: 'optimise',
          status: 'rejected',
          rejectionCode: 204,
        }),
        async () => {
          const conversion: Row = {
            conversion_id: 7011,
            conversion_status: 'rejected',
            affiliate_remarks: 'Opaque optimise note',
            raw: { rejectionCode: 204 },
          };
          await rejection.stampAndQueue(conversion, 'optimise');
          return { rejection_reason_type: conversion.rejection_reason_type };
        },
      ));

    it('40-stamp-accesstrade-status-word', () =>
      step(
        '40-stamp-accesstrade-status-word',
        call('RejectionReasonService', 'stampAndQueue', {
          source: 'accesstrade',
          status: 'rejected',
          rawStatus: 'cancel',
        }),
        async () => {
          const conversion: Row = {
            conversion_id: 7012,
            conversion_status: 'rejected',
            affiliate_remarks: '',
            raw: { status: 'cancel' },
          };
          await rejection.stampAndQueue(conversion, 'accesstrade');
          return { rejection_reason_type: conversion.rejection_reason_type };
        },
      ));

    it('41-stamp-optimise-queues-source', () =>
      step(
        '41-stamp-optimise-queues-source',
        call('RejectionReasonService', 'stampAndQueue', {
          source: 'optimise',
          status: 'rejected',
          note: 'Unmapped optimise remark',
        }),
        async () => {
          const conversion: Row = {
            conversion_id: 7013,
            conversion_status: 'rejected',
            affiliate_remarks: 'Unmapped optimise remark',
            raw: { rejectionCode: 999 },
          };
          await rejection.stampAndQueue(conversion, 'optimise');
          const res = await pool.query(
            `SELECT source FROM "${schema}".unmapped_rejection_notes WHERE note_key = 'unmapped optimise remark'`,
          );
          return {
            rejection_reason_type: conversion.rejection_reason_type,
            source: (res.rows[0] as Row | undefined)?.source ?? null,
          };
        },
      ));

    it('42-queue-unmapped-long-sample-note', () =>
      step(
        '42-queue-unmapped-long-sample-note',
        call('RejectionReasonService', 'queueUnmapped', {
          noteKey: 'long note key',
          sampleNoteLength: 520,
        }),
        async () => {
          await rejection.queueUnmapped({
            noteKey: 'long note key',
            sampleNote: 'A'.repeat(520),
            source: 'involve',
            conversionId: 7020,
          });
          const res = await pool.query(
            `SELECT sample_note FROM "${schema}".unmapped_rejection_notes WHERE note_key = 'long note key'`,
          );
          const row = res.rows[0] as Row | undefined;
          return { length: String(row?.sample_note ?? '').length };
        },
      ));

    it('43-queue-unmapped-empty-sample-fallback', () =>
      step(
        '43-queue-unmapped-empty-sample-fallback',
        call('RejectionReasonService', 'queueUnmapped', {
          noteKey: 'empty sample note',
          sampleNote: '',
        }),
        async () => {
          await rejection.queueUnmapped({
            noteKey: 'empty sample note',
            sampleNote: '',
            source: 'involve',
            conversionId: 7021,
          });
          const res = await pool.query(
            `SELECT sample_note FROM "${schema}".unmapped_rejection_notes WHERE note_key = 'empty sample note'`,
          );
          return {
            sample_note: (res.rows[0] as Row | undefined)?.sample_note ?? null,
          };
        },
      ));

    it('44-queue-unmapped-zero-conversion-id', () =>
      step(
        '44-queue-unmapped-zero-conversion-id',
        call('RejectionReasonService', 'queueUnmapped', {
          noteKey: 'zero id note',
          conversionId: 0,
        }),
        async () => {
          await rejection.queueUnmapped({
            noteKey: 'zero id note',
            sampleNote: 'Zero id note',
            source: 'involve',
            conversionId: 0,
          });
          const res = await pool.query(
            `SELECT sightings, example_conversion_ids FROM "${schema}".unmapped_rejection_notes WHERE note_key = 'zero id note'`,
          );
          const row = res.rows[0] as Row | undefined;
          return {
            sightings: row?.sightings,
            example_conversion_ids: (
              (row?.example_conversion_ids as unknown[]) ?? []
            ).map(Number),
          };
        },
      ));

    it('45-queue-unmapped-example-ids-slice', () =>
      step(
        '45-queue-unmapped-example-ids-slice',
        call('RejectionReasonService', 'queueUnmapped', {
          noteKey: 'slice note',
          conversionId: 106,
        }),
        async () => {
          await rejection.queueUnmapped({
            noteKey: 'slice note',
            sampleNote: 'Slice note',
            source: 'involve',
            conversionId: 106,
          });
          const res = await pool.query(
            `SELECT sightings, example_conversion_ids FROM "${schema}".unmapped_rejection_notes WHERE note_key = 'slice note'`,
          );
          const row = res.rows[0] as Row | undefined;
          return {
            sightings: row?.sightings,
            example_conversion_ids: (
              (row?.example_conversion_ids as unknown[]) ?? []
            ).map(Number),
          };
        },
        () =>
          insertUnmapped([
            {
              note_key: 'slice note',
              sample_note: 'Slice note',
              source: 'involve',
              sightings: 5,
              first_seen_at: at(-5),
              last_seen_at: at(-1),
              open: true,
              example_conversion_ids: [101, 102, 103, 104, 105],
            },
          ]),
      ));

    it('46-list-open-default-limit', () =>
      step(
        '46-list-open-default-limit',
        call('RejectionReasonService', 'listOpen', {}),
        async () => {
          const listed = await rejection.listOpen();
          return { count: listed.length, first: listed[0]?.note_key };
        },
        () =>
          insertUnmapped(
            Array.from({ length: 101 }, (_, i) => ({
              note_key: `default open ${i}`,
              sample_note: `Default open ${i}`,
              source: 'involve',
              sightings: 1,
              first_seen_at: at(-(101 - i)),
              last_seen_at: at(-(101 - i)),
              open: true,
              example_conversion_ids: [i + 1],
            })),
          ),
      ));

    it('47-list-mapped-empty', () =>
      step(
        '47-list-mapped-empty',
        call('RejectionReasonService', 'listMapped', {}),
        () => rejection.listMapped(),
        () =>
          insertUnmapped([
            {
              note_key: 'closed orphan',
              sample_note: 'Closed orphan',
              source: 'involve',
              sightings: 2,
              first_seen_at: at(-3),
              last_seen_at: at(-1),
              open: false,
              example_conversion_ids: [1],
            },
          ]),
      ));

    it('48-map-note-clears-override-cache', () =>
      step(
        '48-map-note-clears-override-cache',
        call('RejectionReasonService', 'mapNote', {
          note: 'Cache clear note',
          type: 'item_no_earn',
        }),
        async () => {
          const before = await rejection.loadOverrides();
          await rejection.mapNote({
            note: 'Cache clear note',
            type: 'item_no_earn',
            actorId: ADMIN_ID.toHexString(),
          });
          const after = await rejection.loadOverrides();
          return { before, after };
        },
        () =>
          insertMaps([
            {
              note_key: 'cache clear note',
              type: 'other',
              mapped_by: 'admin-1',
              mapped_at: at(-2),
            },
          ]),
      ));

    it('49-map-note-type-invalid', () =>
      step(
        '49-map-note-type-invalid',
        call('RejectionReasonService', 'mapNote', {
          note: 'Valid note',
          type: 'bogus_type',
        }),
        () =>
          rejection
            .mapNote({
              note: 'Valid note',
              type: 'bogus_type' as never,
              actorId: ADMIN_ID.toHexString(),
            })
            .then(() => ({ ok: true }))
            .catch((error) => ({
              error: error instanceof RejectionNoteMapError ? error.code : null,
            })),
      ));

    it('50-sweep-confirmed-rejected-lifecycle', () =>
      step(
        '50-sweep-confirmed-rejected-lifecycle',
        call('MintLedgerRetentionService', 'sweep', { apply: true }),
        () => retention.sweep({ apply: true, now: RECORDED_AT }),
        async () => {
          await seedLiveUsers();
          await insertReservations([
            reservation(oid('c1', 11), MEMBER, {
              offer_id: 5116,
              expires_at: at(1),
            }),
            reservation(oid('c1', 12), OTHER, {
              offer_id: 5117,
              expires_at: at(1),
            }),
            reservation(oid('c1', 13), MEMBER, {
              offer_id: 5118,
              expires_at: at(1),
            }),
            reservation(oid('c1', 14), OTHER, {
              offer_id: 5119,
              created_at: at(-725),
              expires_at: at(1),
            }),
          ]);
          await insertConversions([
            {
              user_id: MEMBER,
              offer_id: 5116,
              merchant_id: 77,
              source: 'involve',
              conversion_status: 'approved',
              datetime_conversion: at(-20),
              lifecycle_occurred_at: at(-5),
            },
            {
              user_id: OTHER,
              offer_id: 5117,
              merchant_id: 77,
              source: 'involve',
              conversion_status: 'rejected',
              datetime_conversion: at(-60),
              lifecycle_occurred_at: at(-10),
            },
            {
              user_id: MEMBER,
              offer_id: 5118,
              merchant_id: 77,
              source: 'involve',
              conversion_status: 'approved',
              datetime_conversion: at(-20),
              updatedAt: at(-5),
            },
            {
              user_id: OTHER,
              offer_id: 5119,
              merchant_id: 77,
              source: 'involve',
              conversion_status: 'rejected',
              datetime_conversion: at(-10),
            },
          ]);
        },
      ));

    it('51-sweep-other-networks-excluded', () =>
      step(
        '51-sweep-other-networks-excluded',
        call('MintLedgerRetentionService', 'sweep', { apply: true }),
        () => retention.sweep({ apply: true, now: RECORDED_AT }),
        async () => {
          await seedLiveUsers();
          await insertReservations([
            reservation(oid('c1', 15), MEMBER, {
              offer_id: 5116,
              expires_at: at(1),
            }),
            reservation(oid('c1', 16), OTHER, {
              offer_id: 5116,
              expires_at: at(1),
            }),
          ]);
          await insertConversions([
            {
              user_id: MEMBER,
              offer_id: 5116,
              merchant_id: 77,
              source: 'accesstrade',
              conversion_status: 'pending',
              datetime_conversion: at(-80),
            },
            {
              user_id: OTHER,
              offer_id: 5116,
              merchant_id: 77,
              source: 'impact',
              conversion_status: 'pending',
              datetime_conversion: at(-80),
            },
          ]);
        },
      ));

    it('52-sweep-offer-source-filter', () =>
      step(
        '52-sweep-offer-source-filter',
        call('MintLedgerRetentionService', 'sweep', { apply: true }),
        () => retention.sweep({ apply: true, now: RECORDED_AT }),
        async () => {
          await seedLiveUsers();
          await insertOffers([
            {
              offer_id: 8001,
              merchant_id: 1,
              source: 'optimise',
              provider_offer_id: 8501,
              provider_merchant_id: 8502,
            },
            {
              offer_id: 8003,
              merchant_id: 3,
              source: null,
              provider_offer_id: 8503,
              provider_merchant_id: 8504,
            },
          ]);
          await insertReservations([
            reservation(oid('c1', 17), MEMBER, {
              offer_id: 8001,
              expires_at: at(1),
            }),
            reservation(oid('c1', 18), OTHER, {
              offer_id: 8003,
              expires_at: at(1),
            }),
          ]);
          await insertConversions([
            {
              user_id: MEMBER,
              offer_id: 8501,
              merchant_id: 8502,
              source: 'involve',
              conversion_status: 'pending',
              datetime_conversion: at(-80),
            },
            {
              user_id: OTHER,
              offer_id: 8503,
              merchant_id: 8504,
              source: 'involve',
              conversion_status: 'pending',
              datetime_conversion: at(-80),
            },
          ]);
        },
      ));

    it('53-sweep-in-memory-order-guards', () =>
      step(
        '53-sweep-in-memory-order-guards',
        call('MintLedgerRetentionService', 'sweep', { apply: true }),
        () => retention.sweep({ apply: true, now: RECORDED_AT }),
        async () => {
          await seedLiveUsers();
          await insertReservations([
            reservation(oid('c1', 19), MEMBER, {
              offer_id: 5116,
              expires_at: at(1),
            }),
            reservation(oid('c1', 20), MEMBER, {
              offer_id: 5117,
              expires_at: at(1),
            }),
            reservation(oid('c1', 21), MEMBER, {
              offer_id: 5118,
              created_at: at(-10),
              expires_at: at(1),
            }),
          ]);
          await insertConversions([
            {
              user_id: MEMBER,
              offer_id: 5116,
              merchant_id: 77,
              source: 'involve',
              conversion_status: 'pending',
              datetime_conversion: at(-80),
            },
            {
              user_id: MEMBER,
              offer_id: 5118,
              merchant_id: 77,
              source: 'involve',
              conversion_status: 'pending',
              datetime_conversion: at(-20),
            },
          ]);
        },
      ));

    it('54-sweep-direct-first-reserved-own-mint', () =>
      step(
        '54-sweep-direct-first-reserved-own-mint',
        call('MintLedgerRetentionService', 'sweep', { apply: true }),
        () => retention.sweep({ apply: true, now: RECORDED_AT }),
        async () => {
          await seedLiveUsers();
          await insertOffers([
            {
              offer_id: 9002,
              merchant_id: 1002,
              source: 'involve',
              provider_offer_id: 502,
              provider_merchant_id: 778,
            },
          ]);
          await insertReservations([
            reservation(oid('c1', 22), MEMBER, {
              offer_id: 9002,
              expires_at: at(1),
            }),
            reservation(oid('c1', 23), MEMBER, {
              status: 'reserved',
              offer_id: 502,
              merchant_id: 778,
              created_at: at(-95),
              expires_at: at(40),
            }),
          ]);
          await insertConversions([
            {
              user_id: MEMBER,
              offer_id: 502,
              merchant_id: 778,
              source: 'involve',
              conversion_status: 'pending',
              datetime_conversion: at(-80),
            },
          ]);
        },
      ));

    it('55-sweep-orders-cap-truncated', () =>
      step(
        '55-sweep-orders-cap-truncated',
        call('MintLedgerRetentionService', 'sweep', { apply: true }),
        () => retention.sweep({ apply: true, now: RECORDED_AT }),
        async () => {
          await seedLiveUsers();
          await insertReservations([
            reservation(RES_EXTEND, MEMBER, {
              offer_id: 5116,
              expires_at: at(1),
            }),
          ]);
          await insertConversions([
            {
              user_id: MEMBER,
              offer_id: 5116,
              merchant_id: 77,
              source: 'involve',
              conversion_status: 'pending',
              datetime_conversion: at(-80),
            },
            ...Array.from({ length: 20_000 }, () => ({
              user_id: MEMBER,
              offer_id: 5116,
              merchant_id: 77,
              source: 'involve',
              conversion_status: 'approved',
              datetime_conversion: at(-40),
            })),
          ]);
        },
      ));

    it('56-quota-assert-distinct-add-to-set', () =>
      step(
        '56-quota-assert-distinct-add-to-set',
        call('InvolveMintQuotaService', 'assertAllows', {
          userId: QUOTA_USER.toHexString(),
          merchantId: 42,
        }),
        async () => {
          process.env.INVOLVE_MINT_QUOTA_CAP = '10';
          process.env.INVOLVE_MINT_QUOTA_HIGH_WATER_PCT = '80';
          try {
            await quota.assertAllows(QUOTA_USER.toHexString(), 42);
            return { ok: true };
          } catch (error) {
            const response = (error as { response?: Row }).response;
            return { code: response?.code ?? null };
          }
        },
        () =>
          insertDeeplinks([
            ...[40, 40, 40, 41, 42, 43].map((merchantId) => ({
              user_id: QUOTA_USER,
              merchant_id: merchantId,
              source: 'involve',
              createdAt: at(-2),
            })),
            ...[50, 51, 52].map((merchantId) => ({
              user_id: OTHER,
              merchant_id: merchantId,
              source: 'involve',
              createdAt: at(-2),
            })),
            ...[53, 54].map((merchantId) => ({
              user_id: OTHER,
              merchant_id: merchantId,
              source: 'involve',
              createdAt: at(-40),
            })),
          ]),
      ));

    it('57-quota-assert-new-brand-tier-edge', () =>
      step(
        '57-quota-assert-new-brand-tier-edge',
        call('InvolveMintQuotaService', 'assertAllows', {
          userId: QUOTA_USER.toHexString(),
          merchantId: 99,
        }),
        async () => {
          process.env.INVOLVE_MINT_QUOTA_CAP = '10';
          process.env.INVOLVE_MINT_QUOTA_HIGH_WATER_PCT = '80';
          try {
            await quota.assertAllows(QUOTA_USER.toHexString(), 99);
            return { ok: true };
          } catch (error) {
            const response = (error as { response?: Row }).response;
            return { code: response?.code ?? null };
          }
        },
        () =>
          insertDeeplinks([
            ...[40, 41, 42, 43].map((merchantId) => ({
              user_id: QUOTA_USER,
              merchant_id: merchantId,
              source: 'involve',
              createdAt: at(-2),
            })),
            ...[50, 51, 52, 53, 54].map((merchantId) => ({
              user_id: OTHER,
              merchant_id: merchantId,
              source: 'involve',
              createdAt: at(-2),
            })),
          ]),
      ));

    async function seedAdminData(): Promise<void> {
      await wipe();
      await insertUnmapped([
        {
          note_key: 'admin open note',
          sample_note: 'Admin open note',
          source: 'involve',
          sightings: 2,
          first_seen_at: at(-10),
          last_seen_at: at(-1),
          open: true,
          example_conversion_ids: [42],
        },
      ]);
      await insertMaps([
        {
          note_key: 'admin mapped note',
          type: 'shop_cant_find',
          mapped_by: ADMIN_ID.toHexString(),
          mapped_at: at(-2),
        },
      ]);
      await insertAdmins([
        {
          _id: ADMIN_ID,
          email: 'recorder@gogocash.co',
          username: 'recorder',
        },
      ]);
      await insertDeeplinks([
        {
          user_id: QUOTA_USER,
          merchant_id: 7,
          source: 'involve',
          createdAt: at(-3),
        },
      ]);
    }

    async function seedAdminListRows(): Promise<void> {
      await wipe();
      await insertUnmapped(
        Array.from({ length: 5 }, (_, i) => ({
          note_key: `list open ${i + 1}`,
          sample_note: `List open ${i + 1}`,
          source: 'involve',
          sightings: i + 1,
          first_seen_at: at(-(i + 5)),
          last_seen_at: at(-i),
          open: true,
          example_conversion_ids: [i + 1],
        })),
      );
      await insertMaps([
        {
          note_key: 'list mapped 1',
          type: 'other',
          mapped_by: ADMIN_ID.toHexString(),
          mapped_at: at(-1),
        },
        {
          note_key: 'list mapped 2',
          type: 'other',
          mapped_by: 'by-email@gogocash.co',
          mapped_at: at(-2),
        },
        {
          note_key: 'list mapped 3',
          type: 'other',
          mapped_by: 'by-username',
          mapped_at: at(-3),
        },
        {
          note_key: 'list mapped 4',
          type: 'other',
          mapped_by: '6398d10000000000000000ff',
          mapped_at: at(-4),
        },
      ]);
      await insertAdmins([
        {
          _id: ADMIN_ID,
          email: 'recorder@gogocash.co',
          username: 'recorder',
        },
        {
          _id: oid('d1', 2),
          email: 'by-email@gogocash.co',
          username: 'emailadmin',
        },
        {
          _id: oid('d1', 3),
          email: 'user2@gogocash.co',
          username: 'by-username',
        },
      ]);
    }

    async function seedAdminNonOidLabels(): Promise<void> {
      await wipe();
      await insertMaps([
        {
          note_key: 'non-oid email',
          type: 'other',
          mapped_by: 'by-email@gogocash.co',
          mapped_at: at(-1),
        },
        {
          note_key: 'non-oid username',
          type: 'other',
          mapped_by: 'by-username',
          mapped_at: at(-2),
        },
      ]);
      await insertAdmins([
        {
          _id: oid('d1', 2),
          email: 'by-email@gogocash.co',
          username: 'emailadmin',
        },
        {
          _id: oid('d1', 3),
          email: 'user2@gogocash.co',
          username: 'by-username',
        },
      ]);
    }

    const unmappedList: RecordedRequest = {
      method: 'GET',
      path: '/admin/rejection-reasons/unmapped',
    };
    const mappedList: RecordedRequest = {
      method: 'GET',
      path: '/admin/rejection-reasons/mapped',
    };
    const mapValid: RecordedRequest = {
      method: 'POST',
      path: '/admin/rejection-reasons/map',
      body: { note: 'Admin mapped note', type: 'item_no_earn' },
    };
    const mapInvalid: RecordedRequest = {
      method: 'POST',
      path: '/admin/rejection-reasons/map',
      body: { note: '   ', type: 'other' },
    };
    const quotaGet: RecordedRequest = {
      method: 'GET',
      path: '/admin/affiliate/involve-quota',
    };
    const unmappedLimit: RecordedRequest = {
      method: 'GET',
      path: '/admin/rejection-reasons/unmapped?limit=3',
    };
    const mappedLimit: RecordedRequest = {
      method: 'GET',
      path: '/admin/rejection-reasons/mapped?limit=2',
    };
    const mapDtoInvalid: RecordedRequest = {
      method: 'POST',
      path: '/admin/rejection-reasons/map',
      body: { note: 'Dto invalid type', type: 'bogus_type' },
    };

    it('26-admin-unmapped', () =>
      asCaller(caller, VIEWER, () =>
        httpStepWithSeed('26-admin-unmapped', unmappedList, seedAdminData),
      ));

    it('27-admin-mapped', () =>
      asCaller(caller, VIEWER, () =>
        httpStepWithSeed('27-admin-mapped', mappedList, seedAdminData),
      ));

    it('28-admin-map-valid', () =>
      asCaller(caller, APPROVER, () =>
        httpStepWithSeed('28-admin-map-valid', mapValid, seedAdminData),
      ));

    it('29-admin-map-invalid', () =>
      asCaller(caller, APPROVER, () =>
        httpStepWithSeed('29-admin-map-invalid', mapInvalid, seedAdminData),
      ));

    it('30-admin-involve-quota', () =>
      asCaller(caller, VIEWER, () =>
        httpStepWithSeed('30-admin-involve-quota', quotaGet, seedAdminData),
      ));

    it('31-admin-unmapped-limit', () =>
      asCaller(caller, VIEWER, () =>
        httpStepWithSeed(
          '31-admin-unmapped-limit',
          unmappedLimit,
          seedAdminListRows,
        ),
      ));

    it('32-admin-mapped-limit', () =>
      asCaller(caller, VIEWER, () =>
        httpStepWithSeed(
          '32-admin-mapped-limit',
          mappedLimit,
          seedAdminListRows,
        ),
      ));

    it('33-admin-map-dto-invalid', () =>
      asCaller(caller, APPROVER, () =>
        httpStepWithSeed(
          '33-admin-map-dto-invalid',
          mapDtoInvalid,
          seedAdminData,
        ),
      ));

    it('34-admin-rejection-non-hq', () =>
      asCaller(caller, TH_SCOPE, () =>
        httpStepWithSeed(
          '34-admin-rejection-non-hq',
          unmappedList,
          seedAdminData,
        ),
      ));

    it('35-admin-mapped-admin-labels', () =>
      asCaller(caller, VIEWER, () =>
        httpStepWithSeed(
          '35-admin-mapped-admin-labels',
          mappedList,
          seedAdminListRows,
        ),
      ));

    it('36-admin-map-non-hq', () =>
      asCaller(caller, TH_SCOPE, () =>
        httpStepWithSeed('36-admin-map-non-hq', mapValid, seedAdminData),
      ));

    it('37-admin-mapped-non-hq', () =>
      asCaller(caller, TH_SCOPE, () =>
        httpStepWithSeed('37-admin-mapped-non-hq', mappedList, seedAdminData),
      ));

    it('38-admin-mapped-non-oid-labels', () =>
      asCaller(caller, VIEWER, () =>
        httpStepWithSeed(
          '38-admin-mapped-non-oid-labels',
          mappedList,
          seedAdminNonOidLabels,
        ),
      ));

    it('39-admin-route-role-and-permission-gates', () => {
      expect(
        Reflect.getMetadata(
          ROLES_KEY,
          RejectionReasonsAdminController.prototype.listUnmapped,
        ),
      ).toEqual(['viewer']);
      expect(
        Reflect.getMetadata(
          ROLES_KEY,
          RejectionReasonsAdminController.prototype.listMapped,
        ),
      ).toEqual(['viewer']);
      expect(
        Reflect.getMetadata(
          ROLES_KEY,
          RejectionReasonsAdminController.prototype.mapNote,
        ),
      ).toEqual(['approver']);
      expect(
        Reflect.getMetadata(
          PERMISSIONS_KEY,
          RejectionReasonsAdminController.prototype.mapNote,
        ),
      ).toEqual(['conversion:manage']);
      expect(
        Reflect.getMetadata(
          ROLES_KEY,
          InvolveQuotaAdminController.prototype.read,
        ),
      ).toEqual(['viewer']);
    });
  },
);
