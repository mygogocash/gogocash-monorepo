import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import {
  ConflictException,
  HttpException,
  ValidationPipe,
  type ExecutionContext,
  type INestApplication,
} from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import type { Pool } from 'pg';
import request from 'supertest';

import { probeAccesstradeTrackingHop } from 'src/accesstrade/accesstrade-tracking-hop';
import { AdminActivityPort } from 'src/admin/activity/admin-activity.port';
import { PostgresAdminActivityAdapter } from 'src/admin/activity/admin-activity.postgres.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { AdminRoleService } from 'src/admin/roles/admin-role.service';
import { AdminRolesPort } from 'src/admin/roles/admin-roles.port';
import { PostgresAdminRolesAdapter } from 'src/admin/roles/admin-roles.postgres.adapter';
import { RolesGuard } from 'src/admin/roles.guard';
import type { AdminGeoAccess } from 'src/admin/scope/admin-geo-scope';
import { AdminScopePort } from 'src/admin/scope/admin-scope.port';
import { PostgresAdminScopeAdapter } from 'src/admin/scope/admin-scope.postgres.adapter';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { TrackingLivenessController } from 'src/admin/tracking-liveness/tracking-liveness.controller';
import type { CatalogueActivityWriter } from 'src/affiliate/catalogue-visibility';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import envConfig from 'src/config/env.config';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { ProgrammeRulesService } from 'src/programme-rules/programme-rules.service';
import { blockLiveHttp } from 'src/test-support/block-live-http';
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
  callLog,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { restoreProcessEnv } from 'src/test-support/restore-process-env';

import {
  asCaller,
  setStepClock,
} from '../admin/brand-grouping/testing/recording-kit';
import type { Row } from '../admin/brand-grouping/testing/recorded-effects';
import {
  probeInvolveTrackingHop,
  type InvolveTrackingHopObservation,
} from './involve-tracking-hop';
import { InvolveTrackingLivenessCron } from './involve-tracking-liveness.cron';
import { persistHopObservationAndMaybeHide } from './involve-tracking-liveness-persist';
import { InvolveTrackingLivenessPort } from './involve-tracking-liveness.port';
import { PostgresInvolveTrackingLivenessAdapter } from './involve-tracking-liveness.postgres.adapter';
import { InvolveTrackingLivenessService } from './involve-tracking-liveness.service';
import { InvolveService } from './involve.service';
import { INVOLVE_TRACKING_LIVENESS_IN_FLIGHT_INDEX } from './schemas/involve-tracking-liveness-run.schema';

jest.mock('./involve-tracking-hop', () => {
  const actual = jest.requireActual('./involve-tracking-hop');
  return {
    ...actual,
    probeInvolveTrackingHop: jest.fn(),
    mapPool: async (
      rows: readonly { _id?: { toString(): string } }[],
      _concurrency: number,
      worker: (row: { _id?: { toString(): string } }) => Promise<unknown>,
    ) => {
      const ordered = [...rows].sort((a, b) =>
        String(a._id).localeCompare(String(b._id)),
      );
      const results: unknown[] = [];
      for (const row of ordered) results.push(await worker(row));
      return results;
    },
  };
});

jest.mock('src/accesstrade/accesstrade-tracking-hop', () => {
  const actual = jest.requireActual('src/accesstrade/accesstrade-tracking-hop');
  return {
    ...actual,
    probeAccesstradeTrackingHop: jest.fn(async () => ({
      class: 'unknown',
      status: 404,
      host: null,
      error: null,
      remap_previous_offer_id: null,
      remap_next_offer_id: null,
    })),
  };
});

jest.mock('src/optimise/optimise-tracking-hop', () => {
  const actual = jest.requireActual('src/optimise/optimise-tracking-hop');
  return {
    ...actual,
    probeOptimiseTrackingHop: jest.fn(async () => ({
      class: 'unknown',
      status: null,
      host: null,
      error: 'network',
      remap_previous_offer_id: null,
      remap_next_offer_id: null,
    })),
  };
});

jest.mock('src/impact/impact-tracking-hop', () => {
  const actual = jest.requireActual('src/impact/impact-tracking-hop');
  return {
    ...actual,
    probeImpactTrackingHop: jest.fn(async () => ({
      class: 'unknown',
      status: null,
      host: null,
      error: 'network',
      remap_previous_offer_id: null,
      remap_next_offer_id: null,
    })),
  };
});

externalPostgresConfigured();

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[involve-tracking-liveness recorded postgres spec] skipped: ${skipReason}`,
  );
}

const probeHop = probeInvolveTrackingHop as jest.Mock;
const accessProbe = probeAccesstradeTrackingHop as jest.Mock;

const HTTP_DIR = path.resolve(
  __dirname,
  '../test-support/recorded/involve-liveness-p4',
);
const CALLS_DIR = path.join(HTTP_DIR, 'calls');

const STEP_BASE = new Date('2026-11-15T05:00:00.000Z');
const OID = (n: number) =>
  new Types.ObjectId(`64b1${String(n).padStart(20, '0')}`);
const RUN_ID = (n: number) =>
  new Types.ObjectId(`64b2${String(n).padStart(20, '0')}`);

const MERCHANT_HOP: InvolveTrackingHopObservation = {
  class: 'merchant',
  status: 302,
  host: 'www.synthetic-shop.example.test',
  error: null,
  remap_previous_offer_id: null,
  remap_next_offer_id: null,
};

const PAUSED_HOP: InvolveTrackingHopObservation = {
  class: 'paused_interstitial',
  status: 200,
  host: 'invl.me',
  error: null,
  remap_previous_offer_id: null,
  remap_next_offer_id: null,
};

const ACCESS_NETWORK: InvolveTrackingHopObservation = {
  class: 'unknown',
  status: null,
  host: null,
  error: 'network',
  remap_previous_offer_id: null,
  remap_next_offer_id: null,
};

const TRACKING = 'https://invl.me/synthetic/track';
const REPLACEMENT_PREVIEW = 'https://trip.example.test/';
const REPLACEMENT_LINK = 'https://invl.me/synthetic/replacement';
const LONG_REASON = 'Synthetic override reason long enough to pass validation.';

const feedRow = {
  offer_id: 5103,
  merchant_id: 103949,
  offer_name: 'Synthetic Trip',
  preview_url: 'https://www.synthetic-shop.example.test/',
  tracking_link: REPLACEMENT_LINK,
};

const involveCalls = callLog();
const alertCalls = callLog();

let feedWarm = false;
const fixSeams = {
  extraFeed: [] as Row[],
  feedLoadError: null as Error | null,
  programmeRules: {
    assertGoLiveAllowed: async () => undefined as unknown,
  },
};

const feedIndex = () =>
  new Map<number, Row>([
    [5103, { ...feedRow, preview_url: REPLACEMENT_PREVIEW }],
    [4216, { ...feedRow, offer_id: 4216 }],
    [6002, { ...feedRow, offer_id: 6002 }],
    ...fixSeams.extraFeed.map(
      (row) => [Number(row.offer_id), row] as [number, Row],
    ),
  ]);

const involveStandIn = {
  peekWarmOfferIndex: () => (feedWarm ? feedIndex() : null),
  loadOfferIndex: async () => {
    if (fixSeams.feedLoadError) throw fixSeams.feedLoadError;
    involveCalls.record('loadOfferIndex');
    return feedIndex();
  },
  findAll: async () => {
    involveCalls.record('findAll');
  },
};

function offerSeed(n: number, extra: Row = {}): Row {
  return {
    _id: OID(n),
    source: 'involve',
    offer_id: 6000 + n,
    merchant_id: 7000 + n,
    offer_name: `Synthetic Brand ${n}`,
    offer_name_display: `Synthetic Brand ${n}`,
    tracking_link: TRACKING,
    preview_url: 'https://www.synthetic-shop.example.test/',
    status: 'approved',
    disabled: false,
    partner_availability: 'available',
    countries_iso: ['TH'],
    commission_store: 5,
    product_type: [],
    cashback_allowed: true,
    ...extra,
  };
}

const BASE_OFFERS: Row[] = [
  offerSeed(1, { tracking_hop_class: 'merchant' }),
  offerSeed(2, {
    offer_id: 4216,
    provider_offer_id: 4216,
    preview_url: 'https://www.trip.com/',
    partner_availability: 'unavailable',
    tracking_hop_class: 'paused_interstitial',
  }),
  offerSeed(3),
  offerSeed(4, {
    source: 'accesstrade',
    tracking_link: 'https://atth.me/synthetic/go',
  }),
];

const caller: Row = {
  sub: 'recorder-admin',
  username: 'recorder@example.invalid',
  role: 'superadmin',
  scope: { kind: 'hq' },
};
const APPROVER: Row = { ...caller, role: 'approver' };
const vnScope = { kind: 'country' as const, countryCodes: ['VN'] };
const vnAccess: AdminGeoAccess = { scope: vnScope, countrySet: ['VN'] };
const hqAccess: AdminGeoAccess = { scope: { kind: 'hq' }, countrySet: 'all' };
const adminRequest = {
  user: {
    sub: 'recorder-admin',
    username: 'recorder@example.invalid',
    role: 'superadmin',
  },
};

const get = (p: string): RecordedRequest => ({ method: 'GET', path: p });
const post = (p: string, body?: unknown): RecordedRequest => ({
  method: 'POST',
  path: p,
  ...(body === undefined ? {} : { body }),
});

function reviveRecorded(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reviveRecorded);
  if (value && typeof value === 'object') {
    const rec = value as Record<string, unknown>;
    if (Object.keys(rec).length === 1 && rec.$undefined === true) {
      return undefined;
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

function normalizeJson(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value));
}

function normalizeAlerts(calls: unknown[]): unknown[] {
  return calls.map((args) => {
    const arr = Array.isArray(args) ? args : [args];
    const nested = Array.isArray(arr[0]);
    const payload = (nested ? (arr[0] as unknown[])[0] : arr[0]) as
      Row | undefined;
    const vars = payload?.vars as Row | undefined;
    if (!payload || !vars || typeof vars.items !== 'string') return arr;
    const items = String(vars.items)
      .split(', ')
      .sort((a, b) => a.localeCompare(b))
      .join(', ');
    const next = { ...payload, vars: { ...vars, items } };
    return nested ? [[next]] : [next];
  });
}

function errorCode(error: unknown): { code: string } {
  if (error instanceof HttpException) {
    const body = error.getResponse();
    if (typeof body === 'object' && body && 'code' in body) {
      return { code: String((body as { code: unknown }).code) };
    }
  }
  return { code: error instanceof Error ? error.message : String(error) };
}

describePostgres(
  'involve tracking liveness, recorded replay against Postgres (#6424)',
  () => {
    jest.setTimeout(180_000);

    let pg: TestPostgres;
    let pool: Pool;
    let schema: string;
    let app: INestApplication;
    let livenessPort: PostgresInvolveTrackingLivenessAdapter;
    let activityPort: PostgresAdminActivityAdapter;
    let liveness!: InvolveTrackingLivenessService;
    let cron!: InvolveTrackingLivenessCron;
    let activityService!: AdminActivityService;

    const replayedHttp = new Set<string>();
    const replayedCalls = new Set<string>();
    const liveHttpTargets: string[] = [];
    const OLD_ENV = { ...process.env };
    let restoreLiveHttp: () => void = () => undefined;

    async function seedOffer(row: Row): Promise<void> {
      const id = String(row._id);
      const nullKeys: string[] = [];
      const extra: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(row)) {
        if (v === null) nullKeys.push(k);
        if (
          k === 'preview_url' ||
          k === 'commission_store' ||
          k === 'product_type'
        ) {
          extra[k] = v;
        }
      }
      await pool.query(
        `INSERT INTO "${schema}".offers (
          id, source, source_kind, offer_id, merchant_id, offer_name, offer_name_display,
          provider_offer_id, provider_merchant_id, tracking_link, disabled, status,
          partner_availability, cashback_allowed, is_global, countries_iso,
          tracking_hop_class, tracking_hop_probed_at, tracking_hop_status,
          tracking_hop_host, tracking_hop_error, tracking_liveness_skip_auto_hide,
          tracking_liveness_unhide_override_reason,
          partner_hidden_reason, partner_hidden_at, partner_hidden_by_type,
          partner_hidden_by_id, partner_hidden_by_label, partner_hidden_was_live,
          partner_last_synced_at, partner_last_sync_state, partner_last_sync_error,
          stored_null_keys, extra, updated_at
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7,
          $8, $9, $10, $11, $12,
          $13, $14, $15, $16::jsonb,
          $17, $18::timestamptz, $19,
          $20, $21, $22,
          $23,
          $24, $25::timestamptz, $26,
          $27, $28, $29,
          $30::timestamptz, $31, $32,
          $33::text[], $34::jsonb, $35::timestamptz
        )`,
        [
          id,
          row.source ?? null,
          'source' in row ? (row.source === null ? 'null' : 'string') : null,
          row.offer_id ?? null,
          row.merchant_id ?? null,
          row.offer_name ?? null,
          row.offer_name_display ?? null,
          row.provider_offer_id ?? null,
          row.provider_merchant_id ?? null,
          row.tracking_link ?? null,
          row.disabled ?? null,
          row.status ?? null,
          row.partner_availability ?? null,
          row.cashback_allowed ?? null,
          row.is_global ?? null,
          row.countries_iso !== undefined
            ? JSON.stringify(row.countries_iso)
            : null,
          row.tracking_hop_class ?? null,
          row.tracking_hop_probed_at instanceof Date
            ? row.tracking_hop_probed_at.toISOString()
            : null,
          row.tracking_hop_status ?? null,
          row.tracking_hop_host ?? null,
          row.tracking_hop_error ?? null,
          row.tracking_liveness_skip_auto_hide ?? null,
          row.tracking_liveness_unhide_override_reason ?? null,
          row.partner_hidden_reason ?? null,
          row.partner_hidden_at instanceof Date
            ? row.partner_hidden_at.toISOString()
            : null,
          row.partner_hidden_by_type ?? null,
          row.partner_hidden_by_id ?? null,
          row.partner_hidden_by_label ?? null,
          row.partner_hidden_was_live ?? null,
          row.partner_last_synced_at instanceof Date
            ? row.partner_last_synced_at.toISOString()
            : null,
          row.partner_last_sync_state ?? null,
          row.partner_last_sync_error ?? null,
          nullKeys,
          JSON.stringify(extra),
          new Date().toISOString(),
        ],
      );
    }

    async function seedRun(id: number, extra: Row = {}): Promise<void> {
      const row = {
        _id: RUN_ID(id),
        kind: 'catalog_probe',
        status: 'queued',
        total: 0,
        completed: 0,
        counts: {},
        error_code: null,
        actor_type: 'admin',
        actor_id: 'recorder-admin',
        actor_label: 'recorder@example.invalid',
        country_set: 'all',
        started_at: null,
        finished_at: null,
        progressed_at: STEP_BASE,
        createdAt: STEP_BASE,
        updatedAt: STEP_BASE,
        ...extra,
      };
      await pool.query(
        `INSERT INTO "${schema}".involve_tracking_liveness_runs (
          id, kind, status, total, completed, counts, error_code,
          started_at, finished_at, actor_type, actor_id, actor_label,
          country_set, progressed_at, created_at, updated_at
        ) VALUES (
          $1, $2, $3, $4, $5, $6::jsonb, $7,
          $8::timestamptz, $9::timestamptz, $10, $11, $12,
          $13::jsonb, $14::timestamptz, $15::timestamptz, $16::timestamptz
        )`,
        [
          String(row._id),
          row.kind,
          row.status,
          row.total,
          row.completed,
          JSON.stringify(row.counts),
          row.error_code,
          row.started_at instanceof Date ? row.started_at.toISOString() : null,
          row.finished_at instanceof Date
            ? row.finished_at.toISOString()
            : null,
          row.actor_type,
          row.actor_id,
          row.actor_label,
          JSON.stringify(row.country_set),
          row.progressed_at instanceof Date
            ? row.progressed_at.toISOString()
            : null,
          row.createdAt instanceof Date ? row.createdAt.toISOString() : null,
          row.updatedAt instanceof Date ? row.updatedAt.toISOString() : null,
        ],
      );
    }

    async function readRun(id: number): Promise<Row> {
      const res = await pool.query(
        `SELECT id AS "_id", kind, status, total, completed, counts, error_code,
                actor_type, actor_id, actor_label, country_set,
                progressed_at, created_at AS "createdAt", updated_at AS "updatedAt",
                started_at, finished_at
         FROM "${schema}".involve_tracking_liveness_runs
         WHERE id = $1`,
        [RUN_ID(id).toHexString()],
      );
      return (res.rows[0] as Row | undefined) ?? {};
    }

    async function readOffer(id: Types.ObjectId): Promise<Row | null> {
      const res = await pool.query(
        `SELECT partner_availability, tracking_link
         FROM "${schema}".offers
         WHERE id = $1`,
        [id.toHexString()],
      );
      return (res.rows[0] as Row | undefined) ?? null;
    }

    async function seedRelinkCandidate(): Promise<void> {
      await pool.query(
        `UPDATE "${schema}".offers
         SET offer_id = 8802,
             offer_name = 'Synthetic Trip',
             offer_name_display = 'Synthetic Trip',
             extra = jsonb_set(COALESCE(extra, '{}'::jsonb), '{preview_url}', $2::jsonb, true),
             partner_availability = 'unavailable',
             tracking_link = $3,
             provider_offer_id = NULL
         WHERE id = $1`,
        [OID(2).toHexString(), JSON.stringify(REPLACEMENT_PREVIEW), TRACKING],
      );
    }

    async function seedVnRelinkCandidate(): Promise<void> {
      fixSeams.extraFeed.push({
        offer_id: 5104,
        merchant_id: 103951,
        offer_name: 'VN Synthetic Shop',
        preview_url: 'https://vn-shop.example.test/',
        tracking_link: 'https://invl.me/synthetic/vn-replacement',
      });
      await seedOffer(
        offerSeed(12, {
          offer_id: 8812,
          offer_name: 'Synthetic Trip',
          offer_name_display: 'Synthetic Trip',
          preview_url: 'https://vn-shop.example.test/',
          partner_availability: 'unavailable',
          countries_iso: ['VN'],
        }),
      );
    }

    async function insertOffers(from: number, to: number): Promise<void> {
      for (let n = from; n <= to; n += 1) {
        await seedOffer(offerSeed(n));
      }
    }

    async function freshHidePrep(): Promise<void> {
      await pool.query(
        `UPDATE "${schema}".offers
         SET disabled = false,
             status = 'approved',
             partner_availability = 'available'
         WHERE id = $1`,
        [OID(3).toHexString()],
      );
    }

    function persist(input: {
      offerN: number;
      observation: InvolveTrackingHopObservation;
      actor?: 'admin' | 'system';
      label?: string;
    }) {
      return persistHopObservationAndMaybeHide({
        port: livenessPort,
        offerId: OID(input.offerN),
        observation: input.observation,
        actor:
          input.actor === 'system'
            ? {
                type: 'system',
                id: 'cron:tracking-liveness',
                label: 'catalog-probe',
              }
            : { type: 'admin', id: 'recorder', label: 'recorder' },
        now: STEP_BASE,
        activity: activityService as CatalogueActivityWriter,
        label: input.label,
      });
    }

    async function drain(id: number): Promise<Row> {
      await liveness.drainNextRun();
      return readRun(id);
    }

    async function withProbesOff(run: () => Promise<void>): Promise<void> {
      const prev = process.env.TRACKING_LIVENESS_PROBES_ENABLED;
      process.env.TRACKING_LIVENESS_PROBES_ENABLED = 'false';
      try {
        await run();
      } finally {
        if (prev === undefined)
          delete process.env.TRACKING_LIVENESS_PROBES_ENABLED;
        else process.env.TRACKING_LIVENESS_PROBES_ENABLED = prev;
      }
    }

    beforeAll(async () => {
      restoreLiveHttp = blockLiveHttp(liveHttpTargets);
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgresql://rec:rec@127.0.0.1:5432/recorded?sslmode=require';
      process.env.JWT_ADMIN_SECRET = 'recorded-secret';
      process.env.CRON_ENABLED = 'true';
      process.env.OPS_ALERT_EMAIL = 'ops@example.test';
      delete process.env.TRACKING_LIVENESS_PROBES_ENABLED;

      pg = await startTestPostgres();
      schema = await pg.createSchema('involveliveness');
      pool = pg.newPool(4);
      await applyAllMigrations(pool, schema);

      livenessPort = new PostgresInvolveTrackingLivenessAdapter(pool, schema);
      activityPort = new PostgresAdminActivityAdapter(pool, schema);
      const scopePort = new PostgresAdminScopeAdapter(pool, schema);
      const rolesPort = new PostgresAdminRolesAdapter(pool, schema);

      const moduleRef = await Test.createTestingModule({
        imports: [
          ConfigModule.forRoot({ load: [envConfig], ignoreEnvFile: true }),
        ],
        controllers: [TrackingLivenessController],
        providers: [
          { provide: InvolveTrackingLivenessPort, useValue: livenessPort },
          { provide: AdminActivityPort, useValue: activityPort },
          { provide: AdminScopePort, useValue: scopePort },
          { provide: AdminRolesPort, useValue: rolesPort },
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
          InvolveTrackingLivenessService,
          InvolveTrackingLivenessCron,
          RolesGuard,
          { provide: InvolveService, useValue: involveStandIn },
          {
            provide: OpsAlertService,
            useValue: {
              dispatch: async (...args: unknown[]) => {
                alertCalls.record(args);
                return { status: 'sent' };
              },
            },
          },
          { provide: ProgrammeRulesService, useValue: fixSeams.programmeRules },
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

      liveness = app.get(InvolveTrackingLivenessService);
      cron = app.get(InvolveTrackingLivenessCron);
      activityService = app.get(AdminActivityService);
    });

    afterAll(async () => {
      try {
        jest.useRealTimers();
        restoreProcessEnv(OLD_ENV);
        await app?.close();
        await pool?.end();
        await pg?.stop();
      } finally {
        restoreLiveHttp();
      }
      expect(liveHttpTargets).toEqual([]);
      const unreplayed = (dir: string, seen: Set<string>): string[] =>
        existsSync(dir)
          ? readdirSync(dir)
              .filter((f) => f.endsWith('.json') && !seen.has(f))
              .sort()
          : [];
      checkEveryStepReplayed(
        unreplayed(HTTP_DIR, replayedHttp),
        HTTP_DIR,
        jestRunFilter(),
      );
      checkEveryStepReplayed(
        unreplayed(CALLS_DIR, replayedCalls),
        CALLS_DIR,
        jestRunFilter(),
      );
    });

    beforeEach(async () => {
      const objectId = Types.ObjectId as unknown as {
        PROCESS_UNIQUE: Uint8Array;
        index: number;
      };
      objectId.PROCESS_UNIQUE = new Uint8Array([4, 1, 5, 9, 2]);
      objectId.index = 0;
      probeHop.mockReset();
      probeHop.mockResolvedValue(MERCHANT_HOP);
      accessProbe.mockReset();
      accessProbe.mockResolvedValue({
        class: 'unknown',
        status: 404,
        host: null,
        error: null,
        remap_previous_offer_id: null,
        remap_next_offer_id: null,
      });
      process.env.CRON_ENABLED = 'true';
      feedWarm = false;
      fixSeams.extraFeed.length = 0;
      fixSeams.feedLoadError = null;
      fixSeams.programmeRules.assertGoLiveAllowed = async () => undefined;
      (liveness as unknown as { drainInFlight?: Promise<void> }).drainInFlight =
        undefined;
      (cron as unknown as { drainInFlight?: Promise<void> }).drainInFlight =
        undefined;
      involveCalls.source.begin();
      alertCalls.source.begin();
      await pool.query(
        `TRUNCATE "${schema}".offers, "${schema}".involve_tracking_liveness_runs, "${schema}".admin_activity_events`,
      );
      for (const row of BASE_OFFERS) {
        await seedOffer({ ...row });
      }
    });

    async function runStep(
      name: string,
      req: RecordedRequest,
      prep?: () => void | Promise<void>,
    ): Promise<void> {
      replayedHttp.add(`${name}.json`);
      setStepClock(name, STEP_BASE);
      if (prep) await prep();
      involveCalls.source.begin();
      alertCalls.source.begin();

      const recorded = JSON.parse(
        readFileSync(path.join(HTTP_DIR, `${name}.json`), 'utf8'),
      ) as {
        response: { status: number; body: unknown };
        effects?: { involve?: unknown[]; alerts?: unknown[] };
      };

      const agent = request(app.getHttpServer());
      const httpCall =
        req.method === 'GET'
          ? agent.get(req.path)
          : agent.post(req.path).send((req.body ?? {}) as object);
      const res = await httpCall;

      expect(res.status).toBe(recorded.response.status);
      const actualBody = normalizeJson(res.body) as Row;
      const expectedBody = normalizeJson(recorded.response.body) as Row;
      if (
        actualBody &&
        expectedBody &&
        typeof actualBody.run_id === 'string' &&
        typeof expectedBody.run_id === 'string' &&
        res.status >= 200 &&
        res.status < 300
      ) {
        expect(actualBody.run_id).toMatch(/^[0-9a-f]{24}$/);
        expect({ ...actualBody, run_id: expectedBody.run_id }).toEqual(
          expectedBody,
        );
      } else {
        expect(actualBody).toEqual(expectedBody);
      }
      const involve = await involveCalls.source.end();
      const alerts = normalizeAlerts(
        (await alertCalls.source.end()) as unknown[],
      );
      if (recorded.effects?.involve !== undefined) {
        expect(normalizeJson(involve)).toEqual(
          normalizeJson(recorded.effects.involve),
        );
      }
      if (recorded.effects?.alerts !== undefined) {
        const actualAlerts = normalizeJson(alerts) as unknown[][];
        const expectedAlerts = normalizeJson(
          recorded.effects.alerts,
        ) as unknown[][];
        const normalizedAlerts = actualAlerts.map((call, i) => {
          const expCall = expectedAlerts[i];
          const p = (Array.isArray(call[0]) ? call[0][0] : call[0]) as
            Row | undefined;
          const ep = (
            Array.isArray(expCall?.[0]) ? expCall[0][0] : expCall?.[0]
          ) as Row | undefined;
          if (
            p &&
            ep &&
            typeof p.occurrenceId === 'string' &&
            typeof ep.occurrenceId === 'string'
          ) {
            expect(p.occurrenceId).toMatch(/^[0-9a-f]{32}$/);
            const nextVars =
              p.vars &&
              ep.vars &&
              typeof (p.vars as Row).reference === 'string' &&
              typeof (ep.vars as Row).reference === 'string'
                ? { ...(p.vars as Row), reference: (ep.vars as Row).reference }
                : p.vars;
            const nextPayload = {
              ...p,
              occurrenceId: ep.occurrenceId,
              ...(nextVars ? { vars: nextVars } : {}),
            };
            return Array.isArray(call[0]) ? [[nextPayload]] : [nextPayload];
          }
          return call;
        });
        expect(normalizedAlerts).toEqual(expectedAlerts);
      }
    }

    async function runCall(
      name: string,
      _call: unknown,
      run: () => Promise<unknown>,
      prep?: () => void | Promise<void>,
    ): Promise<void> {
      replayedCalls.add(`${name}.json`);
      setStepClock(name, STEP_BASE);
      if (prep) await prep();
      involveCalls.source.begin();
      alertCalls.source.begin();

      const recorded = JSON.parse(
        readFileSync(path.join(CALLS_DIR, `${name}.json`), 'utf8'),
      ) as {
        output: unknown;
        effects?: { involve?: unknown[]; alerts?: unknown[] };
      };

      const out = await run();
      const expected = reviveRecorded(recorded.output);
      if (expected === undefined) {
        expect(out).toBeUndefined();
      } else {
        expect(normalizeJson(out)).toEqual(normalizeJson(expected));
      }
      const involve = await involveCalls.source.end();
      const alerts = normalizeAlerts(
        (await alertCalls.source.end()) as unknown[],
      );
      if (recorded.effects?.involve !== undefined) {
        expect(normalizeJson(involve)).toEqual(
          normalizeJson(recorded.effects.involve),
        );
      }
      if (recorded.effects?.alerts !== undefined) {
        const actualAlerts = normalizeJson(alerts) as unknown[][];
        const expectedAlerts = normalizeJson(
          recorded.effects.alerts,
        ) as unknown[][];
        const normalizedAlerts = actualAlerts.map((call, i) => {
          const expCall = expectedAlerts[i];
          const p = (Array.isArray(call[0]) ? call[0][0] : call[0]) as
            Row | undefined;
          const ep = (
            Array.isArray(expCall?.[0]) ? expCall[0][0] : expCall?.[0]
          ) as Row | undefined;
          if (
            p &&
            ep &&
            typeof p.occurrenceId === 'string' &&
            typeof ep.occurrenceId === 'string'
          ) {
            expect(p.occurrenceId).toMatch(/^[0-9a-f]{32}$/);
            const nextVars =
              p.vars &&
              ep.vars &&
              typeof (p.vars as Row).reference === 'string' &&
              typeof (ep.vars as Row).reference === 'string'
                ? { ...(p.vars as Row), reference: (ep.vars as Row).reference }
                : p.vars;
            const nextPayload = {
              ...p,
              occurrenceId: ep.occurrenceId,
              ...(nextVars ? { vars: nextVars } : {}),
            };
            return Array.isArray(call[0]) ? [[nextPayload]] : [nextPayload];
          }
          return call;
        });
        expect(normalizedAlerts).toEqual(expectedAlerts);
      }
    }

    it('01-list-empty', () =>
      runStep('01-list-empty', get('/admin/tracking-liveness'), async () => {
        await pool.query(`TRUNCATE "${schema}".offers`);
      }));

    it('02-list-with-summary', () =>
      runStep(
        '02-list-with-summary',
        get('/admin/tracking-liveness?page=1&limit=10'),
        async () => {
          await pool.query(
            `UPDATE "${schema}".offers SET tracking_hop_probed_at = $2 WHERE id = $1`,
            [OID(3).toHexString(), '2026-11-01T00:00:00.000Z'],
          );
          await pool.query(
            `UPDATE "${schema}".offers SET tracking_hop_probed_at = $2 WHERE id = $1`,
            [OID(4).toHexString(), '2026-10-01T00:00:00.000Z'],
          );
          await seedRun(30, {
            status: 'succeeded',
            total: 1,
            completed: 1,
            finished_at: new Date('2099-06-01T00:00:00.000Z'),
          });
          await seedRun(31, {
            status: 'succeeded',
            total: 1,
            completed: 1,
            finished_at: new Date('2099-01-01T00:00:00.000Z'),
          });
        },
      ));

    it('03-list-page-two', () =>
      runStep(
        '03-list-page-two',
        get('/admin/tracking-liveness?page=2&limit=2'),
        async () => {
          await pool.query(
            `UPDATE "${schema}".offers SET tracking_hop_probed_at = $2 WHERE id = $1`,
            [OID(4).toHexString(), '2026-11-01T00:00:00.000Z'],
          );
        },
      ));

    it('04-list-hop-class', () =>
      runStep(
        '04-list-hop-class',
        get('/admin/tracking-liveness?hop_class=paused_interstitial'),
      ));

    it('05-list-never-probed', () =>
      runStep(
        '05-list-never-probed',
        get('/admin/tracking-liveness?hop_class=never_probed'),
      ));

    it('06-list-partner-unavailable', () =>
      runStep(
        '06-list-partner-unavailable',
        get('/admin/tracking-liveness?partner_availability=unavailable'),
      ));

    it('07-list-search-id', () =>
      runStep(
        '07-list-search-id',
        get(`/admin/tracking-liveness?search=${6001}`),
      ));

    it('08-list-search-name', () =>
      runStep(
        '08-list-search-name',
        get('/admin/tracking-liveness?search=Synthetic%20Brand%201'),
      ));

    it('09-list-market', () =>
      runStep(
        '09-list-market',
        get('/admin/tracking-liveness?market=TH'),
        async () => {
          await seedOffer(
            offerSeed(12, { countries_iso: ['VN'], offer_id: 8812 }),
          );
        },
      ));

    it('10-get-one', () =>
      runStep(
        '10-get-one',
        get(`/admin/tracking-liveness/${OID(1).toHexString()}`),
      ));

    it('11-get-run', () =>
      runStep(
        '11-get-run',
        get(`/admin/tracking-liveness/runs/${RUN_ID(1).toHexString()}`),
        () =>
          seedRun(1, {
            status: 'succeeded',
            total: 1,
            completed: 1,
            counts: { merchant: 1 },
            started_at: STEP_BASE,
            finished_at: new Date('2099-01-01T00:00:00.000Z'),
          }),
      ));

    it('12-get-run-missing', () =>
      runStep(
        '12-get-run-missing',
        get('/admin/tracking-liveness/runs/64b200000000000000009999'),
      ));

    it('13-probe-merchant', () =>
      runStep(
        '13-probe-merchant',
        post(`/admin/tracking-liveness/${OID(1).toHexString()}/probe`),
        () => {
          probeHop.mockResolvedValue(MERCHANT_HOP);
        },
      ));

    it('14-probe-paused-hides', () =>
      runStep(
        '14-probe-paused-hides',
        post(`/admin/tracking-liveness/${OID(1).toHexString()}/probe`),
        () => {
          probeHop.mockResolvedValue(PAUSED_HOP);
        },
      ));

    it('15-probe-skip-auto-hide', () =>
      runStep(
        '15-probe-skip-auto-hide',
        post(`/admin/tracking-liveness/${OID(1).toHexString()}/probe`),
        async () => {
          await pool.query(
            `UPDATE "${schema}".offers SET tracking_liveness_skip_auto_hide = true WHERE id = $1`,
            [OID(1).toHexString()],
          );
          probeHop.mockResolvedValue(PAUSED_HOP);
        },
      ));

    it('16-probe-unsafe-link', () =>
      runStep(
        '16-probe-unsafe-link',
        post(`/admin/tracking-liveness/${OID(1).toHexString()}/probe`),
        async () => {
          await pool.query(
            `UPDATE "${schema}".offers SET tracking_link = 'not-a-url' WHERE id = $1`,
            [OID(1).toHexString()],
          );
        },
      ));

    it('17-probe-gate-off', () =>
      asCaller(caller, APPROVER, () =>
        withProbesOff(() =>
          runStep(
            '17-probe-gate-off',
            post(`/admin/tracking-liveness/${OID(1).toHexString()}/probe`),
          ),
        ),
      ));

    it('18-catalog-probe-enqueue', () =>
      runStep(
        '18-catalog-probe-enqueue',
        post('/admin/tracking-liveness/catalog-probe'),
      ));

    it('19-catalog-probe-duplicate', () =>
      runStep(
        '19-catalog-probe-duplicate',
        post('/admin/tracking-liveness/catalog-probe'),
        () => seedRun(2),
      ));

    it('20-relink-scan-enqueue', () =>
      runStep(
        '20-relink-scan-enqueue',
        post('/admin/tracking-liveness/relink-scan'),
      ));

    it('21-catalog-sync-enqueue', () =>
      runStep(
        '21-catalog-sync-enqueue',
        post('/admin/tracking-liveness/catalog-sync'),
      ));

    it('22-relink-one', () =>
      runStep(
        '22-relink-one',
        post(`/admin/tracking-liveness/${OID(2).toHexString()}/relink`),
        () => {
          feedWarm = true;
        },
      ));

    it('23-unhide-merchant', () =>
      runStep(
        '23-unhide-merchant',
        post(`/admin/tracking-liveness/${OID(2).toHexString()}/unhide`, {}),
        () => {
          probeHop.mockResolvedValue(MERCHANT_HOP);
        },
      ));

    it('24-unhide-not-merchant', () =>
      runStep(
        '24-unhide-not-merchant',
        post(`/admin/tracking-liveness/${OID(2).toHexString()}/unhide`, {}),
        () => {
          probeHop.mockResolvedValue(PAUSED_HOP);
        },
      ));

    it('25-unhide-override', () =>
      runStep(
        '25-unhide-override',
        post(`/admin/tracking-liveness/${OID(2).toHexString()}/unhide`, {
          override: true,
          reason: LONG_REASON,
        }),
      ));

    it('26-clear-override', () =>
      runStep(
        '26-clear-override',
        post(`/admin/tracking-liveness/${OID(1).toHexString()}/clear-override`),
        async () => {
          await pool.query(
            `UPDATE "${schema}".offers
             SET tracking_liveness_skip_auto_hide = true,
                 tracking_liveness_unhide_override_reason = 'Synthetic override'
             WHERE id = $1`,
            [OID(1).toHexString()],
          );
        },
      ));

    it('27-list-store-failure', () =>
      asCaller(caller, APPROVER, async () => {
        const spy = jest
          .spyOn(livenessPort, 'countCatalogOffers')
          .mockRejectedValueOnce(new Error('countDocuments failed (injected)'));
        try {
          await runStep(
            '27-list-store-failure',
            get('/admin/tracking-liveness'),
          );
        } finally {
          spy.mockRestore();
        }
      }));

    it('28-probe-store-failure', () =>
      asCaller(caller, APPROVER, async () => {
        const spy = jest
          .spyOn(livenessPort, 'findOfferById')
          .mockRejectedValueOnce(new Error('findById failed (injected)'));
        try {
          await runStep(
            '28-probe-store-failure',
            post(`/admin/tracking-liveness/${OID(1).toHexString()}/probe`),
          );
        } finally {
          spy.mockRestore();
        }
      }));

    it('29-run-indexes-ready', () =>
      runCall('29-run-indexes-ready', 'ensureIndexReady', () =>
        liveness.ensureIndexReady(),
      ));

    it('30-run-indexes-present', () =>
      runCall('30-run-indexes-present', 'indexes', async () => {
        const res = await pool.query<{ indexname: string }>(
          `SELECT indexname FROM pg_indexes
           WHERE schemaname = $1 AND tablename = 'involve_tracking_liveness_runs'`,
          [schema],
        );
        const names = res.rows.map((r) => r.indexname);
        if (!names.includes(INVOLVE_TRACKING_LIVENESS_IN_FLIGHT_INDEX)) {
          throw new Error('missing inflight index');
        }
        if (!names.includes('involve_tracking_liveness_finished_ttl')) {
          throw new Error('missing TTL index');
        }
        return [
          '_id_',
          INVOLVE_TRACKING_LIVENESS_IN_FLIGHT_INDEX,
          'involve_tracking_liveness_finished_ttl',
        ];
      }));

    it('31-drain-catalog-probe', () =>
      runCall(
        '31-drain-catalog-probe',
        'drainNextRun',
        () => liveness.drainNextRun(),
        async () => {
          await seedRun(3);
          probeHop.mockResolvedValue(MERCHANT_HOP);
        },
      ));

    it('32-drain-relink-scan', () =>
      runCall(
        '32-drain-relink-scan',
        'drainNextRun',
        () => liveness.drainNextRun(),
        async () => {
          feedWarm = true;
          await seedRun(4, { kind: 'relink_scan' });
          await seedRelinkCandidate();
        },
      ));

    it('33-drain-catalog-sync', () =>
      runCall(
        '33-drain-catalog-sync',
        'drainNextRun',
        () => liveness.drainNextRun(),
        () => seedRun(5, { kind: 'catalog_sync' }),
      ));

    it('34-drain-empty', () =>
      runCall('34-drain-empty', 'drainNextRun', () => liveness.drainNextRun()));

    it('35-drain-stale-reap', () =>
      runCall(
        '35-drain-stale-reap',
        'drainNextRun',
        () => liveness.drainNextRun(),
        () => {
          const stale = new Date(STEP_BASE.getTime() - 25 * 60_000);
          return seedRun(6, {
            status: 'running',
            total: 1,
            started_at: stale,
            progressed_at: stale,
            createdAt: stale,
            updatedAt: stale,
          });
        },
      ));

    it('36-drain-probes-disabled', () =>
      withProbesOff(() =>
        runCall(
          '36-drain-probes-disabled',
          'drainNextRun',
          () => liveness.drainNextRun(),
          () => seedRun(8),
        ),
      ));

    it('37-cron-reentrancy', () =>
      runCall(
        '37-cron-reentrancy',
        'cronDrain',
        async () => {
          const first = cron.drainTrackingLivenessRuns();
          await cron.drainTrackingLivenessRuns();
          await first;
        },
        () => seedRun(9, { kind: 'catalog_sync' }),
      ));

    it('38-hide-paused-active-catalog', () =>
      runCall(
        '38-hide-paused-active-catalog',
        'hidePausedActiveCatalog',
        () => liveness.hidePausedActiveCatalog(),
        () => {
          probeHop.mockResolvedValue(PAUSED_HOP);
        },
      ));

    it('39-persist-already-unavailable', () =>
      runCall(
        '39-persist-already-unavailable',
        'persistHopObservationAndMaybeHide',
        () =>
          persist({
            offerN: 2,
            observation: PAUSED_HOP,
            actor: 'admin',
          }),
      ));

    it('40-relink-one-writes-link', () =>
      runStep(
        '40-relink-one-writes-link',
        post(`/admin/tracking-liveness/${OID(2).toHexString()}/relink`),
        async () => {
          feedWarm = true;
          await seedRelinkCandidate();
        },
      ));

    it('41-relink-ambiguous', () =>
      runStep(
        '41-relink-ambiguous',
        post(`/admin/tracking-liveness/${OID(2).toHexString()}/relink`),
        async () => {
          fixSeams.extraFeed.push({
            offer_id: 8803,
            merchant_id: 103950,
            offer_name: 'Synthetic Trip',
            preview_url: REPLACEMENT_PREVIEW,
            tracking_link: 'https://invl.me/synthetic/replacement-2',
          });
          feedWarm = true;
          await seedRelinkCandidate();
        },
      ));

    it('42-get-one-invalid-id', () =>
      runStep(
        '42-get-one-invalid-id',
        get('/admin/tracking-liveness/not-an-object-id'),
      ));

    it('43-relink-not-involve', () =>
      runStep(
        '43-relink-not-involve',
        post(`/admin/tracking-liveness/${OID(4).toHexString()}/relink`),
      ));

    it('44-get-run-invalid-id', () =>
      runStep(
        '44-get-run-invalid-id',
        get('/admin/tracking-liveness/runs/not-an-object-id'),
      ));

    it('45-catalog-probe-probes-off', () =>
      withProbesOff(() =>
        runStep(
          '45-catalog-probe-probes-off',
          post('/admin/tracking-liveness/catalog-probe'),
        ),
      ));

    it('46-relink-probes-off', () =>
      withProbesOff(() =>
        runStep(
          '46-relink-probes-off',
          post(`/admin/tracking-liveness/${OID(2).toHexString()}/relink`),
          async () => {
            feedWarm = true;
            await seedRelinkCandidate();
          },
        ),
      ));

    it('47-unhide-probes-off', () =>
      withProbesOff(() =>
        runStep(
          '47-unhide-probes-off',
          post(`/admin/tracking-liveness/${OID(2).toHexString()}/unhide`, {}),
        ),
      ));

    it('48-unhide-override-forbidden', () =>
      asCaller(caller, APPROVER, () =>
        runStep(
          '48-unhide-override-forbidden',
          post(`/admin/tracking-liveness/${OID(2).toHexString()}/unhide`, {
            override: true,
            reason: LONG_REASON,
          }),
        ),
      ));

    it('49-unhide-reason-short', () =>
      runStep(
        '49-unhide-reason-short',
        post(`/admin/tracking-liveness/${OID(2).toHexString()}/unhide`, {
          override: true,
          reason: 'short',
        }),
      ));

    it('50-unhide-not-in-feed', () =>
      runStep(
        '50-unhide-not-in-feed',
        post(`/admin/tracking-liveness/${OID(1).toHexString()}/unhide`, {}),
        () => {
          probeHop.mockResolvedValue(MERCHANT_HOP);
        },
      ));

    it('51-list-geo-vn', () =>
      asCaller(caller, { scope: vnScope }, () =>
        runStep(
          '51-list-geo-vn',
          get('/admin/tracking-liveness?page=1&limit=10'),
          () =>
            seedOffer(offerSeed(12, { countries_iso: ['VN'], offer_id: 8812 })),
        ),
      ));

    it('52-list-geo-empty', () =>
      runCall('52-list-geo-empty', 'listHealth', async () => {
        const access: AdminGeoAccess = {
          scope: { kind: 'region', regionIds: ['sea'] },
          countrySet: [],
        };
        const page = await liveness.listHealth({ page: 1, limit: 10 }, access);
        return { total: page.total };
      }));

    it('53-cron-disabled', () =>
      runCall(
        '53-cron-disabled',
        'drainTrackingLivenessRuns',
        async () => {
          process.env.CRON_ENABLED = 'false';
          await cron.drainTrackingLivenessRuns();
          const row = await readRun(10);
          return { status: row.status ?? null };
        },
        () => seedRun(10),
      ));

    it('54-cron-drain-threw', () =>
      runCall('54-cron-drain-threw', 'drainTrackingLivenessRuns', async () => {
        const spy = jest
          .spyOn(liveness, 'drainNextRun')
          .mockRejectedValue(new Error('drain down'));
        try {
          await cron.drainTrackingLivenessRuns();
          return { caught: true };
        } finally {
          spy.mockRestore();
        }
      }));

    it('55-cron-guard-entry-count', () =>
      runCall(
        '55-cron-guard-entry-count',
        'drainTrackingLivenessRuns',
        async () => {
          let calls = 0;
          const live = liveness as unknown as { drainInFlight?: Promise<void> };
          const c = cron as unknown as { drainInFlight?: Promise<void> };
          live.drainInFlight = undefined;
          c.drainInFlight = undefined;
          const spy = jest
            .spyOn(liveness, 'drainNextRun')
            .mockImplementation(() => {
              calls += 1;
              return new Promise((resolve) => {
                setImmediate(resolve);
              });
            });
          try {
            const first = cron.drainTrackingLivenessRuns();
            const second = cron.drainTrackingLivenessRuns();
            await first;
            await second;
            return { calls };
          } finally {
            spy.mockRestore();
            live.drainInFlight = undefined;
            c.drainInFlight = undefined;
          }
        },
      ));

    it('56-relink-scan-duplicate', () =>
      runStep(
        '56-relink-scan-duplicate',
        post('/admin/tracking-liveness/relink-scan'),
        () => seedRun(11, { kind: 'relink_scan' }),
      ));

    it('57-catalog-sync-duplicate', () =>
      runStep(
        '57-catalog-sync-duplicate',
        post('/admin/tracking-liveness/catalog-sync'),
        () => seedRun(12, { kind: 'catalog_sync' }),
      ));

    it('58-enqueue-create-rejected', async () => {
      const spy = jest
        .spyOn(livenessPort, 'createQueuedRun')
        .mockRejectedValueOnce(new Error('create failed (injected)'));
      try {
        await runStep(
          '58-enqueue-create-rejected',
          post('/admin/tracking-liveness/catalog-probe'),
        );
      } finally {
        spy.mockRestore();
      }
    });

    it('59-duplicate-findone-rejected', async () => {
      const createSpy = jest
        .spyOn(livenessPort, 'createQueuedRun')
        .mockRejectedValueOnce({ code: 11000 });
      const findSpy = jest
        .spyOn(livenessPort, 'findInflightRun')
        .mockRejectedValueOnce(new Error('findOne failed (injected)'));
      try {
        await runStep(
          '59-duplicate-findone-rejected',
          post('/admin/tracking-liveness/catalog-probe'),
        );
      } finally {
        findSpy.mockRestore();
        createSpy.mockRestore();
      }
    });

    it('60-index-not-ready', () =>
      runCall('60-index-not-ready', 'ensureIndexReady', async () => {
        const spy = jest
          .spyOn(livenessPort, 'ensureRunIndexesOrThrow')
          .mockRejectedValueOnce(new Error('mongo down'));
        try {
          await liveness.ensureIndexReady();
          return { code: 'unexpected-ok' };
        } catch (error) {
          return errorCode(error);
        } finally {
          spy.mockRestore();
        }
      }));

    it('61-drain-catalog-find-failed', () =>
      runCall(
        '61-drain-catalog-find-failed',
        'drainNextRun',
        async () => {
          const spy = jest
            .spyOn(livenessPort, 'findOffersForProbe')
            .mockRejectedValueOnce(new Error('mongo down'));
          try {
            return await drain(13);
          } finally {
            spy.mockRestore();
          }
        },
        () => seedRun(13),
      ));

    it('62-relink-feed-load-failed', () =>
      runCall(
        '62-relink-feed-load-failed',
        'drainNextRun',
        () => drain(14),
        async () => {
          fixSeams.feedLoadError = new Error('involve down');
          await seedRun(14, { kind: 'relink_scan' });
        },
      ));

    it('63-catalog-probe-progress-batch', () =>
      runCall(
        '63-catalog-probe-progress-batch',
        'drainNextRun',
        () => drain(17),
        async () => {
          await seedRun(17);
          await insertOffers(5, 11);
        },
      ));

    it('64-hide-paused-hidden-zero', () =>
      runCall(
        '64-hide-paused-hidden-zero',
        'hidePausedActiveCatalog',
        async () => ({
          hidden: await liveness.hidePausedActiveCatalog(),
        }),
        () => {
          probeHop.mockResolvedValue(MERCHANT_HOP);
          accessProbe.mockResolvedValue(ACCESS_NETWORK);
        },
      ));

    it('65-persist-fresh-hide', () =>
      runCall(
        '65-persist-fresh-hide',
        'persistHopObservationAndMaybeHide',
        () =>
          persist({
            offerN: 3,
            observation: PAUSED_HOP,
            actor: 'system',
            label: 'Synthetic Brand 3',
          }),
        freshHidePrep,
      ));

    it('66-persist-fresh-hide-store-failure', () =>
      runCall(
        '66-persist-fresh-hide-store-failure',
        'persistHopObservationAndMaybeHide',
        async () => {
          const spy = jest
            .spyOn(livenessPort, 'tryHideLiveOnPausedHop')
            .mockRejectedValueOnce(new Error('mongo down'));
          try {
            await persist({
              offerN: 3,
              observation: PAUSED_HOP,
              actor: 'system',
              label: 'Synthetic Brand 3',
            });
            return { error: null };
          } catch (error) {
            return {
              error: error instanceof Error ? error.message : String(error),
            };
          } finally {
            spy.mockRestore();
          }
        },
        freshHidePrep,
      ));

    it('67-list-aggregate-store-failure', async () => {
      const spy = jest
        .spyOn(livenessPort, 'listHealthPage')
        .mockRejectedValueOnce(new Error('aggregate failed (injected)'));
      try {
        await runStep(
          '67-list-aggregate-store-failure',
          get('/admin/tracking-liveness?page=2&limit=2'),
        );
      } finally {
        spy.mockRestore();
      }
    });

    it('68-summary-aggregate-store-failure', async () => {
      const spy = jest
        .spyOn(livenessPort, 'groupHopClassCounts')
        .mockRejectedValueOnce(new Error('aggregate failed (injected)'));
      try {
        await runStep(
          '68-summary-aggregate-store-failure',
          get('/admin/tracking-liveness?page=1&limit=10'),
        );
      } finally {
        spy.mockRestore();
      }
    });

    it('69-summary-count-store-failure', async () => {
      const spy = jest
        .spyOn(livenessPort, 'countCatalogOffers')
        .mockResolvedValueOnce(4)
        .mockRejectedValueOnce(new Error('countDocuments failed (injected)'));
      try {
        await runStep(
          '69-summary-count-store-failure',
          get('/admin/tracking-liveness?page=1&limit=10'),
        );
      } finally {
        spy.mockRestore();
      }
    });

    it('70-summary-last-probe-store-failure', async () => {
      const spy = jest
        .spyOn(livenessPort, 'findLastSucceededCatalogProbe')
        .mockRejectedValueOnce(new Error('findOne failed (injected)'));
      try {
        await runStep(
          '70-summary-last-probe-store-failure',
          get('/admin/tracking-liveness?page=1&limit=10'),
        );
      } finally {
        spy.mockRestore();
      }
    });

    it('71-get-run-store-failure', async () => {
      const spy = jest
        .spyOn(livenessPort, 'findRunById')
        .mockRejectedValueOnce(new Error('findById failed (injected)'));
      try {
        await runStep(
          '71-get-run-store-failure',
          get(`/admin/tracking-liveness/runs/${RUN_ID(27).toHexString()}`),
        );
      } finally {
        spy.mockRestore();
      }
    });

    it('72-relink-write-store-failure', async () => {
      const spy = jest
        .spyOn(livenessPort, 'patchOfferById')
        .mockRejectedValueOnce(new Error('updateOne failed (injected)'));
      try {
        await runStep(
          '72-relink-write-store-failure',
          post(`/admin/tracking-liveness/${OID(2).toHexString()}/relink`),
          async () => {
            feedWarm = true;
            await seedRelinkCandidate();
          },
        );
      } finally {
        spy.mockRestore();
      }
    });

    it('73-unhide-override-store-failure', async () => {
      const spy = jest
        .spyOn(livenessPort, 'patchOfferById')
        .mockRejectedValueOnce(new Error('updateOne failed (injected)'));
      try {
        await runStep(
          '73-unhide-override-store-failure',
          post(`/admin/tracking-liveness/${OID(1).toHexString()}/unhide`, {
            override: true,
            reason: LONG_REASON,
          }),
        );
      } finally {
        spy.mockRestore();
      }
    });

    it('74-unhide-write-store-failure', async () => {
      const spy = jest
        .spyOn(livenessPort, 'patchOfferById')
        .mockRejectedValueOnce(new Error('updateOne failed (injected)'));
      try {
        await runStep(
          '74-unhide-write-store-failure',
          post(`/admin/tracking-liveness/${OID(2).toHexString()}/unhide`, {}),
          () => {
            probeHop.mockResolvedValue(MERCHANT_HOP);
          },
        );
      } finally {
        spy.mockRestore();
      }
    });

    it('75-clear-override-store-failure', async () => {
      const spy = jest
        .spyOn(livenessPort, 'patchOfferById')
        .mockRejectedValueOnce(new Error('updateOne failed (injected)'));
      try {
        await runStep(
          '75-clear-override-store-failure',
          post(
            `/admin/tracking-liveness/${OID(1).toHexString()}/clear-override`,
          ),
        );
      } finally {
        spy.mockRestore();
      }
    });

    it('76-hide-find-store-failure', () =>
      runCall(
        '76-hide-find-store-failure',
        'hidePausedActiveCatalog',
        async () => {
          const spy = jest
            .spyOn(livenessPort, 'findOffersForProbe')
            .mockRejectedValueOnce(new Error('mongo down'));
          try {
            return {
              hidden: await liveness.hidePausedActiveCatalog(),
              error: null,
            };
          } catch (error) {
            return {
              hidden: null,
              error: error instanceof Error ? error.message : String(error),
            };
          } finally {
            spy.mockRestore();
          }
        },
      ));

    it('77-claim-store-failure', () =>
      runCall('77-claim-store-failure', 'drainNextRun', async () => {
        const spy = jest
          .spyOn(livenessPort, 'claimNextQueuedRun')
          .mockRejectedValueOnce(new Error('mongo down'));
        try {
          await liveness.drainNextRun();
          return { error: null };
        } catch (error) {
          return {
            error: error instanceof Error ? error.message : String(error),
          };
        } finally {
          spy.mockRestore();
        }
      }));

    it('78-drain-fail-write-store-failure', () =>
      runCall(
        '78-drain-fail-write-store-failure',
        'drainNextRun',
        async () => {
          const findSpy = jest
            .spyOn(livenessPort, 'findOffersForProbe')
            .mockRejectedValueOnce(new Error('mongo down'));
          const patchSpy = jest
            .spyOn(livenessPort, 'patchRunById')
            .mockRejectedValueOnce(new Error('fail write down'));
          try {
            await liveness.drainNextRun();
            return { error: null };
          } catch (error) {
            return {
              error: error instanceof Error ? error.message : String(error),
            };
          } finally {
            patchSpy.mockRestore();
            findSpy.mockRestore();
          }
        },
        () => seedRun(18),
      ));

    it('79-probes-disabled-write-store-failure', () =>
      withProbesOff(() =>
        runCall(
          '79-probes-disabled-write-store-failure',
          'drainNextRun',
          async () => {
            const spy = jest
              .spyOn(livenessPort, 'patchRunById')
              .mockRejectedValueOnce(new Error('mongo down'));
            try {
              return await drain(15);
            } catch (error) {
              return {
                error: error instanceof Error ? error.message : String(error),
              };
            } finally {
              spy.mockRestore();
            }
          },
          () => seedRun(15),
        ),
      ));

    it('80-catalog-total-write-store-failure', () =>
      runCall(
        '80-catalog-total-write-store-failure',
        'drainNextRun',
        async () => {
          const origPatch = livenessPort.patchRunById.bind(livenessPort);
          const spy = jest
            .spyOn(livenessPort, 'patchRunById')
            .mockImplementation(async (runId, $set) => {
              if ($set.status !== 'failed' && typeof $set.total === 'number') {
                throw new Error('mongo down');
              }
              return origPatch(runId, $set);
            });
          try {
            return await drain(16);
          } finally {
            spy.mockRestore();
          }
        },
        () => seedRun(16),
      ));

    it('81-catalog-progress-batch-store-failure', () =>
      runCall(
        '81-catalog-progress-batch-store-failure',
        'drainNextRun',
        async () => {
          const origPatch = livenessPort.patchRunById.bind(livenessPort);
          let rejected = false;
          const spy = jest
            .spyOn(livenessPort, 'patchRunById')
            .mockImplementation(async (runId, $set) => {
              if (
                !rejected &&
                typeof $set.completed === 'number' &&
                $set.completed > 0 &&
                $set.status !== 'succeeded'
              ) {
                rejected = true;
                throw new Error('mongo down');
              }
              return origPatch(runId, $set);
            });
          try {
            const row = await drain(21);
            const offer11 = await readOffer(OID(11));
            return {
              status: row.status,
              error_code: row.error_code,
              offer11: offer11?.tracking_link ? null : null,
            };
          } finally {
            spy.mockRestore();
          }
        },
        async () => {
          await seedRun(21);
          await insertOffers(5, 11);
        },
      ));

    it('82-catalog-finish-store-failure', () =>
      runCall(
        '82-catalog-finish-store-failure',
        'drainNextRun',
        async () => {
          const origPatch = livenessPort.patchRunById.bind(livenessPort);
          const spy = jest
            .spyOn(livenessPort, 'patchRunById')
            .mockImplementation(async (runId, $set) => {
              if ($set.status === 'succeeded') {
                throw new Error('mongo down');
              }
              return origPatch(runId, $set);
            });
          try {
            return await drain(18);
          } finally {
            spy.mockRestore();
          }
        },
        () => seedRun(18),
      ));

    it('83-relink-feed-write-store-failure', () =>
      runCall(
        '83-relink-feed-write-store-failure',
        'drainNextRun',
        async () => {
          const origPatch = livenessPort.patchRunById.bind(livenessPort);
          const spy = jest
            .spyOn(livenessPort, 'patchRunById')
            .mockImplementation(async (runId, $set) => {
              if ($set.error_code === 'RELINK_NO_CANDIDATE') {
                throw new Error('mongo down');
              }
              return origPatch(runId, $set);
            });
          try {
            return await drain(19);
          } finally {
            spy.mockRestore();
          }
        },
        () => {
          fixSeams.feedLoadError = new Error('involve down');
          return seedRun(19, { kind: 'relink_scan' });
        },
      ));

    it('84-relink-find-store-failure', () =>
      runCall(
        '84-relink-find-store-failure',
        'drainNextRun',
        async () => {
          const spy = jest
            .spyOn(livenessPort, 'findOffersForProbe')
            .mockRejectedValueOnce(new Error('mongo down'));
          try {
            return await drain(20);
          } finally {
            spy.mockRestore();
          }
        },
        () => {
          feedWarm = true;
          return seedRun(20, { kind: 'relink_scan' });
        },
      ));

    it('85-relink-finish-store-failure', () =>
      runCall(
        '85-relink-finish-store-failure',
        'drainNextRun',
        async () => {
          const origPatch = livenessPort.patchRunById.bind(livenessPort);
          const spy = jest
            .spyOn(livenessPort, 'patchRunById')
            .mockImplementation(async (runId, $set) => {
              if ($set.status === 'succeeded') {
                throw new Error('mongo down');
              }
              return origPatch(runId, $set);
            });
          try {
            return await drain(21);
          } finally {
            spy.mockRestore();
          }
        },
        () => {
          feedWarm = true;
          return seedRun(21, { kind: 'relink_scan' });
        },
      ));

    it('86-catalog-sync-finish-store-failure', () =>
      runCall(
        '86-catalog-sync-finish-store-failure',
        'drainNextRun',
        async () => {
          const origPatch = livenessPort.patchRunById.bind(livenessPort);
          const spy = jest
            .spyOn(livenessPort, 'patchRunById')
            .mockImplementation(async (runId, $set) => {
              if ($set.status === 'succeeded') {
                throw new Error('mongo down');
              }
              return origPatch(runId, $set);
            });
          try {
            return await drain(22);
          } finally {
            spy.mockRestore();
          }
        },
        () => seedRun(22, { kind: 'catalog_sync' }),
      ));

    it('87-persist-merchant-store-failure', () =>
      runCall(
        '87-persist-merchant-store-failure',
        'persistHopObservationAndMaybeHide',
        async () => {
          const spy = jest
            .spyOn(livenessPort, 'persistHopFieldsOnly')
            .mockRejectedValueOnce(new Error('mongo down'));
          try {
            await persist({ offerN: 1, observation: MERCHANT_HOP });
            return { error: null };
          } catch (error) {
            return {
              error: error instanceof Error ? error.message : String(error),
            };
          } finally {
            spy.mockRestore();
          }
        },
      ));

    it('88-persist-was-live-store-failure', () =>
      runCall(
        '88-persist-was-live-store-failure',
        'persistHopObservationAndMaybeHide',
        async () => {
          const spy = jest
            .spyOn(livenessPort, 'tryHideLiveOnPausedHop')
            .mockRejectedValueOnce(new Error('mongo down'));
          try {
            await persist({
              offerN: 3,
              observation: PAUSED_HOP,
              actor: 'system',
              label: 'Synthetic Brand 3',
            });
            return { error: null };
          } catch (error) {
            return {
              error: error instanceof Error ? error.message : String(error),
            };
          } finally {
            spy.mockRestore();
          }
        },
        freshHidePrep,
      ));

    it('89-persist-already-hidden-store-failure', () =>
      runCall(
        '89-persist-already-hidden-store-failure',
        'persistHopObservationAndMaybeHide',
        async () => {
          const spy = jest
            .spyOn(livenessPort, 'tryHideWhenAutoHideAllowed')
            .mockRejectedValueOnce(new Error('mongo down'));
          try {
            await persist({
              offerN: 2,
              observation: PAUSED_HOP,
              actor: 'admin',
            });
            return { error: null };
          } catch (error) {
            return {
              error: error instanceof Error ? error.message : String(error),
            };
          } finally {
            spy.mockRestore();
          }
        },
      ));

    it('90-hide-paused-probes-off', () =>
      withProbesOff(() =>
        runCall(
          '90-hide-paused-probes-off',
          'hidePausedActiveCatalog',
          async () => ({
            hidden: await liveness.hidePausedActiveCatalog(),
          }),
        ),
      ));

    it('91-persist-skip-hide-store-failure', () =>
      runCall(
        '91-persist-skip-hide-store-failure',
        'persistHopObservationAndMaybeHide',
        async () => {
          const spy = jest
            .spyOn(livenessPort, 'tryHideWhenAutoHideAllowed')
            .mockRejectedValueOnce(new Error('mongo down'));
          try {
            await persist({ offerN: 1, observation: PAUSED_HOP });
            return { error: null };
          } catch (error) {
            return {
              error: error instanceof Error ? error.message : String(error),
            };
          } finally {
            spy.mockRestore();
          }
        },
        async () => {
          await pool.query(
            `UPDATE "${schema}".offers SET tracking_liveness_skip_auto_hide = true WHERE id = $1`,
            [OID(1).toHexString()],
          );
        },
      ));

    it('92-relink-apply-write-store-failure', () =>
      runCall(
        '92-relink-apply-write-store-failure',
        'drainNextRun',
        async () => {
          const spy = jest
            .spyOn(livenessPort, 'offerUpdateOne')
            .mockRejectedValueOnce(new Error('mongo down'));
          try {
            return await drain(26);
          } finally {
            spy.mockRestore();
          }
        },
        async () => {
          feedWarm = true;
          await seedRelinkCandidate();
          await seedRun(26, { kind: 'relink_scan' });
        },
      ));

    it('93-relink-kept-hidden', () =>
      runCall(
        '93-relink-kept-hidden',
        'drainNextRun',
        async () => {
          const prev = fixSeams.programmeRules.assertGoLiveAllowed;
          fixSeams.programmeRules.assertGoLiveAllowed = async () => {
            throw new ConflictException('go-live refused');
          };
          try {
            const row = await drain(25);
            const offer = await readOffer(OID(2));
            return {
              status: row.status ?? null,
              error_code: row.error_code ?? null,
              availability: offer?.partner_availability ?? null,
              counts: row.counts ?? null,
            };
          } finally {
            fixSeams.programmeRules.assertGoLiveAllowed = prev;
          }
        },
        async () => {
          feedWarm = true;
          await seedRun(25, { kind: 'relink_scan' });
          await seedRelinkCandidate();
        },
      ));

    it('94-enqueue-audit-store-failure', async () => {
      const spy = jest
        .spyOn(activityService, 'appendRequired')
        .mockRejectedValueOnce(new Error('mongo down'));
      try {
        await runStep(
          '94-enqueue-audit-store-failure',
          post('/admin/tracking-liveness/catalog-probe'),
        );
      } finally {
        spy.mockRestore();
      }
    });

    it('95-reap-store-failure', () =>
      runCall('95-reap-store-failure', 'drainNextRun', async () => {
        const spy = jest
          .spyOn(livenessPort, 'reapStaleRuns')
          .mockRejectedValueOnce(new Error('mongo down'));
        try {
          await liveness.drainNextRun();
          return { error: null };
        } catch (error) {
          return {
            error: error instanceof Error ? error.message : String(error),
          };
        } finally {
          spy.mockRestore();
        }
      }));

    it('96-vn-catalog-probe-enqueue', () =>
      asCaller(caller, { scope: vnScope }, () =>
        runStep(
          '96-vn-catalog-probe-enqueue',
          post('/admin/tracking-liveness/catalog-probe'),
        ),
      ));

    it('97-vn-drain-catalog-probe', () =>
      runCall(
        '97-vn-drain-catalog-probe',
        'drainNextRun',
        async () => {
          const run = await drain(28);
          const [th1, vn12] = await Promise.all([
            readOffer(OID(1)),
            readOffer(OID(12)),
          ]);
          return {
            status: run.status ?? null,
            total: run.total ?? null,
            completed: run.completed ?? null,
            counts: run.counts ?? null,
            th1Availability: th1?.partner_availability ?? null,
            vn12Availability: vn12?.partner_availability ?? null,
          };
        },
        async () => {
          probeHop.mockResolvedValue(PAUSED_HOP);
          await seedOffer(
            offerSeed(12, { countries_iso: ['VN'], offer_id: 8812 }),
          );
          await seedRun(28, { country_set: ['VN'] });
        },
      ));

    it('98-vn-catalog-probe-roundtrip', () =>
      runCall(
        '98-vn-catalog-probe-roundtrip',
        'enqueueAndDrainCatalogProbe',
        async () => {
          const queued = await liveness.enqueueCatalogProbe(
            vnAccess,
            adminRequest,
          );
          await liveness.drainNextRun();
          const [runRes, th1, vn12] = await Promise.all([
            pool.query(
              `SELECT total, counts FROM "${schema}".involve_tracking_liveness_runs WHERE id = $1`,
              [queued.run_id],
            ),
            readOffer(OID(1)),
            readOffer(OID(12)),
          ]);
          const run = runRes.rows[0] as Row | undefined;
          return {
            total: run?.total ?? null,
            counts: run?.counts ?? null,
            th1Availability: th1?.partner_availability ?? null,
            vn12Availability: vn12?.partner_availability ?? null,
          };
        },
        async () => {
          probeHop.mockResolvedValue(PAUSED_HOP);
          await seedOffer(
            offerSeed(12, { countries_iso: ['VN'], offer_id: 8812 }),
          );
        },
      ));

    it('99-vn-relink-scan-enqueue', () =>
      asCaller(caller, { scope: vnScope }, () =>
        runStep(
          '99-vn-relink-scan-enqueue',
          post('/admin/tracking-liveness/relink-scan'),
        ),
      ));

    it('100-vn-drain-relink-scan', () =>
      runCall(
        '100-vn-drain-relink-scan',
        'drainNextRun',
        async () => {
          const run = await drain(29);
          const [th2, vn12] = await Promise.all([
            readOffer(OID(2)),
            readOffer(OID(12)),
          ]);
          return {
            status: run.status ?? null,
            total: run.total ?? null,
            counts: run.counts ?? null,
            th2Link: th2?.tracking_link ?? null,
            vn12Link: vn12?.tracking_link ?? null,
          };
        },
        async () => {
          feedWarm = true;
          await seedRelinkCandidate();
          await seedVnRelinkCandidate();
          await seedRun(29, { kind: 'relink_scan', country_set: ['VN'] });
        },
      ));

    it('101-vn-relink-scan-roundtrip', () =>
      runCall(
        '101-vn-relink-scan-roundtrip',
        'enqueueAndDrainRelinkScan',
        async () => {
          const queued = await liveness.enqueueRelinkScan(
            vnAccess,
            adminRequest,
          );
          await liveness.drainNextRun();
          const [runRes, th2, vn12] = await Promise.all([
            pool.query(
              `SELECT total, counts FROM "${schema}".involve_tracking_liveness_runs WHERE id = $1`,
              [queued.run_id],
            ),
            readOffer(OID(2)),
            readOffer(OID(12)),
          ]);
          const run = runRes.rows[0] as Row | undefined;
          return {
            total: run?.total ?? null,
            counts: run?.counts ?? null,
            th2Link: th2?.tracking_link ?? null,
            vn12Link: vn12?.tracking_link ?? null,
          };
        },
        async () => {
          feedWarm = true;
          await seedRelinkCandidate();
          await seedVnRelinkCandidate();
        },
      ));

    it('102-empty-scope-get-run-hq-forbidden', () =>
      asCaller(
        caller,
        { scope: { kind: 'country' as const, countryCodes: [] } },
        () =>
          runStep(
            '102-empty-scope-get-run-hq-forbidden',
            get(`/admin/tracking-liveness/runs/${RUN_ID(1).toHexString()}`),
            () =>
              seedRun(1, {
                status: 'succeeded',
                country_set: 'all',
                finished_at: new Date('2099-01-01T00:00:00.000Z'),
              }),
          ),
      ));

    it('103-vn-probe-th-forbidden', () =>
      asCaller(caller, { scope: vnScope }, () =>
        runStep(
          '103-vn-probe-th-forbidden',
          post(`/admin/tracking-liveness/${OID(1).toHexString()}/probe`),
        ),
      ));

    it('104-vn-relink-th-forbidden', () =>
      asCaller(caller, { scope: vnScope }, () =>
        runStep(
          '104-vn-relink-th-forbidden',
          post(`/admin/tracking-liveness/${OID(2).toHexString()}/relink`),
          async () => {
            feedWarm = true;
            await seedRelinkCandidate();
          },
        ),
      ));

    it('105-vn-unhide-th-forbidden', () =>
      asCaller(caller, { scope: vnScope }, () =>
        runStep(
          '105-vn-unhide-th-forbidden',
          post(`/admin/tracking-liveness/${OID(2).toHexString()}/unhide`, {}),
        ),
      ));

    it('106-vn-clear-override-th-forbidden', () =>
      asCaller(caller, { scope: vnScope }, () =>
        runStep(
          '106-vn-clear-override-th-forbidden',
          post(
            `/admin/tracking-liveness/${OID(1).toHexString()}/clear-override`,
          ),
        ),
      ));

    it('107-list-decoys-page1', () =>
      runStep(
        '107-list-decoys-page1',
        get('/admin/tracking-liveness?page=1&limit=2'),
        async () => {
          await pool.query(
            `UPDATE "${schema}".offers SET tracking_hop_probed_at = $2 WHERE id = $1`,
            [OID(3).toHexString(), '2026-11-01T00:00:00.000Z'],
          );
          await pool.query(
            `UPDATE "${schema}".offers SET tracking_hop_probed_at = $2 WHERE id = $1`,
            [OID(4).toHexString(), '2026-10-01T00:00:00.000Z'],
          );
          await seedOffer(
            offerSeed(13, {
              offer_id: 6013,
              status: 'pending_review',
              tracking_hop_class: 'paused_interstitial',
            }),
          );
          await seedOffer(
            offerSeed(14, {
              offer_id: 6014,
              disabled: true,
              tracking_hop_class: 'paused_interstitial',
            }),
          );
          await seedOffer(
            offerSeed(15, {
              offer_id: 6015,
              source: 'shopee',
              tracking_hop_class: 'paused_interstitial',
            }),
          );
        },
      ));

    it('108-enqueue-ignores-other-stale-kind', () =>
      runCall(
        '108-enqueue-ignores-other-stale-kind',
        'enqueueCatalogProbe',
        async () => {
          const queued = await liveness.enqueueCatalogProbe(
            hqAccess,
            adminRequest,
          );
          const other = await readRun(32);
          return {
            enqueuedStatus: queued.status,
            otherKindStatus: other.status ?? null,
          };
        },
        () => {
          const stale = new Date(STEP_BASE.getTime() - 25 * 60_000);
          return seedRun(32, {
            kind: 'relink_scan',
            status: 'running',
            started_at: stale,
            progressed_at: stale,
            createdAt: stale,
            updatedAt: stale,
          });
        },
      ));

    it('109-drain-claims-oldest-first', () =>
      runCall(
        '109-drain-claims-oldest-first',
        'drainNextRun',
        async () => {
          await liveness.drainNextRun();
          const [older, newer] = await Promise.all([readRun(33), readRun(34)]);
          return {
            olderStatus: older.status ?? null,
            newerStatus: newer.status ?? null,
          };
        },
        async () => {
          const olderAt = new Date(STEP_BASE.getTime() - 10 * 60_000);
          const newerAt = new Date(STEP_BASE.getTime() - 5 * 60_000);
          await seedRun(33, {
            kind: 'catalog_sync',
            status: 'queued',
            createdAt: olderAt,
            updatedAt: olderAt,
            progressed_at: olderAt,
          });
          await seedRun(34, {
            kind: 'catalog_probe',
            status: 'queued',
            createdAt: newerAt,
            updatedAt: newerAt,
            progressed_at: newerAt,
          });
        },
      ));

    it('110-vn-probe-multi-market-forbidden', () =>
      asCaller(caller, { scope: vnScope }, () =>
        runStep(
          '110-vn-probe-multi-market-forbidden',
          post(`/admin/tracking-liveness/${OID(1).toHexString()}/probe`),
          async () => {
            await pool.query(
              `UPDATE "${schema}".offers SET countries_iso = '["TH","VN"]'::jsonb WHERE id = $1`,
              [OID(1).toHexString()],
            );
          },
        ),
      ));
  },
);
