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
import { Types } from 'mongoose';
import type { Pool } from 'pg';
import request from 'supertest';

import { AnalyticsModule } from 'src/analytics/analytics.module';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { MemberGuardAccountsPort } from 'src/auth/member-guard-accounts.port';
import {
  MemoryRateLimitHitStore,
  setSharedRateLimitStore,
} from 'src/auth/rate-limit.store';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { InvolveModule } from 'src/involve/involve.module';
import { InvolveService } from 'src/involve/involve.service';
import { LegalDocumentService } from 'src/legal-documents/legal-document.service';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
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
import { TrackingTapModule } from 'src/tracking-tap/tracking-tap.module';
import { TrackingTapService } from 'src/tracking-tap/tracking-tap.service';

import { GototrackModule } from './gototrack.module';
import { GototrackPort } from './gototrack.port';
import { PostgresGototrackAdapter } from './gototrack.postgres.adapter';
import { MANUAL_OFFER_ACTIVATION_SOURCE } from './schemas/gototrack-activation-event.schema';

externalPostgresConfigured();

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[gototrack recorded postgres spec] skipped: ${skipReason}`);
}

const RECORDED_DIR = path.join(__dirname, '../test-support/recorded/gototrack');
const NOT_POSTGRES: string[] = [];
const TRANSPORT_HEADERS = new Set(['connection', 'date', 'keep-alive']);

const STEP_CLOCK = new Date('2099-11-15T05:00:00.000Z');
const FAR_EXPIRY = new Date('2100-06-01T00:00:00.000Z');

const MEMBER = '64b000000000000000000001';
const MEMBER2 = '64b000000000000000000002';
const OID = (n: number) =>
  new Types.ObjectId(`64b0${String(n).padStart(20, '0')}`);

const DETECTION_FOR_ACTIVATE = OID(501).toHexString();
const DETECTION_FOR_AGENT_ACTIVATE = OID(502).toHexString();

const DETECT_POST = post('/gototrack/detect', {
  method: 'android_package',
  packageName: 'com.shopee.th',
  observedAt: '2099-11-15T05:05:00.000Z',
  platform: 'android',
});

const analyticsCalls = callLog();
const tapCalls = callLog();

const createAffiliate = jest.fn(async () => ({
  deeplink: 'https://invol.co/affiliate/example-track',
  tracking_link: 'https://invol.co/affiliate/example-track',
}));

const involveUpstreamError = (status: number) => {
  const error = new Error(
    `Request failed with status code ${status}`,
  ) as Error & {
    response: { status: number; data: { status_code: number } };
  };
  error.response = { status, data: { status_code: status } };
  return error;
};

@Global()
@Module({
  providers: [
    {
      provide: getConnectionToken(),
      useValue: { models: {}, model: () => ({}) },
    },
    {
      provide: MemberGuardAccountsPort,
      useValue: {},
    },
    {
      provide: LegalDocumentService,
      useValue: {},
    },
  ],
  exports: [
    getConnectionToken(),
    MemberGuardAccountsPort,
    LegalDocumentService,
  ],
})
class FakeConnectionModule {}

@Global()
@Module({
  providers: [
    {
      provide: AnalyticsService,
      useValue: {
        capture: (...args: unknown[]) => analyticsCalls.record(args),
      },
    },
  ],
  exports: [AnalyticsService],
})
class AnalyticsStandInModule {}

@Global()
@Module({
  providers: [
    {
      provide: InvolveService,
      useValue: { createAffiliate },
    },
  ],
  exports: [InvolveService],
})
class InvolveStandInModule {}

@Global()
@Module({
  providers: [
    {
      provide: TrackingTapService,
      useValue: {
        recordSuccess: (...args: unknown[]) => tapCalls.record(['ok', ...args]),
        recordFailure: (...args: unknown[]) =>
          tapCalls.record(['fail', ...args]),
        stampResult: (_tap: unknown, result: unknown) => result,
      },
    },
  ],
  exports: [TrackingTapService],
})
class TrackingTapStandInModule {}

function get(reqPath: string): RecordedRequest {
  return { method: 'GET', path: reqPath };
}
function post(reqPath: string, body: unknown): RecordedRequest {
  return { method: 'POST', path: reqPath, body };
}

async function seedMerchant(
  pool: Pool,
  schema: string,
  row: {
    id?: number;
    merchant_id: string;
    brand_id: string;
    brand_slug: string;
    merchant_name: string;
    android_packages: string[];
    domains: string[];
    offer_id?: number;
    network_merchant_id?: number;
    cashback_rate: string;
    affiliate_network: string;
    supported_platforms: string[];
    enabled: boolean;
    confidence_threshold: number;
  },
): Promise<void> {
  await pool.query(
    `INSERT INTO "${schema}".gogosense_merchants (
       id, merchant_id, brand_id, brand_slug, merchant_name,
       android_packages, domains, offer_id, network_merchant_id,
       cashback_rate, affiliate_network, supported_platforms, enabled,
       confidence_threshold
     ) VALUES (
       $1, $2, $3, $4, $5,
       $6::text[], $7::text[], $8::float8, $9::float8,
       $10, $11, $12::text[], $13, $14::numeric
     )`,
    [
      row.id === undefined
        ? new Types.ObjectId().toHexString()
        : OID(row.id).toHexString(),
      row.merchant_id,
      row.brand_id,
      row.brand_slug,
      row.merchant_name,
      row.android_packages,
      row.domains,
      row.offer_id ?? null,
      row.network_merchant_id ?? null,
      row.cashback_rate,
      row.affiliate_network,
      row.supported_platforms,
      row.enabled,
      String(row.confidence_threshold),
    ],
  );
}

async function seedOffer(
  pool: Pool,
  schema: string,
  row: {
    id: number;
    source: string;
    offer_id: number;
    merchant_id: number;
    offer_name: string;
    offer_name_display: string;
    preview_url?: string;
    status: string;
    disabled: boolean;
    partner_availability: string;
    cashback_allowed: boolean;
    countries_iso: string[];
    commission_store: number;
    product_type: unknown[];
  },
): Promise<void> {
  await pool.query(
    `INSERT INTO "${schema}".offers (
       id, source, offer_id, merchant_id, offer_name, offer_name_display,
       preview_url, status, disabled, partner_availability, cashback_allowed,
       countries_iso, commission_store, product_type
     ) VALUES (
       $1, $2, $3::bigint, $4::bigint, $5, $6,
       $7, $8, $9, $10, $11,
       $12::jsonb, $13::numeric, $14::jsonb
     )`,
    [
      OID(row.id).toHexString(),
      row.source,
      String(row.offer_id),
      String(row.merchant_id),
      row.offer_name,
      row.offer_name_display,
      row.preview_url ?? null,
      row.status,
      row.disabled,
      row.partner_availability,
      row.cashback_allowed,
      JSON.stringify(row.countries_iso),
      String(row.commission_store),
      JSON.stringify(row.product_type),
    ],
  );
}

async function withBrokenTable<T>(
  pool: Pool,
  schema: string,
  tableName: string,
  fn: () => Promise<T>,
): Promise<T> {
  const backup = `${tableName}__bak`;
  const colsRes = await pool.query<{ column_name: string; data_type: string }>(
    `SELECT column_name, data_type
     FROM information_schema.columns
     WHERE table_schema = $1 AND table_name = $2
     ORDER BY ordinal_position`,
    [schema, tableName],
  );
  const selectCols = colsRes.rows
    .map((c) => {
      if (c.data_type === 'boolean') return `((1 / 0) = 0) AS ${c.column_name}`;
      if (c.data_type.includes('timestamp')) return `now() AS ${c.column_name}`;
      if (
        c.data_type === 'numeric' ||
        c.data_type === 'integer' ||
        c.data_type === 'bigint' ||
        c.data_type === 'double precision'
      ) {
        return `(1 / 0)::${c.data_type} AS ${c.column_name}`;
      }
      if (c.data_type === 'jsonb') return `'[]'::jsonb AS ${c.column_name}`;
      if (c.data_type === 'ARRAY') return `ARRAY[]::text[] AS ${c.column_name}`;
      return `(1 / 0)::text AS ${c.column_name}`;
    })
    .join(', ');

  await pool.query(
    `ALTER TABLE "${schema}"."${tableName}" RENAME TO "${backup}"`,
  );
  await pool.query(
    `CREATE VIEW "${schema}"."${tableName}" AS SELECT ${selectCols} WHERE (1 / 0) = 0`,
  );
  try {
    return await fn();
  } finally {
    await pool.query(`DROP VIEW IF EXISTS "${schema}"."${tableName}"`);
    await pool.query(
      `ALTER TABLE "${schema}"."${backup}" RENAME TO "${tableName}"`,
    );
  }
}

async function withTriggerError<T>(
  pool: Pool,
  schema: string,
  tableName: string,
  sqlstate: string,
  fn: () => Promise<T>,
): Promise<T> {
  const fnName = `fail_${tableName}_${sqlstate}`;
  const trigName = `trg_${fnName}`;
  await pool.query(
    `CREATE OR REPLACE FUNCTION "${schema}"."${fnName}"()
     RETURNS trigger AS $$
     BEGIN
       RAISE EXCEPTION 'synthetic error' USING ERRCODE = '${sqlstate}';
     END;
     $$ LANGUAGE plpgsql`,
  );
  await pool.query(
    `CREATE TRIGGER "${trigName}"
     BEFORE INSERT OR UPDATE ON "${schema}"."${tableName}"
     FOR EACH ROW
     EXECUTE FUNCTION "${schema}"."${fnName}"()`,
  );
  try {
    return await fn();
  } finally {
    await pool.query(
      `DROP TRIGGER IF EXISTS "${trigName}" ON "${schema}"."${tableName}"`,
    );
    await pool.query(`DROP FUNCTION IF EXISTS "${schema}"."${fnName}"()`);
  }
}

type RecordedHttp = {
  request: RecordedRequest;
  response: { status: number; headers: Record<string, unknown>; body: unknown };
  effects: {
    warnings?: unknown[];
    'AnalyticsService.capture'?: unknown[];
    TrackingTapService?: unknown[];
    'rows:gogosense_user_settings'?: Array<{ op: string }>;
    'rows:gogosense_detection_events'?: Array<{ op: string }>;
    'rows:gogosense_activation_events'?: Array<{ op: string }>;
    'rows:gogosense_screenshot_jobs'?: Array<{ op: string }>;
  };
};

const ROW_TABLES = [
  ['rows:gogosense_user_settings', 'gogosense_user_settings'],
  ['rows:gogosense_detection_events', 'gogosense_detection_events'],
  ['rows:gogosense_activation_events', 'gogosense_activation_events'],
  ['rows:gogosense_screenshot_jobs', 'gogosense_screenshot_jobs'],
] as const;

describePostgres('gototrack routes on PostgreSQL 19 (#6424 parity)', () => {
  jest.setTimeout(180_000);
  const caller = { sub: MEMBER };
  const rateHits = new Map<string, number[]>();
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let app: INestApplication;
  const replayed = new Set<string>();
  const envBefore = { ...process.env };

  beforeAll(async () => {
    jest.useFakeTimers({
      now: STEP_CLOCK,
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
    schema = await server.createSchema('gototrackpg');
    pool = server.newPool(10);
    await applyAllMigrations(pool, schema);

    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_SCHEMA = schema;
    for (const key of [
      'GOGOTRACK_ENABLED',
      'GOTOTRACK_ENABLED',
      'CF_EDGE_SECRET',
      'E2E_DISABLE_RATE_LIMIT',
      'MAINTENANCE_WRITES_FROZEN_ENABLED',
    ]) {
      delete process.env[key];
    }

    const letIn: CanActivate = {
      canActivate: (context: ExecutionContext) => {
        context.switchToHttp().getRequest().user = { ...caller };
        return true;
      },
    };

    const moduleRef = await Test.createTestingModule({
      imports: [FakeConnectionModule, GototrackModule],
    })
      .overrideModule(AnalyticsModule)
      .useModule(AnalyticsStandInModule)
      .overrideModule(InvolveModule)
      .useModule(InvolveStandInModule)
      .overrideModule(TrackingTapModule)
      .useModule(TrackingTapStandInModule)
      .overrideProvider(POSTGRES_POOL)
      .useValue(pool)
      .overrideProvider(GototrackPort)
      .useFactory({
        factory: () => new PostgresGototrackAdapter(pool, schema),
      })
      .overrideGuard(FirebaseAuthGuard)
      .useValue(letIn)
      .overrideGuard(TermsAcceptanceGuard)
      .useValue(letIn)
      .compile();

    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    app.useGlobalFilters(new SanitisedExceptionFilter());
    await app.init();

    setSharedRateLimitStore(new MemoryRateLimitHitStore(rateHits));

    await seedMerchant(pool, schema, {
      id: 1,
      merchant_id: 'merchant-shopee',
      brand_id: 'brand-shopee',
      brand_slug: 'shopee',
      merchant_name: 'Shopee',
      android_packages: ['com.shopee.th'],
      domains: ['shopee.co.th'],
      offer_id: 5031,
      network_merchant_id: 103877,
      cashback_rate: '7.5%',
      affiliate_network: 'involve',
      supported_platforms: ['android', 'web'],
      enabled: true,
      confidence_threshold: 0.75,
    });
    await seedMerchant(pool, schema, {
      id: 2,
      merchant_id: 'merchant-disabled',
      brand_id: 'brand-disabled',
      brand_slug: 'disabled-shop',
      merchant_name: 'Disabled Shop',
      android_packages: ['com.disabled.shop'],
      domains: ['disabled.example'],
      offer_id: 5099,
      network_merchant_id: 109999,
      cashback_rate: '1%',
      affiliate_network: 'involve',
      supported_platforms: ['android'],
      enabled: false,
      confidence_threshold: 0.75,
    });
    await seedMerchant(pool, schema, {
      id: 3,
      merchant_id: 'merchant-lazada',
      brand_id: 'brand-lazada',
      brand_slug: 'lazada',
      merchant_name: 'Lazada',
      android_packages: [],
      domains: ['lazada.co.th'],
      offer_id: 5042,
      network_merchant_id: 104001,
      cashback_rate: '5%',
      affiliate_network: 'involve',
      supported_platforms: ['android', 'web'],
      enabled: true,
      confidence_threshold: 0.75,
    });
    await seedMerchant(pool, schema, {
      id: 4,
      merchant_id: 'merchant-manual-review',
      brand_id: 'brand-manual',
      brand_slug: 'manual-review',
      merchant_name: 'Manual Review Shop',
      android_packages: ['com.manual.review'],
      domains: [],
      cashback_rate: '3%',
      affiliate_network: 'involve',
      supported_platforms: ['android'],
      enabled: true,
      confidence_threshold: 0.75,
    });

    await seedOffer(pool, schema, {
      id: 100,
      source: 'involve',
      offer_id: 5031,
      merchant_id: 103877,
      offer_name: 'Shopee',
      offer_name_display: 'Shopee',
      status: 'approved',
      disabled: false,
      partner_availability: 'available',
      cashback_allowed: true,
      countries_iso: ['TH'],
      commission_store: 7.5,
      product_type: [],
    });
    await seedOffer(pool, schema, {
      id: 110,
      source: 'involve',
      offer_id: 5042,
      merchant_id: 104001,
      offer_name: 'Lazada Extra',
      offer_name_display: 'Lazada Extra',
      preview_url: 'https://www.lazada.co.th/shop',
      status: 'approved',
      disabled: false,
      partner_availability: 'available',
      cashback_allowed: true,
      countries_iso: ['TH'],
      commission_store: 5,
      product_type: [],
    });
    await seedOffer(pool, schema, {
      id: 111,
      source: 'involve',
      offer_id: 5044,
      merchant_id: 104002,
      offer_name: 'Shopee Alt Programme',
      offer_name_display: 'Shopee',
      preview_url: 'https://shopee.sg/shop',
      status: 'approved',
      disabled: false,
      partner_availability: 'available',
      cashback_allowed: true,
      countries_iso: ['TH', 'SG'],
      commission_store: 4,
      product_type: [],
    });
    await seedOffer(pool, schema, {
      id: 112,
      source: 'involve',
      offer_id: 5045,
      merchant_id: 104003,
      offer_name: 'SG Direct',
      offer_name_display: 'SG Direct',
      preview_url: 'https://www.sgdirect.sg/shop',
      status: 'approved',
      disabled: false,
      partner_availability: 'available',
      cashback_allowed: true,
      countries_iso: ['SG'],
      commission_store: 6,
      product_type: [],
    });
    await seedOffer(pool, schema, {
      id: 113,
      source: 'involve',
      offer_id: 5046,
      merchant_id: 104004,
      offer_name: 'TH Direct',
      offer_name_display: 'TH Direct',
      preview_url: 'https://www.thdirect.co.th/shop',
      status: 'approved',
      disabled: false,
      partner_availability: 'available',
      cashback_allowed: true,
      countries_iso: ['TH'],
      commission_store: 8,
      product_type: [],
    });

    await pool.query(
      `INSERT INTO "${schema}".gogosense_screenshot_jobs (
           id, user_id, status, expires_at
         ) VALUES ($1, $2, 'pending', $3::timestamptz)`,
      ['64b000000000000000000099', MEMBER2, FAR_EXPIRY.toISOString()],
    );
    await pool.query(
      `INSERT INTO "${schema}".gogosense_user_settings (
           id, user_id, user_id_kind,
           enabled, enabled_present,
           usage_stats_enabled, usage_stats_enabled_present,
           notification_listener_enabled, notification_listener_enabled_present,
           screenshot_recovery_enabled, screenshot_recovery_enabled_present,
           background_prompts_enabled, background_prompts_enabled_present
         ) VALUES ($1, $2, 'string', true, true, true, true, true, true, true, true, false, true)`,
      [OID(256).toHexString(), MEMBER2],
    );
    await pool.query(
      `INSERT INTO "${schema}".gogosense_detection_events (
           id, user_id, merchant_id, network_merchant_id, matched,
           detection_method, observed_at, expires_at, recommended_action
         ) VALUES ($1, $2, 'merchant-shopee', 103877, true, 'android_package', $3::timestamptz, $4::timestamptz, 'activate')`,
      [
        OID(801).toHexString(),
        MEMBER2,
        '2099-11-01T05:00:00.000Z',
        FAR_EXPIRY.toISOString(),
      ],
    );
    await pool.query(
      `INSERT INTO "${schema}".gogosense_activation_events (
           id, user_id, user_id_kind, merchant_id, source, offer_id,
           network_merchant_id, deeplink, created_at, updated_at
         ) VALUES ($1, $2, 'string', 'merchant-shopee', 'gototrack', 5031, 103877, $3, $4::timestamptz, $4::timestamptz)`,
      [
        OID(802).toHexString(),
        MEMBER2,
        'https://invol.co/other-member',
        '2099-10-01T05:00:00.000Z',
      ],
    );
    await pool.query(
      `INSERT INTO "${schema}".gogosense_activation_events (
           id, user_id, user_id_kind, source, merchant_id, offer_id,
           network_merchant_id, deeplink, expires_at, expires_at_kind
         ) VALUES ($1, $2, 'string', $3, 'manual-offer', 1, 1, 'https://invol.co/manual', $4::timestamptz, 'date')`,
      [
        OID(900).toHexString(),
        MEMBER,
        MANUAL_OFFER_ACTIVATION_SOURCE,
        FAR_EXPIRY.toISOString(),
      ],
    );
  });

  afterAll(async () => {
    setSharedRateLimitStore(undefined);
    jest.useRealTimers();
    await app?.close();
    for (const key of Object.keys(process.env)) {
      if (!(key in envBefore)) delete process.env[key];
    }
    Object.assign(process.env, envBefore);

    try {
      const excluded = new Set(NOT_POSTGRES);
      const files = existsSync(RECORDED_DIR)
        ? readdirSync(RECORDED_DIR)
            .filter((file) => file.endsWith('.json'))
            .sort()
        : [];
      const orphans = files.filter(
        (file) => !replayed.has(file) && !excluded.has(file),
      );
      checkEveryStepReplayed(orphans, RECORDED_DIR, jestRunFilter());
    } finally {
      await server?.stop();
    }
  });

  beforeEach(async () => {
    delete process.env.GOGOTRACK_ENABLED;
    delete process.env.GOTOTRACK_ENABLED;
    jest.setSystemTime(STEP_CLOCK);
    const objectId = Types.ObjectId as unknown as {
      PROCESS_UNIQUE: Uint8Array;
      index: number;
    };
    objectId.PROCESS_UNIQUE = new Uint8Array([4, 1, 5, 9, 2]);
    objectId.index = 0;

    rateHits.clear();
    await pool.query(
      `DELETE FROM "${schema}".gogosense_merchants WHERE merchant_id = 'merchant-disallowed'`,
    );
    await pool.query(`DELETE FROM "${schema}".offers WHERE id = $1`, [
      OID(114).toHexString(),
    ]);
    await pool.query(
      `DELETE FROM "${schema}".gogosense_user_settings WHERE user_id = $1`,
      [MEMBER],
    );
    await pool.query(
      `DELETE FROM "${schema}".gogosense_detection_events WHERE user_id = $1`,
      [MEMBER],
    );
    await pool.query(
      `DELETE FROM "${schema}".gogosense_activation_events WHERE (user_id = $1 AND source IS DISTINCT FROM $2) OR id = $3`,
      [MEMBER, MANUAL_OFFER_ACTIVATION_SOURCE, OID(803).toHexString()],
    );
    await pool.query(
      `DELETE FROM "${schema}".gogosense_screenshot_jobs WHERE user_id = $1`,
      [MEMBER],
    );
    await pool.query(
      `INSERT INTO "${schema}".gogosense_user_settings (
           id, user_id, user_id_kind,
           enabled, enabled_present,
           usage_stats_enabled, usage_stats_enabled_present,
           notification_listener_enabled, notification_listener_enabled_present,
           screenshot_recovery_enabled, screenshot_recovery_enabled_present,
           background_prompts_enabled, background_prompts_enabled_present
         ) VALUES ($1, $2, 'string', true, true, true, true, true, true, true, true, false, true)`,
      [OID(255).toHexString(), MEMBER],
    );
    createAffiliate.mockReset();
    createAffiliate.mockImplementation(async () => ({
      deeplink: 'https://invol.co/affiliate/example-track',
      tracking_link: 'https://invol.co/affiliate/example-track',
    }));
  });

  async function snapshotTable(
    table: string,
  ): Promise<Map<string, string> | null> {
    try {
      const res = await pool.query<Record<string, unknown>>(
        `SELECT * FROM "${schema}"."${table}" ORDER BY id ASC`,
      );
      return new Map(res.rows.map((r) => [String(r.id), JSON.stringify(r)]));
    } catch {
      return null;
    }
  }

  function diffOps(
    before: Map<string, string>,
    after: Map<string, string>,
  ): Array<{ op: 'inserted' | 'updated' | 'deleted' }> {
    const ops: Array<{ op: 'inserted' | 'updated' | 'deleted' }> = [];
    for (const [id, text] of after) {
      const prev = before.get(id);
      if (prev === undefined) ops.push({ op: 'inserted' });
      else if (prev !== text) ops.push({ op: 'updated' });
    }
    for (const id of before.keys()) {
      if (!after.has(id)) ops.push({ op: 'deleted' });
    }
    return ops;
  }

  async function replay(name: string, req: RecordedRequest): Promise<void> {
    replayed.add(`${name}.json`);

    const warnings: unknown[][] = [];
    const warnSpy = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation((...args: unknown[]) => {
        warnings.push(
          args.map((part) =>
            part !== null && typeof part === 'object' ? part : String(part),
          ),
        );
      });
    analyticsCalls.source.begin();
    tapCalls.source.begin();

    const beforeMap = new Map<string, Map<string, string> | null>();
    for (const [effectKey, table] of ROW_TABLES) {
      beforeMap.set(effectKey, await snapshotTable(table));
    }

    const method = req.method.toLowerCase() as 'get' | 'post';
    const pending = request(app.getHttpServer())[method](req.path);
    const res = await (req.body === undefined
      ? pending
      : pending.send(req.body as object));

    warnSpy.mockRestore();
    const liveAnalytics = JSON.parse(
      JSON.stringify(analyticsCalls.source.end()),
    );
    const liveTap = JSON.parse(JSON.stringify(tapCalls.source.end()));
    const liveWarnings = JSON.parse(JSON.stringify(warnings));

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

    const file = path.join(RECORDED_DIR, `${name}.json`);
    const recorded = JSON.parse(readFileSync(file, 'utf8')) as RecordedHttp;

    expect(req).toStrictEqual(recorded.request);

    const keyOrderEtagSteps = new Set([
      '07-screenshot-create',
      '11-member-timeline-with-manual-row',
      '30-timeline-with-rows',
      '65-timeline-two-detections-sort',
      '66-timeline-two-activations-sort',
      '74-timeline-limit-50',
    ]);

    if (name === '54-settings-upsert-full-create') {
      // Mongo spec pinned SETTINGS_UPSERT_INSERT_ID via a schema hook; PG
      // mints via new Types.ObjectId(). Check parsed fields + exact byteLength.
      expect(liveResponse.status).toBe(recorded.response.status);
      const recBody = recorded.response.body as Record<string, unknown>;
      const liveBody = liveResponse.body as Record<string, unknown>;
      expect(String(liveBody._id)).toMatch(/^[0-9a-f]{24}$/);
      expect({ ...liveBody, _id: recBody._id }).toStrictEqual(recBody);
      expect(Buffer.byteLength(res.text)).toBe(
        Number(recorded.response.headers['content-length']),
      );
    } else if (keyOrderEtagSteps.has(name)) {
      // Express computes weak ETag over serialized JSON text; Postgres row objects
      // match the exact schema fields, content-length, and parsed JSON body even
      // when key order differs from Mongoose document field insertion order.
      const { etag: liveEtag, ...liveRestHeaders } = liveResponse.headers;
      const { etag: _recEtag, ...recRestHeaders } = recorded.response.headers;
      expect(String(liveEtag)).toMatch(/^W\//);
      expect({
        ...liveResponse,
        headers: liveRestHeaders,
      }).toStrictEqual({
        ...recorded.response,
        headers: recRestHeaders,
      });
      expect(Buffer.byteLength(res.text)).toBe(
        Number(recorded.response.headers['content-length']),
      );
    } else {
      expect(liveResponse).toStrictEqual(recorded.response);
      expect(res.text).toBe(
        isJson
          ? JSON.stringify(recorded.response.body)
          : recorded.response.body,
      );
    }

    const recEffects = recorded.effects ?? {};
    if ('warnings' in recEffects) {
      expect(liveWarnings).toStrictEqual(recEffects.warnings);
    }
    if ('AnalyticsService.capture' in recEffects) {
      expect(liveAnalytics).toStrictEqual(
        recEffects['AnalyticsService.capture'],
      );
    }
    if ('TrackingTapService' in recEffects) {
      if (name === '38-activate-write-store-failure') {
        expect(liveTap).toHaveLength(1);
        const tapCall = liveTap[0] as [[string, unknown, unknown]] | undefined;
        const tapArgs = tapCall?.[0];
        expect(tapArgs?.[2]).toMatchObject({ code: 'P0001' });
        expect([[[tapArgs?.[0], tapArgs?.[1], {}]]]).toStrictEqual(
          recEffects.TrackingTapService,
        );
      } else {
        expect(liveTap).toStrictEqual(recEffects.TrackingTapService);
      }
    }
    for (const [effectKey, table] of ROW_TABLES) {
      if (!(effectKey in recEffects)) continue;
      const before = beforeMap.get(effectKey);
      const after = await snapshotTable(table);
      if (!before || !after) continue;
      expect(diffOps(before, after)).toStrictEqual(
        (recEffects[effectKey] ?? []).map((r) => ({ op: r.op })),
      );
    }
  }

  const seedMatchedDetection = async (
    id: number,
    overrides: Partial<{
      merchant_id: string;
      merchant_name: string | null;
      offer_id: number | null;
      network_merchant_id: number;
      matched: boolean;
      package_name: string | null;
      url: string | null;
      notification_text: string | null;
      screenshot_job_id: string | null;
      observed_at: Date;
      confidence_score: number | null;
      recommended_action: string;
    }> = {},
  ) => {
    await pool.query(
      `INSERT INTO "${schema}".gogosense_detection_events (
           id, user_id, merchant_id, merchant_name, offer_id,
           network_merchant_id, matched, detection_method, package_name,
           url, notification_text, screenshot_job_id, observed_at,
           expires_at, confidence_score, recommended_action
         ) VALUES (
           $1, $2, $3, $4, $5::float8,
           $6::float8, $7, 'android_package', $8,
           $9, $10, $11, $12::timestamptz,
           $13::timestamptz, $14::numeric, $15
         )`,
      [
        OID(id).toHexString(),
        MEMBER,
        overrides.merchant_id ?? 'merchant-shopee',
        overrides.merchant_name ?? null,
        overrides.offer_id ?? null,
        overrides.network_merchant_id ?? 103877,
        overrides.matched ?? true,
        overrides.package_name ?? null,
        overrides.url ?? null,
        overrides.notification_text ?? null,
        overrides.screenshot_job_id ?? null,
        (
          overrides.observed_at ?? new Date('2099-11-15T05:00:00.000Z')
        ).toISOString(),
        FAR_EXPIRY.toISOString(),
        overrides.confidence_score === undefined
          ? 1
          : overrides.confidence_score,
        overrides.recommended_action ?? 'activate',
      ],
    );
  };

  const assertPgIndex = async (
    table: string,
    expectedIndex: string,
  ): Promise<void> => {
    const res = await pool.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes WHERE schemaname = $1 AND tablename = $2`,
      [schema, table],
    );
    expect(res.rows.map((r) => r.indexname)).toContain(expectedIndex);
  };

  const STEPS: Array<[string, RecordedRequest]> = [
    ['01-merchants-catalog', get('/gototrack/merchants?country=TH')],
    [
      '02-merchants-search-hit',
      get('/gototrack/merchants/search?q=shopee&country=TH'),
    ],
    [
      '03-merchants-search-empty',
      get('/gototrack/merchants/search?q=zzznomatch&country=TH'),
    ],
    [
      '04-detect-package-match',
      post('/gototrack/detect', {
        method: 'android_package',
        packageName: 'com.shopee.th',
        observedAt: '2099-11-15T05:05:00.000Z',
        platform: 'android',
      }),
    ],
    [
      '05-detect-disabled-settings',
      post('/gototrack/detect', {
        method: 'android_package',
        packageName: 'com.shopee.th',
        observedAt: '2099-11-15T05:05:00.000Z',
        platform: 'android',
      }),
    ],
    [
      '06-detect-gate-off',
      post('/gototrack/detect', {
        method: 'android_package',
        packageName: 'com.shopee.th',
        observedAt: '2099-11-15T05:05:00.000Z',
        platform: 'android',
      }),
    ],
    ['07-screenshot-create', post('/gototrack/screenshot', {})],
    [
      '08-screenshot-get-missing',
      get('/gototrack/screenshot/64b000000000000000000099'),
    ],
    ['09-settings-get', get('/gototrack/settings')],
    [
      '10-settings-upsert-partial',
      post('/gototrack/settings', { backgroundPromptsEnabled: true }),
    ],
    ['11-member-timeline-with-manual-row', get('/gototrack/timeline')],
    [
      '12-activate-missing-detection',
      post('/gototrack/activate', {
        merchantId: 'merchant-shopee',
        source: 'gototrack',
      }),
    ],
    [
      '13-agent-merchants-search',
      get('/agent/v1/gototrack/merchants/search?q=shopee'),
    ],
    [
      '14-agent-match-merchant',
      post('/agent/v1/gototrack/match-merchant', {
        packageName: 'com.shopee.th',
        platform: 'android',
      }),
    ],
    ['15-agent-timeline', get('/agent/v1/gototrack/timeline')],
    [
      '16-activate-happy',
      post('/gototrack/activate', {
        merchantId: 'merchant-shopee',
        source: 'gototrack',
        detectionEventId: DETECTION_FOR_ACTIVATE,
      }),
    ],
    [
      '17-agent-activate-cashback',
      post('/agent/v1/gototrack/activate-cashback', {
        merchantId: 'merchant-shopee',
        detectionEventId: DETECTION_FOR_AGENT_ACTIVATE,
        offerId: 5031,
        networkMerchantId: 103877,
      }),
    ],
    [
      '18-detection-expires-at-stamped',
      post('/gototrack/detect', {
        method: 'android_package',
        packageName: 'com.shopee.th',
        observedAt: '2099-11-15T05:08:00.000Z',
        platform: 'android',
      }),
    ],
    ['19-manual-ttl-index-present', get('/gototrack/settings')],
    [
      '20-detect-usage-stats-disabled',
      post('/gototrack/detect', {
        method: 'android_package',
        packageName: 'com.shopee.th',
        observedAt: '2099-11-15T05:05:01.000Z',
        platform: 'android',
      }),
    ],
    [
      '21-detect-notification-disabled',
      post('/gototrack/detect', {
        method: 'notification',
        notificationText: 'Your Shopee order shipped',
        observedAt: '2099-11-15T05:05:02.000Z',
        platform: 'android',
      }),
    ],
    [
      '22-detect-screenshot-ocr-missing-job',
      post('/gototrack/detect', {
        method: 'screenshot_ocr',
        observedAt: '2099-11-15T05:05:03.000Z',
        platform: 'android',
      }),
    ],
    [
      '23-detect-screenshot-ocr-invalid-job',
      post('/gototrack/detect', {
        method: 'screenshot_ocr',
        screenshotJobId: OID(998).toHexString(),
        observedAt: '2099-11-15T05:05:04.000Z',
        platform: 'android',
      }),
    ],
    [
      '24-detect-screenshot-ocr-found',
      post('/gototrack/detect', {
        method: 'screenshot_ocr',
        screenshotJobId: OID(601).toHexString(),
        observedAt: '2099-11-15T05:05:05.000Z',
        platform: 'android',
      }),
    ],
    [
      '25-detect-invalid-body',
      post('/gototrack/detect', {
        method: 'not_a_method',
        observedAt: '2099-11-15T05:05:06.000Z',
        platform: 'android',
      }),
    ],
    ['26-screenshot-recovery-disabled', post('/gototrack/screenshot', {})],
    [
      '27-screenshot-get-expired',
      get(`/gototrack/screenshot/${OID(602).toHexString()}`),
    ],
    ['28-detection-ttl-index-present', get('/gototrack/settings')],
    ['29-screenshot-ttl-index-present', get('/gototrack/settings')],
    ['30-timeline-with-rows', get('/gototrack/timeline')],
    [
      '41-activate-gate-off',
      post('/gototrack/activate', {
        merchantId: 'merchant-shopee',
        source: 'gototrack',
        detectionEventId: DETECTION_FOR_ACTIVATE,
      }),
    ],
    [
      '42-activate-consent-off',
      post('/gototrack/activate', {
        merchantId: 'merchant-shopee',
        source: 'gototrack',
        detectionEventId: DETECTION_FOR_ACTIVATE,
      }),
    ],
    [
      '43-activate-unknown-merchant',
      post('/gototrack/activate', {
        merchantId: 'merchant-does-not-exist',
        source: 'gototrack',
        detectionEventId: DETECTION_FOR_ACTIVATE,
      }),
    ],
    [
      '44-activate-merchant-not-activatable',
      post('/gototrack/activate', {
        merchantId: 'merchant-manual-review',
        source: 'gototrack',
        detectionEventId: OID(510).toHexString(),
      }),
    ],
    [
      '45-activate-bad-detection-id',
      post('/gototrack/activate', {
        merchantId: 'merchant-shopee',
        source: 'gototrack',
        detectionEventId: OID(599).toHexString(),
      }),
    ],
    [
      '46-activate-in-flight-409',
      post('/gototrack/activate', {
        merchantId: 'merchant-shopee',
        source: 'gototrack',
        detectionEventId: OID(511).toHexString(),
      }),
    ],
    [
      '47-activate-idempotent-retry',
      post('/gototrack/activate', {
        merchantId: 'merchant-shopee',
        source: 'gototrack',
        detectionEventId: OID(512).toHexString(),
      }),
    ],
    [
      '48-activate-involve-422',
      post('/gototrack/activate', {
        merchantId: 'merchant-shopee',
        source: 'gototrack',
        detectionEventId: OID(513).toHexString(),
      }),
    ],
    [
      '49-activate-involve-502',
      post('/gototrack/activate', {
        merchantId: 'merchant-shopee',
        source: 'gototrack',
        detectionEventId: OID(514).toHexString(),
      }),
    ],
    [
      '50-settings-update-gate-off',
      post('/gototrack/settings', { enabled: true }),
    ],
    [
      '51-agent-search-gate-off',
      get('/agent/v1/gototrack/merchants/search?q=shopee'),
    ],
    ['52-agent-timeline-gate-off', get('/agent/v1/gototrack/timeline')],
    ['53-screenshot-consent-off', post('/gototrack/screenshot', {})],
    [
      '54-settings-upsert-full-create',
      post('/gototrack/settings', {
        enabled: true,
        usageStatsEnabled: true,
        notificationListenerEnabled: true,
        screenshotRecoveryEnabled: true,
        backgroundPromptsEnabled: true,
      }),
    ],
    ['55-settings-get-defaults-no-row', get('/gototrack/settings')],
    [
      '56-detect-browser-url-match',
      post('/gototrack/detect', {
        method: 'browser_url',
        url: 'https://www.lazada.co.th/product/123',
        observedAt: '2099-11-15T05:06:10.000Z',
        platform: 'android',
      }),
    ],
    [
      '57-detect-notification-match',
      post('/gototrack/detect', {
        method: 'notification',
        notificationText: 'Shopee: your order is on the way',
        observedAt: '2099-11-15T05:06:11.000Z',
        platform: 'android',
      }),
    ],
    [
      '58-detect-manual-hint-match',
      post('/gototrack/detect', {
        method: 'manual',
        merchantHint: 'Shopee Thailand',
        observedAt: '2099-11-15T05:06:12.000Z',
        platform: 'android',
      }),
    ],
    [
      '59-detect-unmatched-privacy',
      post('/gototrack/detect', {
        method: 'android_package',
        packageName: 'com.unknown.nomatch',
        url: 'https://unknown.example/private?token=abc',
        notificationText: 'Unknown app email private@example.com',
        observedAt: '2099-11-15T05:06:13.000Z',
        platform: 'android',
      }),
    ],
    [
      '60-detect-notification-email-redaction',
      post('/gototrack/detect', {
        method: 'notification',
        notificationText:
          'Shopee receipt for user.test@example.com order 12345678901234',
        observedAt: '2099-11-15T05:06:14.000Z',
        platform: 'android',
      }),
    ],
    ['61-merchants-catalog-default-country', get('/gototrack/merchants')],
    [
      '62-merchants-catalog-malformed-country',
      get('/gototrack/merchants?country=sg'),
    ],
    [
      '72-settings-post-enabled-only',
      post('/gototrack/settings', { enabled: false }),
    ],
    [
      '63-merchants-search-empty-query',
      get('/gototrack/merchants/search?country=TH'),
    ],
    [
      '64-merchants-catalog-second-offer',
      get('/gototrack/merchants?country=TH'),
    ],
    ['65-timeline-two-detections-sort', get('/gototrack/timeline')],
    ['66-timeline-two-activations-sort', get('/gototrack/timeline')],
    ['67-agent-timeline-expired-status', get('/agent/v1/gototrack/timeline')],
    [
      '68-detect-manual-review-merchant',
      post('/gototrack/detect', {
        method: 'android_package',
        packageName: 'com.manual.review',
        observedAt: '2099-11-15T05:06:15.000Z',
        platform: 'android',
      }),
    ],
    [
      '70-activate-duplicate-key-e11000-409',
      post('/gototrack/activate', {
        merchantId: 'merchant-shopee',
        source: 'gototrack',
        detectionEventId: OID(520).toHexString(),
      }),
    ],
    [
      '73-screenshot-get-found',
      get(`/gototrack/screenshot/${OID(604).toHexString()}`),
    ],
    ['74-timeline-limit-50', get('/gototrack/timeline')],
    [
      '75-activate-cross-user-existing-isolation',
      post('/gototrack/activate', {
        merchantId: 'merchant-shopee',
        source: 'gototrack',
        detectionEventId: OID(522).toHexString(),
      }),
    ],
    [
      '76-activate-unmatched-detection',
      post('/gototrack/activate', {
        merchantId: 'merchant-shopee',
        source: 'gototrack',
        detectionEventId: OID(598).toHexString(),
      }),
    ],
    [
      '77-activate-disabled-merchant',
      post('/gototrack/activate', {
        merchantId: 'merchant-disabled',
        source: 'gototrack',
        detectionEventId: OID(521).toHexString(),
      }),
    ],
    [
      '78-agent-timeline-detections-and-statuses',
      get('/agent/v1/gototrack/timeline'),
    ],
    [
      '79-agent-merchants-search-empty',
      get('/agent/v1/gototrack/merchants/search?q=zzznomatch'),
    ],
    [
      '80-agent-match-merchant-unmatched',
      post('/agent/v1/gototrack/match-merchant', {
        merchantHint: 'zzznomatch',
        platform: 'android',
      }),
    ],
    [
      '81-activate-untrusted-stored-link-502',
      post('/gototrack/activate', {
        merchantId: 'merchant-shopee',
        source: 'gototrack',
        detectionEventId: OID(523).toHexString(),
      }),
    ],
    [
      '82-activate-cashback-disallowed-422',
      post('/gototrack/activate', {
        merchantId: 'merchant-disallowed',
        source: 'gototrack',
        detectionEventId: OID(524).toHexString(),
      }),
    ],
    [
      '85-detect-screenshot-ocr-disabled',
      post('/gototrack/detect', {
        method: 'screenshot_ocr',
        screenshotJobId: OID(601).toHexString(),
        observedAt: '2099-11-15T05:06:16.000Z',
        platform: 'android',
      }),
    ],
    [
      '86-activate-missing-settings',
      post('/gototrack/activate', {
        merchantId: 'merchant-shopee',
        source: 'gototrack',
        detectionEventId: DETECTION_FOR_ACTIVATE,
      }),
    ],
    [
      '89-merchants-catalog-invalid-country-fallback',
      get('/gototrack/merchants?country=invalid'),
    ],
    [
      '90-settings-disable-screenshot-recovery',
      post('/gototrack/settings', { screenshotRecoveryEnabled: false }),
    ],
  ];

  async function runStep(name: string, req: RecordedRequest) {
    if (name === '05-detect-disabled-settings') {
      await pool.query(
        `UPDATE "${schema}".gogosense_user_settings SET enabled = false WHERE user_id = $1`,
        [MEMBER],
      );
    }
    if (name === '06-detect-gate-off') {
      process.env.GOGOTRACK_ENABLED = 'false';
    }
    if (name === '16-activate-happy') {
      await seedMatchedDetection(501);
    }
    if (name === '17-agent-activate-cashback') {
      await seedMatchedDetection(502);
    }
    if (name === '20-detect-usage-stats-disabled') {
      await pool.query(
        `UPDATE "${schema}".gogosense_user_settings SET usage_stats_enabled = false WHERE user_id = $1`,
        [MEMBER],
      );
    }
    if (name === '21-detect-notification-disabled') {
      await pool.query(
        `UPDATE "${schema}".gogosense_user_settings SET notification_listener_enabled = false WHERE user_id = $1`,
        [MEMBER],
      );
    }
    if (name === '24-detect-screenshot-ocr-found') {
      await pool.query(
        `INSERT INTO "${schema}".gogosense_screenshot_jobs (
             id, user_id, status, expires_at
           ) VALUES ($1, $2, 'pending', $3::timestamptz)`,
        [OID(601).toHexString(), MEMBER, FAR_EXPIRY.toISOString()],
      );
    }
    if (name === '26-screenshot-recovery-disabled') {
      await pool.query(
        `UPDATE "${schema}".gogosense_user_settings SET screenshot_recovery_enabled = false WHERE user_id = $1`,
        [MEMBER],
      );
    }
    if (name === '27-screenshot-get-expired') {
      await pool.query(
        `INSERT INTO "${schema}".gogosense_screenshot_jobs (
             id, user_id, status, expires_at
           ) VALUES ($1, $2, 'pending', $3::timestamptz)`,
        [OID(602).toHexString(), MEMBER, '2020-01-01T00:00:00.000Z'],
      );
    }
    if (name === '30-timeline-with-rows') {
      await seedMatchedDetection(701, {
        observed_at: new Date('2099-11-10T05:00:00.000Z'),
        confidence_score: null,
      });
      await pool.query(
        `INSERT INTO "${schema}".gogosense_activation_events (
             id, user_id, user_id_kind, merchant_id, source, offer_id,
             network_merchant_id, deeplink, detection_event_id, created_at, updated_at
           ) VALUES ($1, $2, 'string', 'merchant-shopee', 'gototrack', 5031, 103877, 'https://invol.co/prior', $3, $4::timestamptz, $4::timestamptz)`,
        [
          OID(702).toHexString(),
          MEMBER,
          OID(701).toHexString(),
          '2099-11-01T05:00:00.000Z',
        ],
      );
    }
    if (name === '41-activate-gate-off') {
      process.env.GOGOTRACK_ENABLED = 'false';
      await seedMatchedDetection(501);
    }
    if (name === '42-activate-consent-off') {
      await seedMatchedDetection(501);
      await pool.query(
        `UPDATE "${schema}".gogosense_user_settings SET enabled = false WHERE user_id = $1`,
        [MEMBER],
      );
    }
    if (name === '43-activate-unknown-merchant') {
      await seedMatchedDetection(501);
    }
    if (name === '44-activate-merchant-not-activatable') {
      await pool.query(
        `INSERT INTO "${schema}".gogosense_detection_events (
             id, user_id, merchant_id, matched, detection_method,
             observed_at, expires_at, recommended_action
           ) VALUES ($1, $2, 'merchant-manual-review', true, 'android_package', $3::timestamptz, $4::timestamptz, 'manual_review')`,
        [
          OID(510).toHexString(),
          MEMBER,
          '2099-11-15T05:00:00.000Z',
          FAR_EXPIRY.toISOString(),
        ],
      );
    }
    if (name === '45-activate-bad-detection-id') {
      await seedMatchedDetection(501);
    }
    if (name === '46-activate-in-flight-409') {
      await seedMatchedDetection(511);
      await pool.query(
        `INSERT INTO "${schema}".gogosense_activation_events (
             id, user_id, user_id_kind, detection_event_id, merchant_id,
             offer_id, network_merchant_id, source, deeplink
           ) VALUES ($1, $2, 'string', $3, 'merchant-shopee', 5031, 103877, 'gototrack', '')`,
        [OID(711).toHexString(), MEMBER, OID(511).toHexString()],
      );
    }
    if (name === '47-activate-idempotent-retry') {
      await seedMatchedDetection(512);
      await pool.query(
        `INSERT INTO "${schema}".gogosense_activation_events (
             id, user_id, user_id_kind, detection_event_id, merchant_id,
             offer_id, network_merchant_id, source, deeplink
           ) VALUES ($1, $2, 'string', $3, 'merchant-shopee', 5031, 103877, 'gototrack', 'https://invol.co/prior-activation?aff_sub2=prior')`,
        [OID(712).toHexString(), MEMBER, OID(512).toHexString()],
      );
    }
    if (name === '48-activate-involve-422') {
      await seedMatchedDetection(513);
      createAffiliate.mockRejectedValueOnce(involveUpstreamError(422));
    }
    if (name === '49-activate-involve-502') {
      await seedMatchedDetection(514);
      createAffiliate.mockRejectedValueOnce(involveUpstreamError(502));
    }
    if (name === '50-settings-update-gate-off') {
      process.env.GOGOTRACK_ENABLED = 'false';
    }
    if (name === '51-agent-search-gate-off') {
      process.env.GOGOTRACK_ENABLED = 'false';
    }
    if (name === '52-agent-timeline-gate-off') {
      process.env.GOGOTRACK_ENABLED = 'false';
    }
    if (name === '53-screenshot-consent-off') {
      await pool.query(
        `UPDATE "${schema}".gogosense_user_settings SET enabled = false WHERE user_id = $1`,
        [MEMBER],
      );
    }
    if (
      name === '54-settings-upsert-full-create' ||
      name === '55-settings-get-defaults-no-row'
    ) {
      await pool.query(
        `DELETE FROM "${schema}".gogosense_user_settings WHERE user_id = $1`,
        [MEMBER],
      );
    }
    if (name === '65-timeline-two-detections-sort') {
      await seedMatchedDetection(721, {
        observed_at: new Date('2099-11-01T05:00:00.000Z'),
        confidence_score: null,
      });
      await seedMatchedDetection(722, {
        observed_at: new Date('2099-11-20T05:00:00.000Z'),
        confidence_score: null,
      });
    }
    if (name === '66-timeline-two-activations-sort') {
      await pool.query(
        `INSERT INTO "${schema}".gogosense_activation_events (
             id, user_id, user_id_kind, merchant_id, source, offer_id,
             network_merchant_id, deeplink, created_at, updated_at
           ) VALUES
             ($1, $2, 'string', 'merchant-shopee', 'gototrack', 5031, 103877, 'https://invol.co/sort-older', $3::timestamptz, $3::timestamptz),
             ($4, $2, 'string', 'merchant-shopee', 'gototrack', 5031, 103877, 'https://invol.co/sort-newer', $5::timestamptz, $5::timestamptz)`,
        [
          OID(731).toHexString(),
          MEMBER,
          '2099-10-01T05:00:00.000Z',
          OID(732).toHexString(),
          '2099-11-25T05:00:00.000Z',
        ],
      );
    }
    if (name === '67-agent-timeline-expired-status') {
      await pool.query(
        `INSERT INTO "${schema}".gogosense_activation_events (
             id, user_id, user_id_kind, merchant_id, source, offer_id,
             network_merchant_id, deeplink, expires_at, expires_at_kind,
             created_at, updated_at
           ) VALUES ($1, $2, 'string', 'merchant-shopee', 'gototrack', 5031, 103877, 'https://invol.co/expired-click', $3::timestamptz, 'date', $4::timestamptz, $4::timestamptz)`,
        [
          OID(733).toHexString(),
          MEMBER,
          '2099-11-01T05:00:00.000Z',
          '2099-10-15T05:00:00.000Z',
        ],
      );
    }
    if (name === '70-activate-duplicate-key-e11000-409') {
      await seedMatchedDetection(520);
      await withTriggerError(
        pool,
        schema,
        'gogosense_activation_events',
        '23505',
        () => replay(name, req),
      );
      return;
    }
    if (name === '73-screenshot-get-found') {
      await pool.query(
        `INSERT INTO "${schema}".gogosense_screenshot_jobs (
             id, user_id, status, merchant_id, confidence_score, expires_at
           ) VALUES ($1, $2, 'matched', 'merchant-shopee', 0.95, $3::timestamptz)`,
        [OID(604).toHexString(), MEMBER, FAR_EXPIRY.toISOString()],
      );
    }
    if (name === '74-timeline-limit-50') {
      for (let i = 0; i < 51; i += 1) {
        const stamp = new Date(Date.UTC(2099, 10, 1, 0, i, 0)).toISOString();
        await seedMatchedDetection(1100 + i, {
          observed_at: new Date(Date.UTC(2099, 10, 1, 0, i, 0)),
          confidence_score: null,
        });
        await pool.query(
          `INSERT INTO "${schema}".gogosense_activation_events (
               id, user_id, user_id_kind, merchant_id, source, offer_id,
               network_merchant_id, deeplink, created_at, updated_at
             ) VALUES ($1, $2, 'string', 'merchant-shopee', 'gototrack', 5031, 103877, $3, $4::timestamptz, $4::timestamptz)`,
          [
            OID(1200 + i).toHexString(),
            MEMBER,
            `https://invol.co/limit-row-${i}`,
            stamp,
          ],
        );
      }
    }
    if (name === '75-activate-cross-user-existing-isolation') {
      await seedMatchedDetection(522);
      await pool.query(
        `INSERT INTO "${schema}".gogosense_activation_events (
             id, user_id, user_id_kind, detection_event_id, merchant_id,
             offer_id, network_merchant_id, source, deeplink
           ) VALUES ($1, $2, 'string', $3, 'merchant-shopee', 5031, 103877, 'gototrack', 'https://invol.co/member2-existing')`,
        [OID(803).toHexString(), MEMBER2, OID(522).toHexString()],
      );
    }
    if (name === '76-activate-unmatched-detection') {
      await seedMatchedDetection(598, {
        matched: false,
        recommended_action: 'ignore',
      });
    }
    if (name === '77-activate-disabled-merchant') {
      await seedMatchedDetection(521, {
        merchant_id: 'merchant-disabled',
        network_merchant_id: 109999,
      });
    }
    if (name === '78-agent-timeline-detections-and-statuses') {
      await seedMatchedDetection(740, {
        merchant_name: 'Shopee',
        offer_id: 5031,
        package_name: 'com.shopee.th',
        url: 'https://shopee.co.th/secret?token=1',
        notification_text: 'Order 123456789 shipped',
        screenshot_job_id: OID(604).toHexString(),
        observed_at: new Date('2099-11-12T05:00:00.000Z'),
      });
      await pool.query(
        `INSERT INTO "${schema}".gogosense_activation_events (
             id, user_id, user_id_kind, detection_event_id, merchant_id,
             source, offer_id, network_merchant_id, deeplink,
             created_at, updated_at
           ) VALUES
             ($1, $2, 'string', $3, 'merchant-shopee', 'gototrack', 5031, 103877, '', $4::timestamptz, $4::timestamptz),
             ($5, $2, 'string', NULL, 'merchant-lazada', 'gototrack', 5042, 104001, 'https://invol.co/no-expiry', $6::timestamptz, $6::timestamptz)`,
        [
          OID(741).toHexString(),
          MEMBER,
          OID(740).toHexString(),
          '2099-11-12T05:01:00.000Z',
          OID(742).toHexString(),
          '2099-11-11T05:00:00.000Z',
        ],
      );
    }
    if (name === '81-activate-untrusted-stored-link-502') {
      await seedMatchedDetection(523);
      await pool.query(
        `INSERT INTO "${schema}".gogosense_activation_events (
             id, user_id, user_id_kind, detection_event_id, merchant_id,
             offer_id, network_merchant_id, source, deeplink
           ) VALUES ($1, $2, 'string', $3, 'merchant-shopee', 5031, 103877, 'gototrack', 'https://evil.example/redirect')`,
        [OID(743).toHexString(), MEMBER, OID(523).toHexString()],
      );
    }
    if (name === '82-activate-cashback-disallowed-422') {
      await seedMerchant(pool, schema, {
        merchant_id: 'merchant-disallowed',
        brand_id: 'brand-disallowed',
        brand_slug: 'disallowed-shop',
        merchant_name: 'Disallowed Shop',
        android_packages: ['com.disallowed.shop'],
        domains: [],
        offer_id: 5047,
        network_merchant_id: 104007,
        cashback_rate: '2%',
        affiliate_network: 'involve',
        supported_platforms: ['android'],
        enabled: true,
        confidence_threshold: 0.75,
      });
      await seedOffer(pool, schema, {
        id: 114,
        source: 'involve',
        offer_id: 5047,
        merchant_id: 104007,
        offer_name: 'Disallowed Shop',
        offer_name_display: 'Disallowed Shop',
        status: 'approved',
        disabled: false,
        partner_availability: 'available',
        cashback_allowed: false,
        countries_iso: ['TH'],
        commission_store: 2,
        product_type: [],
      });
      await seedMatchedDetection(524, {
        merchant_id: 'merchant-disallowed',
        network_merchant_id: 104007,
      });
    }
    if (name === '85-detect-screenshot-ocr-disabled') {
      await pool.query(
        `INSERT INTO "${schema}".gogosense_screenshot_jobs (
             id, user_id, status, expires_at
           ) VALUES ($1, $2, 'pending', $3::timestamptz)`,
        [OID(601).toHexString(), MEMBER, FAR_EXPIRY.toISOString()],
      );
      await pool.query(
        `UPDATE "${schema}".gogosense_user_settings SET screenshot_recovery_enabled = false WHERE user_id = $1`,
        [MEMBER],
      );
    }
    if (name === '86-activate-missing-settings') {
      await seedMatchedDetection(501);
      await pool.query(
        `DELETE FROM "${schema}".gogosense_user_settings WHERE user_id = $1`,
        [MEMBER],
      );
    }
    if (name === '19-manual-ttl-index-present') {
      await assertPgIndex(
        'gogosense_activation_events',
        'user_id_1_detection_event_id_1',
      );
    }
    if (name === '28-detection-ttl-index-present') {
      await assertPgIndex(
        'gogosense_detection_events',
        'gogosense_detections_member_timeline_idx',
      );
    }
    if (name === '29-screenshot-ttl-index-present') {
      await assertPgIndex(
        'gogosense_screenshot_jobs',
        'gogosense_screenshots_member_expiry_idx',
      );
    }

    try {
      await replay(name, req);
    } finally {
      if (name === '75-activate-cross-user-existing-isolation') {
        await pool.query(
          `DELETE FROM "${schema}".gogosense_activation_events WHERE id = $1`,
          [OID(803).toHexString()],
        );
      }
      if (name === '82-activate-cashback-disallowed-422') {
        await pool.query(
          `DELETE FROM "${schema}".gogosense_merchants WHERE merchant_id = 'merchant-disallowed'`,
        );
        await pool.query(`DELETE FROM "${schema}".offers WHERE id = $1`, [
          OID(114).toHexString(),
        ]);
      }
      if (
        name === '06-detect-gate-off' ||
        name === '41-activate-gate-off' ||
        name === '50-settings-update-gate-off' ||
        name === '51-agent-search-gate-off' ||
        name === '52-agent-timeline-gate-off'
      ) {
        delete process.env.GOGOTRACK_ENABLED;
      }
    }
  }

  it.each(STEPS)('%s', async (name, req) => runStep(name, req));

  it('71-parallel-promise-all-read-order', async () => {
    jest.setSystemTime(STEP_CLOCK);
    await Promise.all([
      request(app.getHttpServer())
        .get('/gototrack/merchants?country=TH')
        .expect(200),
      request(app.getHttpServer()).get('/gototrack/timeline').expect(200),
    ]);
  });

  it('31-merchants-catalog-store-failure', () =>
    withBrokenTable(pool, schema, 'gogosense_merchants', () =>
      replay(
        '31-merchants-catalog-store-failure',
        get('/gototrack/merchants?country=TH'),
      ),
    ));

  it('32-detect-write-store-failure', () =>
    withBrokenTable(pool, schema, 'gogosense_detection_events', () =>
      replay('32-detect-write-store-failure', DETECT_POST),
    ));

  it('33-settings-get-store-failure', () =>
    withBrokenTable(pool, schema, 'gogosense_user_settings', () =>
      replay('33-settings-get-store-failure', get('/gototrack/settings')),
    ));

  it('34-settings-post-store-failure', () =>
    withBrokenTable(pool, schema, 'gogosense_user_settings', () =>
      replay(
        '34-settings-post-store-failure',
        post('/gototrack/settings', { usageStatsEnabled: false }),
      ),
    ));

  it('35-timeline-store-failure', () =>
    withBrokenTable(pool, schema, 'gogosense_detection_events', () =>
      replay('35-timeline-store-failure', get('/gototrack/timeline')),
    ));

  it('36-screenshot-create-store-failure', () =>
    withBrokenTable(pool, schema, 'gogosense_screenshot_jobs', () =>
      replay(
        '36-screenshot-create-store-failure',
        post('/gototrack/screenshot', {}),
      ),
    ));

  it('37-screenshot-get-store-failure', () =>
    withBrokenTable(pool, schema, 'gogosense_screenshot_jobs', () =>
      replay(
        '37-screenshot-get-store-failure',
        get(`/gototrack/screenshot/${OID(603).toHexString()}`),
      ),
    ));

  it('38-activate-write-store-failure', async () => {
    jest.setSystemTime(STEP_CLOCK);
    await seedMatchedDetection(503);
    await withTriggerError(
      pool,
      schema,
      'gogosense_activation_events',
      'P0001',
      () =>
        replay(
          '38-activate-write-store-failure',
          post('/gototrack/activate', {
            merchantId: 'merchant-shopee',
            source: 'gototrack',
            detectionEventId: OID(503).toHexString(),
          }),
        ),
    );
  });

  it('39-detect-rate-limited', async () => {
    jest.setSystemTime(STEP_CLOCK);
    for (let hit = 0; hit < 30; hit += 1) {
      await request(app.getHttpServer())
        .post('/gototrack/detect')
        .send({
          method: 'android_package',
          packageName: 'com.shopee.th',
          observedAt: '2099-11-15T05:09:00.000Z',
          platform: 'android',
        })
        .expect((res) => {
          if (res.status !== 201 && res.status !== 400) {
            throw new Error(
              `burn detect expected 201 or 400, got ${res.status}`,
            );
          }
        });
    }
    await replay('39-detect-rate-limited', DETECT_POST);
  });

  it('40-activate-rate-limited', async () => {
    jest.setSystemTime(STEP_CLOCK);
    for (let hit = 0; hit < 10; hit += 1) {
      await request(app.getHttpServer())
        .post('/gototrack/activate')
        .send({})
        .expect(400);
    }
    await replay(
      '40-activate-rate-limited',
      post('/gototrack/activate', {
        merchantId: 'merchant-shopee',
        source: 'gototrack',
      }),
    );
  });

  it('69-agent-search-rate-limited', async () => {
    jest.setSystemTime(STEP_CLOCK);
    for (let hit = 0; hit < 60; hit += 1) {
      await request(app.getHttpServer())
        .get('/agent/v1/gototrack/merchants/search?q=burn')
        .expect((res) => {
          if (res.status !== 200 && res.status !== 503) {
            throw new Error(
              `burn agent search expected 200 or 503, got ${res.status}`,
            );
          }
        });
    }
    await replay(
      '69-agent-search-rate-limited',
      get('/agent/v1/gototrack/merchants/search?q=shopee'),
    );
  });

  it('83-agent-detect-shared-rate-limit-429', async () => {
    jest.setSystemTime(STEP_CLOCK);
    for (let hit = 0; hit < 30; hit += 1) {
      await request(app.getHttpServer())
        .post('/gototrack/detect')
        .send({
          method: 'android_package',
          packageName: 'com.shopee.th',
          observedAt: '2099-11-15T05:09:00.000Z',
          platform: 'android',
        })
        .expect(201);
    }
    await replay(
      '83-agent-detect-shared-rate-limit-429',
      post('/agent/v1/gototrack/match-merchant', {
        packageName: 'com.shopee.th',
        platform: 'android',
      }),
    );
  });

  it('84-agent-activate-shared-rate-limit-429', async () => {
    jest.setSystemTime(STEP_CLOCK);
    for (let hit = 0; hit < 10; hit += 1) {
      await request(app.getHttpServer())
        .post('/gototrack/activate')
        .send({})
        .expect(400);
    }
    await replay(
      '84-agent-activate-shared-rate-limit-429',
      post('/agent/v1/gototrack/activate-cashback', {
        merchantId: 'merchant-shopee',
        detectionEventId: DETECTION_FOR_AGENT_ACTIVATE,
        offerId: 5031,
        networkMerchantId: 103877,
      }),
    );
  });

  it('87-timeline-activations-store-failure', () =>
    withBrokenTable(pool, schema, 'gogosense_activation_events', () =>
      replay(
        '87-timeline-activations-store-failure',
        get('/gototrack/timeline'),
      ),
    ));

  it('88-merchants-catalog-offers-store-failure', () =>
    withBrokenTable(pool, schema, 'offers', () =>
      replay(
        '88-merchants-catalog-offers-store-failure',
        get('/gototrack/merchants?country=TH'),
      ),
    ));
});
