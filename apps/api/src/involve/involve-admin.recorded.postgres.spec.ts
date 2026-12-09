import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { CACHE_MANAGER } from '@nestjs/cache-manager';
import {
  ValidationPipe,
  type CanActivate,
  type ExecutionContext,
  type INestApplication,
} from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import axios from 'axios';
import { Types } from 'mongoose';
import type { Pool } from 'pg';
import request from 'supertest';

import { AdminActivityPort } from 'src/admin/activity/admin-activity.port';
import { PostgresAdminActivityAdapter } from 'src/admin/activity/admin-activity.postgres.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { HQ_ACCESS } from 'src/admin/scope/admin-geo-scope';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { AffiliateCataloguePort } from 'src/affiliate/affiliate-catalogue.port';
import { PostgresAffiliateCatalogueAdapter } from 'src/affiliate/affiliate-catalogue.postgres.adapter';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { ApiKeyGuard } from 'src/common/api-key.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import envConfig from 'src/config/env.config';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { PostgresTransactionAdapter } from 'src/data-access/postgres/transaction.postgres.adapter';
import { BrandedEmailRenderer } from 'src/email/branded-email.renderer';
import { EmailService } from 'src/email/email.service';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { NotificationSkipCounterService } from 'src/notification/notification-skip-counter.service';
import { AlertDigestsPort } from 'src/ops-alert/alert-digests.port';
import { PostgresAlertDigestsAdapter } from 'src/ops-alert/alert-digests.postgres.adapter';
import { AlertLedgerPort } from 'src/ops-alert/alert-ledger.port';
import { PostgresAlertLedgerAdapter } from 'src/ops-alert/alert-ledger.postgres.adapter';
import { OpsAlertRecipientsService } from 'src/ops-alert/ops-alert-recipients.service';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { CategoryIntegrityPort } from 'src/policy/category-integrity.port';
import { PostgresCategoryIntegrityAdapter } from 'src/policy/category-integrity.postgres.adapter';
import { CategoryIntegrityService } from 'src/policy/category-integrity.service';
import { PolicyIntegrityFencePort } from 'src/policy/policy-integrity-fence.port';
import { PostgresPolicyIntegrityFenceAdapter } from 'src/policy/policy-integrity-fence.postgres.adapter';
import { PolicyIntegrityFenceService } from 'src/policy/policy-integrity-fence.service';
import { ProgrammeRulesService } from 'src/programme-rules/programme-rules.service';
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
import type { RecordedRequest } from 'src/test-support/recorded-response';
import { restoreProcessEnv } from 'src/test-support/restore-process-env';
import { TrackingTapService } from 'src/tracking-tap/tracking-tap.service';
import { UserReadPort } from 'src/user/user-read.port';
import { PostgresUserReadAdapter } from 'src/user/user-read.postgres.adapter';

import { ConversionIngestService } from './conversion-ingest.service';
import { InvolveCatalogueSyncPort } from './involve-catalogue-sync.port';
import { PostgresInvolveCatalogueSyncAdapter } from './involve-catalogue-sync.postgres.adapter';
import { InvolveClickWritePort } from './involve-click-write.port';
import { PostgresInvolveClickWriteAdapter } from './involve-click-write.postgres.adapter';
import { InvolveMintQuotaPort } from './involve-mint-quota.port';
import { PostgresInvolveMintQuotaAdapter } from './involve-mint-quota.postgres.adapter';
import { InvolveMintQuotaService } from './involve-mint-quota.service';
import { InvolveMintReservationPort } from './involve-mint-reservation.port';
import { PostgresInvolveMintReservationAdapter } from './involve-mint-reservation.postgres.adapter';
import { InvolveReadPort } from './involve-read.port';
import { PostgresInvolveReadAdapter } from './involve-read.postgres.adapter';
import { InvolveStorageIndexPort } from './involve-storage-index.port';
import { InvolveTrackingLivenessPort } from './involve-tracking-liveness.port';
import { PostgresInvolveTrackingLivenessAdapter } from './involve-tracking-liveness.postgres.adapter';
import { InvolveTrackingLivenessService } from './involve-tracking-liveness.service';
import { InvolveController } from './involve.controller';
import { InvolveService } from './involve.service';

jest.mock('axios', () => {
  const post = jest.fn();
  const get = jest.fn();
  const isAxiosError = (error: unknown) =>
    Boolean(
      error &&
      typeof error === 'object' &&
      (error as { isAxiosError?: boolean }).isAxiosError === true,
    );
  const client = { post, get, isAxiosError };
  return { __esModule: true, default: client, post, get, isAxiosError };
});

const mockConvertToUsd = jest.fn();
const mockConvertToThb = jest.fn();
jest.mock('src/utils/helper', () => ({
  ...jest.requireActual<typeof import('src/utils/helper')>('src/utils/helper'),
  convertToUSD: (...args: unknown[]) => mockConvertToUsd(...args),
  convertToTHB: (...args: unknown[]) => mockConvertToThb(...args),
}));

externalPostgresConfigured();

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[involve-admin recorded postgres spec] skipped: ${skipReason}`);
}

const axiosPost = axios.post as unknown as jest.Mock;
const axiosGet = axios.get as unknown as jest.Mock;

type Row = Record<string, unknown>;
type Env = Record<string, string | null>;
type CallConfig = {
  headers?: unknown;
  timeout?: number;
  maxRedirects?: number;
  maxContentLength?: number;
  responseType?: string;
};

const oid = (group: string, n: number) =>
  new Types.ObjectId(`0f${group}${String(n).padStart(20, '0')}`);
const hex = (id: Types.ObjectId) => id.toHexString();

const MEMBER = oid('a1', 1);
const OTHER = oid('a1', 2);
const MISSING = oid('a1', 99);
const FEE_ID = oid('d1', 1);
const LATCH_ID = oid('e1', 1);

const STEP_BASE = new Date('2026-11-15T05:00:00.000Z');
const SEEDED_AT = new Date('2026-11-01T05:00:00.000Z');
const SYNCED_AT = new Date('2026-11-10T05:00:00.000Z');

const RECORDINGS = path.resolve(
  __dirname,
  '../test-support/recorded/involve-admin',
);
const CREATED_RECORDINGS = path.resolve(
  __dirname,
  '../test-support/recorded/involve-admin-created',
);

const generatedIds = new Map<string, number>();
const generatedId = (id: string) => {
  const key = id.toLowerCase();
  let n = generatedIds.get(key);
  if (n === undefined) {
    n = generatedIds.size + 1;
    generatedIds.set(key, n);
  }
  return `generated-id-${n}`;
};

function asciiOnly(text: string): string {
  return text
    .replace(/recorded_[a-z0-9_]+_\d+_\d+/g, '<database>')
    .replace(
      /[^\t\n\r -~]/g,
      (ch) =>
        `<U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}>`,
    );
}

function normalizeIds(value: unknown): unknown {
  if (typeof value === 'string') {
    return asciiOnly(value).replace(
      /(?<![0-9a-f])[0-9a-f]{24}(?![0-9a-f])/g,
      (run) => (run.startsWith('0f') ? run : generatedId(run)),
    );
  }
  if (Array.isArray(value)) return Array.from(value as unknown[], normalizeIds);
  if (value instanceof Date) return value;
  if (value && typeof value === 'object') {
    const out: Row = {};
    for (const [key, inner] of Object.entries(value)) {
      out[asciiOnly(key)] = normalizeIds(inner);
    }
    return out;
  }
  return value;
}

function feedRow(offerId: number, over: Row = {}): Row {
  return {
    offer_id: offerId,
    merchant_id: offerId,
    offer_name: `Programme ${offerId}`,
    description: 'Recorded programme',
    currency: 'THB',
    commissions: [{ commission: '5%' }],
    tracking_link: `https://shop.example.test/track/${offerId}`,
    preview_url: `https://shop.example.test/preview/${offerId}`,
    validation_terms: 30,
    payment_terms: 60,
    countries: 'TH',
    ...over,
  };
}

function defaultCatalogue(): Row[] {
  return [feedRow(5116), feedRow(5200)];
}

function conversionItems(): Row[] {
  return [
    {
      conversion_id: 1,
      offer_id: 7001,
      aff_sub1: `user_id:${hex(MEMBER)}`,
      sale_amount: '10.00',
    },
    {
      conversion_id: 2,
      offer_id: 7001,
      aff_sub1: `user_id:${hex(OTHER)}`,
      sale_amount: '4.00',
    },
    {
      conversion_id: 3,
      offer_id: 7001,
      aff_sub1: `campaign|user_id:${hex(MEMBER)}|extra`,
      sale_amount: '6.50',
    },
    { conversion_id: 4, offer_id: 7001, sale_amount: '2.00' },
  ];
}

function storedOffer(id: Types.ObjectId, offerId: number, over: Row = {}): Row {
  const row: Row = {
    _id: id,
    source: 'involve',
    offer_id: offerId,
    merchant_id: offerId,
    offer_name: `Programme ${offerId}`,
    offer_name_display: `Stored ${offerId}`,
    status: 'approved',
    disabled: false,
    partner_availability: 'available',
    cashback_allowed: true,
    currency: 'THB',
    commissions: [{ commission: '5%' }],
    validation_terms: 30,
    payment_terms: 60,
    partner_last_synced_at: SYNCED_AT,
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...over,
  };
  return Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined),
  );
}

function storedConversion(
  id: Types.ObjectId,
  conversionId: number,
  userId: Types.ObjectId,
  over: Row,
): Row {
  return {
    _id: id,
    conversion_id: conversionId,
    source: 'involve',
    provider_account: 'default',
    provider_conversion_id: `prov-${conversionId}`,
    offer_id: 7001,
    merchant_id: 7001,
    offer_name: 'Recorded Shop',
    user_id: userId,
    aff_sub1: `user_id:${hex(userId)}`,
    currency: 'USD',
    sale_amount: 10,
    payout: 100,
    datetime_conversion: new Date('2026-11-10T05:00:00.000Z'),
    ...over,
  };
}

function httpError(status: number, message: string) {
  return Object.assign(new Error(message), {
    isAxiosError: true,
    response: { status, data: { message } },
  });
}

function wordOfAuthorization(headers: unknown): string | null {
  if (!headers || typeof headers !== 'object') return null;
  const raw = (headers as Row).Authorization ?? (headers as Row).authorization;
  if (typeof raw !== 'string') return null;
  const parts = raw.trim().split(/\s+/);
  return parts[1] ?? parts[0] ?? null;
}

const script = {
  pages: [defaultCatalogue()] as Row[][] | 'cap',
  conversions: conversionItems(),
  hop: 'merchant' as 'merchant' | 'paused' | 'network',
  authenticate: 'ok' as 'ok' | 'no-token',
  failures: [] as Array<{ suffix: string; page?: number; error: Error }>,
  persistent: [] as Array<{ suffix: string; error: Error }>,
};

function takeFailure(suffix: string, page?: number): Error | null {
  const oneOff = script.failures.findIndex(
    (f) => f.suffix === suffix && (f.page === undefined || f.page === page),
  );
  if (oneOff >= 0) {
    const [picked] = script.failures.splice(oneOff, 1);
    return picked.error;
  }
  const always = script.persistent.find((f) => f.suffix === suffix);
  return always ? always.error : null;
}

const partnerCalls: Row[] = [];
const rateCalls: Row[] = [];
const cacheCalls: Row[] = [];
const emailCalls: Row[] = [];
const tokenCache = new Map<string, unknown>();

const recordedTokenCache = {
  get: async (key: string) => {
    const value = tokenCache.get(key);
    cacheCalls.push({ op: 'get', key, hit: value !== undefined });
    return value;
  },
  set: async (key: string, value: unknown, ttl?: number) => {
    cacheCalls.push({ op: 'set', key, ttl });
    tokenCache.set(key, value);
  },
  del: async (key: string) => {
    cacheCalls.push({ op: 'del', key });
    tokenCache.delete(key);
  },
};

const recordedEmail = {
  sendEmail: async (input: unknown) => {
    const { html: _html, ...rest } = input as Row;
    emailCalls.push(rest);
    return { messageId: 'recorded-msg-id' };
  },
};

function resetScript(): void {
  script.pages = [defaultCatalogue()];
  script.conversions = conversionItems();
  script.hop = 'merchant';
  script.authenticate = 'ok';
  script.failures = [];
  script.persistent = [];
  partnerCalls.length = 0;
  rateCalls.length = 0;
  cacheCalls.length = 0;
  emailCalls.length = 0;
}

axiosPost.mockImplementation(
  async (url: string, body?: unknown, config?: CallConfig) => {
    const target = String(url);
    const pathName = new URL(target).pathname;
    const sent = (body ?? {}) as Row;
    const suffix = ['/authenticate', '/offers/all', '/conversions/all'].find(
      (candidate) => pathName.endsWith(candidate),
    );
    if (pathName.endsWith('/authenticate')) {
      partnerCalls.push({
        method: 'POST',
        url: target,
        key: sent.key ?? null,
        secret: sent.secret === 'synthetic' ? 'synthetic' : 'other',
        authorization: wordOfAuthorization(config?.headers),
        timeout: config?.timeout ?? null,
      });
    } else {
      partnerCalls.push({
        method: 'POST',
        url: target,
        body: body ?? null,
        authorization: wordOfAuthorization(config?.headers),
        timeout: config?.timeout ?? null,
      });
    }
    if (!suffix) throw new Error(`unexpected involve url ${pathName}`);
    const failure = takeFailure(
      suffix,
      typeof sent.page === 'number' ? sent.page : undefined,
    );
    if (failure) throw failure;
    if (suffix === '/authenticate') {
      return {
        data: {
          data:
            script.authenticate === 'no-token'
              ? {}
              : { token: 'recorded-token' },
        },
      };
    }
    if (suffix === '/offers/all') {
      const page = typeof sent.page === 'number' ? sent.page : 1;
      if (script.pages === 'cap') {
        return {
          data: {
            data: {
              data: page === 1 ? [feedRow(5116)] : [],
              nextPage: page + 1,
            },
          },
        };
      }
      const rows = script.pages[page - 1] ?? [];
      return {
        data: {
          data: {
            data: rows,
            nextPage: page < script.pages.length ? page + 1 : null,
          },
        },
      };
    }
    return {
      data: {
        status: 'success',
        data: { count: script.conversions.length, data: script.conversions },
      },
    };
  },
);

axiosGet.mockImplementation(async (url: string, config?: CallConfig) => {
  partnerCalls.push({
    method: 'GET',
    url: String(url),
    timeout: config?.timeout ?? null,
    maxRedirects: config?.maxRedirects ?? null,
    maxContentLength: config?.maxContentLength ?? null,
    responseType: config?.responseType ?? null,
    headers: (config?.headers as Row) ?? null,
  });
  if (script.hop === 'network') throw new Error('connect ECONNREFUSED');
  if (script.hop === 'paused') {
    return {
      status: 200,
      headers: {},
      data: '<html><head><title>Hop Shop is not available - Special Offer for You!</title></head></html>',
    };
  }
  return {
    status: 302,
    headers: { location: 'https://shop.example.test/landed' },
    data: '',
  };
});

mockConvertToUsd.mockImplementation(
  async (currency: string, amount: number) => {
    rateCalls.push({ fn: 'convertToUSD', currency, amount });
    return currency === 'USD'
      ? { usdAmount: amount, exchangeRate: 1 }
      : { usdAmount: amount * 0.03, exchangeRate: 0.03 };
  },
);
mockConvertToThb.mockImplementation(
  async (currency: string, amount: number) => {
    rateCalls.push({ fn: 'convertToTHB', currency, amount });
    return currency === 'THB'
      ? { amount, exchangeRate: 1 }
      : { amount: amount * 30, exchangeRate: 30 };
  },
);

const get = (urlPath: string): RecordedRequest => ({
  method: 'GET',
  path: urlPath,
});
const post = (urlPath: string, body?: unknown): RecordedRequest => ({
  method: 'POST',
  path: urlPath,
  body,
});
const patch = (urlPath: string, body?: unknown): RecordedRequest => ({
  method: 'PATCH',
  path: urlPath,
  body,
});
const del = (urlPath: string): RecordedRequest => ({
  method: 'DELETE',
  path: urlPath,
});

const normalizeJson = (v: unknown) => JSON.parse(JSON.stringify(v));

describePostgres(
  'involve admin catalogue, duplicate-check, and conversion routes on Postgres (#6424)',
  () => {
    jest.setTimeout(180_000);

    let pg: TestPostgres;
    let pool: Pool;
    let schema: string;
    let app: INestApplication;

    let readPort: PostgresInvolveReadAdapter;
    let catalogueSyncPort: PostgresInvolveCatalogueSyncAdapter;
    let affiliateCataloguePort: PostgresAffiliateCatalogueAdapter;
    let userReadPort: PostgresUserReadAdapter;

    const caller: Row = {
      sub: hex(MEMBER),
      username: 'recorder@gogocash.co',
      role: 'superadmin',
      scope: { kind: 'hq' },
    };

    const replayed = new Set<string>();
    const createdReplayed = new Set<string>();
    const OLD_ENV = { ...process.env };

    async function wipe(): Promise<void> {
      await pool.query(
        `TRUNCATE "${schema}".offers,
                  "${schema}".users,
                  "${schema}".conversions,
                  "${schema}".fee_rates,
                  "${schema}".partner_feed_baselines,
                  "${schema}".policy_integrity_states,
                  "${schema}".admin_activity_events,
                  "${schema}".ops_alert_deliveries CASCADE`,
      );
    }

    async function seedOffers(rows: Row[]): Promise<void> {
      for (const r of rows) {
        const id =
          r._id instanceof Types.ObjectId ? r._id.toHexString() : String(r._id);
        const nullKeys: string[] = [];
        const extra: Row = {};
        if (r.description !== undefined) extra.description = r.description;
        if (r.validation_terms !== undefined)
          extra.validation_terms = r.validation_terms;
        if (r.payment_terms !== undefined)
          extra.payment_terms = r.payment_terms;
        if (r.preview_url !== undefined) extra.preview_url = r.preview_url;
        if (r.fee_mode !== undefined) extra.fee_mode = r.fee_mode;
        if (r.commission_store !== undefined)
          extra.commission_store = r.commission_store;
        if (r.max_cap !== undefined) extra.max_cap = r.max_cap;
        await pool.query(
          `INSERT INTO "${schema}".offers (
            id, source, source_kind, offer_id, merchant_id,
            offer_name, offer_name_display, status, disabled,
            partner_availability, cashback_allowed, currency,
            commissions, tracking_link, provider_offer_id, provider_merchant_id,
            tracking_liveness_skip_auto_hide, partner_last_synced_at,
            created_at, updated_at, stored_null_keys, extra
          ) VALUES (
            $1, $2, $3, $4, $5,
            $6, $7, $8, $9,
            $10, $11, $12,
            $13::jsonb, $14, $15, $16,
            $17, $18::timestamptz,
            $19::timestamptz, $20::timestamptz, $21::text[], $22::jsonb
          )`,
          [
            id,
            r.source ?? null,
            'source' in r ? (r.source === null ? 'null' : 'string') : null,
            r.offer_id ?? null,
            r.merchant_id ?? null,
            r.offer_name ?? null,
            r.offer_name_display ?? null,
            r.status ?? null,
            r.disabled ?? null,
            r.partner_availability ?? null,
            r.cashback_allowed ?? null,
            r.currency ?? null,
            r.commissions !== undefined ? JSON.stringify(r.commissions) : null,
            r.tracking_link ?? null,
            r.provider_offer_id ?? null,
            r.provider_merchant_id ?? null,
            r.tracking_liveness_skip_auto_hide ?? null,
            r.partner_last_synced_at instanceof Date
              ? r.partner_last_synced_at.toISOString()
              : null,
            (r.createdAt instanceof Date
              ? r.createdAt
              : SEEDED_AT
            ).toISOString(),
            (r.updatedAt instanceof Date
              ? r.updatedAt
              : SEEDED_AT
            ).toISOString(),
            nullKeys,
            JSON.stringify(extra),
          ],
        );
      }
    }

    async function seedMember(): Promise<void> {
      await pool.query(
        `INSERT INTO "${schema}".users (id, id_firebase, email, created_at, updated_at)
         VALUES ($1, $2, $3, $4::timestamptz, $5::timestamptz)`,
        [
          hex(MEMBER),
          `fb-${hex(MEMBER)}`,
          'member@example.test',
          SEEDED_AT.toISOString(),
          SEEDED_AT.toISOString(),
        ],
      );
    }

    async function seedFee(over: Row = {}): Promise<void> {
      await pool.query(
        `INSERT INTO "${schema}".fee_rates (
          id, system, system_stored, system_kind,
          max_cap, max_cap_stored, max_cap_kind,
          created_at, updated_at
        ) VALUES ($1, $2, true, 'number', $3, true, 'number', $4::timestamptz, $5::timestamptz)`,
        [
          hex(FEE_ID),
          over.system ?? 30,
          over.max_cap ?? 1000,
          SEEDED_AT.toISOString(),
          SEEDED_AT.toISOString(),
        ],
      );
    }

    async function seedBaseline(lastGood: number): Promise<void> {
      await pool.query(
        `INSERT INTO "${schema}".partner_feed_baselines (id, last_good_count, last_good_at)
         VALUES ('involve', $1, $2::timestamptz)`,
        [lastGood, SYNCED_AT.toISOString()],
      );
    }

    async function latch(status = 'ready'): Promise<void> {
      await pool.query(
        `INSERT INTO "${schema}".policy_integrity_states (
          id, key, migration_version, status, write_epoch, applied_at, created_at, updated_at
        ) VALUES ($1, 'category-integrity', 2, $2, 0, $3::timestamptz, $4::timestamptz, $5::timestamptz)`,
        [
          hex(LATCH_ID),
          status,
          SEEDED_AT.toISOString(),
          SEEDED_AT.toISOString(),
          SEEDED_AT.toISOString(),
        ],
      );
    }

    async function seedConversions(rows: Row[]): Promise<void> {
      for (const r of rows) {
        const id =
          r._id instanceof Types.ObjectId ? r._id.toHexString() : String(r._id);
        await pool.query(
          `INSERT INTO "${schema}".conversions (
            id, conversion_id, source, provider_account, provider_conversion_id,
            offer_id, merchant_id, offer_name, user_id, aff_sub1,
            currency, sale_amount, payout, conversion_status,
            datetime_conversion, partner_approved_at, partner_paid_at,
            rejection_reason_type, affiliate_remarks
          ) VALUES (
            $1, $2, $3, $4, $5,
            $6, $7, $8, $9, $10,
            $11, $12, $13, $14,
            $15::timestamptz, $16::timestamptz, $17::timestamptz,
            $18, $19
          )`,
          [
            id,
            r.conversion_id,
            r.source ?? null,
            r.provider_account ?? null,
            r.provider_conversion_id ?? null,
            r.offer_id,
            r.merchant_id,
            r.offer_name,
            r.user_id instanceof Types.ObjectId
              ? r.user_id.toHexString()
              : null,
            r.aff_sub1 ?? null,
            r.currency ?? 'USD',
            r.sale_amount ?? 10,
            r.payout ?? 100,
            r.conversion_status === undefined ? '' : r.conversion_status,
            (r.datetime_conversion instanceof Date
              ? r.datetime_conversion
              : SEEDED_AT
            ).toISOString(),
            r.partner_approved_at instanceof Date
              ? r.partner_approved_at.toISOString()
              : null,
            r.partner_paid_at instanceof Date
              ? r.partner_paid_at.toISOString()
              : null,
            r.rejection_reason_type ?? null,
            r.affiliate_remarks ?? null,
          ],
        );
      }
    }

    const seedListedProgrammes = () =>
      seedOffers([
        storedOffer(oid('b1', 1), 5116),
        storedOffer(oid('b1', 2), 5120, { source: undefined }),
        storedOffer(oid('b1', 3), 5200, {
          source: 'accesstrade',
          offer_name_display: 'Other network 5200',
        }),
      ]);
    const listedFeed = (): Row[] => [
      feedRow(5116),
      feedRow(5120),
      feedRow(5200),
    ];

    const seedSweepProgrammes = () =>
      seedOffers([
        storedOffer(oid('b1', 1), 5116),
        storedOffer(oid('b1', 21), 6001),
        storedOffer(oid('b1', 22), 6002, { source: undefined }),
        storedOffer(oid('b1', 23), 6003, { disabled: true }),
        storedOffer(oid('b1', 24), 6004, {
          partner_availability: 'unavailable',
        }),
        storedOffer(oid('b1', 25), 6005, { source: 'accesstrade' }),
        storedOffer(oid('b1', 26), 6007, {
          tracking_liveness_skip_auto_hide: true,
        }),
      ]);

    const intakeFeed = (): Row[] => [
      feedRow(5116),
      feedRow(5401, {
        description: 'Allowed Promotion Methods: Cashback, Social Media',
      }),
      feedRow(5402, { description: 'Prohibited Promotion Methods: Cashback' }),
      feedRow(5403, { description: 'Earn on every order.' }),
    ];

    const capCurrencySeed = () =>
      seedOffers([
        storedOffer(oid('b1', 31), 5116, { max_cap: 500 }),
        storedOffer(oid('b1', 32), 5120),
      ]);
    const capCurrencyFeed = (): Row[] => [
      feedRow(5116, { currency: 'USD' }),
      feedRow(5120, { currency: 'USD' }),
    ];

    const manualFeeSeed = async () => {
      await seedFee();
      await seedOffers([
        storedOffer(oid('b1', 41), 5116, {
          fee_mode: 'manual',
          commissions: [{ commission: '10%' }],
          commission_store: 6,
        }),
      ]);
    };

    const seedRecreatedProgramme = () => {
      const recreated = {
        offer_name: 'Recreated Shop',
        preview_url: 'https://recreated.example.test/old',
        tracking_link: 'https://shop.example.test/track/4000',
        tracking_liveness_skip_auto_hide: true,
      };
      return seedOffers([
        storedOffer(oid('b1', 10), 4000, {
          ...recreated,
          offer_name_display: 'Recreated 4000',
        }),
        storedOffer(oid('b1', 11), 4001, { ...recreated, disabled: true }),
        storedOffer(oid('b1', 12), 4002, {
          ...recreated,
          status: 'pending_review',
        }),
        storedOffer(oid('b1', 13), 4003, { ...recreated, status: 'rejected' }),
        storedOffer(oid('b1', 14), 4004, {
          ...recreated,
          source: 'accesstrade',
        }),
      ]);
    };
    const recreatedFeed = (): Row[] => [
      feedRow(5300, {
        offer_name: 'Recreated Shop',
        preview_url: 'https://recreated.example.test/new',
      }),
    ];

    const HOP_LINK = 'https://invol.co/aff_m?offer_id=5116';
    const seedProbedProgramme = () =>
      seedOffers([
        storedOffer(oid('b1', 51), 5116, { tracking_link: HOP_LINK }),
      ]);

    const seedOrders = async () => {
      await seedMember();
      await seedFee();
      await seedOffers([
        storedOffer(oid('b1', 61), 7001),
        storedOffer(oid('b1', 62), 7001, {
          source: 'optimise',
          offer_name_display: 'Optimise 7001',
        }),
      ]);
      await seedConversions([
        storedConversion(oid('c1', 1), 101, MEMBER, {
          conversion_status: 'approved',
          payout: 5000,
          datetime_conversion: new Date('2026-11-12T05:00:00.000Z'),
          partner_approved_at: new Date('2026-10-20T05:00:00.000Z'),
        }),
        storedConversion(oid('c1', 2), 102, MEMBER, {
          conversion_status: 'pending',
          currency: 'THB',
          payout: 200,
          datetime_conversion: new Date('2026-11-11T05:00:00.000Z'),
        }),
        storedConversion(oid('c1', 3), 103, MEMBER, {
          conversion_status: 'rejected',
          payout: 50,
          datetime_conversion: new Date('2026-11-09T05:00:00.000Z'),
          rejection_reason_type: 'cancelled_or_returned',
          affiliate_remarks: 'Partner note must not be shown',
        }),
        storedConversion(oid('c1', 4), 104, MEMBER, {
          source: undefined,
          user_id: undefined,
          conversion_status: ' PAID ',
          payout: 40,
          datetime_conversion: new Date('2026-11-08T05:00:00.000Z'),
        }),
        storedConversion(oid('c1', 5), 105, MEMBER, {
          source: 'optimise',
          conversion_status: 'approved',
          currency: 'THB',
          payout: 60,
          datetime_conversion: new Date('2026-11-07T05:00:00.000Z'),
        }),
        storedConversion(oid('c1', 6), 106, MEMBER, {
          conversion_status: 'approved',
          payout: 80,
          datetime_conversion: new Date('2026-11-13T05:00:00.000Z'),
          partner_approved_at: new Date('2026-11-13T06:00:00.000Z'),
        }),
        storedConversion(oid('c1', 7), 107, MEMBER, {
          conversion_status: 'approved',
          payout: 30,
          datetime_conversion: new Date('2026-11-14T05:00:00.000Z'),
          partner_approved_at: new Date('2026-11-14T06:00:00.000Z'),
          partner_paid_at: new Date('2026-11-14T07:00:00.000Z'),
        }),
        storedConversion(oid('c1', 8), 108, MEMBER, {
          conversion_status: undefined,
          aff_sub1: 'unrelated-tag',
          offer_id: 7999,
          payout: 10,
          datetime_conversion: new Date('2026-11-06T05:00:00.000Z'),
        }),
        storedConversion(oid('c1', 9), 109, MEMBER, {
          conversion_status: 'approved',
          payout: 4000,
          datetime_conversion: new Date('2025-12-20T05:00:00.000Z'),
        }),
        storedConversion(oid('c1', 10), 110, OTHER, {
          conversion_status: 'approved',
          payout: 999,
          datetime_conversion: new Date('2026-11-12T05:00:00.000Z'),
        }),
      ]);
    };

    const importSeed = () =>
      seedOffers([
        storedOffer(oid('b1', 1), 5116),
        storedOffer(oid('b1', 2), 5200, {
          source: 'accesstrade',
          offer_name_display: 'Other network 5200',
        }),
      ]);

    const winner = () =>
      seedOffers([
        storedOffer(oid('b1', 9), 5200, { offer_name_display: 'Winner 5200' }),
      ]);

    beforeAll(async () => {
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgresql://rec:rec@127.0.0.1:5432/recorded?sslmode=require';
      process.env.INVOLVE_SECRET = 'synthetic';
      process.env.INVOLVE_MARKET = 'TH';
      process.env.MAX_CAP_ENFORCE_FROM = '2026-01-01T00:00:00.000Z';
      process.env.CRON_ENABLED = 'false';
      process.env.OPS_ALERT_EMAIL = 'ops@example.test';
      delete process.env.TRACKING_LIVENESS_PROBES_ENABLED;
      delete process.env.PROGRAMME_INTAKE_RULES_ENABLED;
      delete process.env.PROGRAM_MANUAL_FEE_ENABLED;
      delete process.env.PROGRAM_CAP_CURRENCY_GUARD_ENABLED;
      delete process.env.PAID_ONLY_WITHDRAW_FROM;
      delete process.env.CASHBACK_LOCK_ENABLED;

      pg = await startTestPostgres();
      schema = await pg.createSchema('involveadminrec');
      pool = pg.newPool(4);
      await applyAllMigrations(pool, schema);

      readPort = new PostgresInvolveReadAdapter(pool, schema);
      catalogueSyncPort = new PostgresInvolveCatalogueSyncAdapter(pool, schema);
      affiliateCataloguePort = new PostgresAffiliateCatalogueAdapter(
        pool,
        schema,
      );
      userReadPort = new PostgresUserReadAdapter(pool, schema);
      const livenessPort = new PostgresInvolveTrackingLivenessAdapter(
        pool,
        schema,
      );
      const activityPort = new PostgresAdminActivityAdapter(pool, schema);
      const alertLedgerPort = new PostgresAlertLedgerAdapter(pool, schema);
      const catIntegrityPort = new PostgresCategoryIntegrityAdapter(
        pool,
        schema,
      );
      const fencePort = new PostgresPolicyIntegrityFenceAdapter(pool, schema);

      const txAdapter = new PostgresTransactionAdapter(pool);
      const letIn: CanActivate = {
        canActivate: (ctx: ExecutionContext) => {
          ctx.switchToHttp().getRequest().user = caller;
          return true;
        },
      };

      const builder = Test.createTestingModule({
        imports: [
          ConfigModule.forRoot({ load: [envConfig], ignoreEnvFile: true }),
        ],
        controllers: [InvolveController],
        providers: [
          InvolveService,
          InvolveMintQuotaService,
          InvolveTrackingLivenessService,
          AdminActivityService,
          BrandedEmailRenderer,
          OpsAlertRecipientsService,
          {
            provide: NotificationSkipCounterService,
            useValue: {
              record: async () => undefined,
              increment: async () => undefined,
            },
          },
          OpsAlertService,
          {
            provide: CategoryIntegrityService,
            useFactory: (
              fence: PolicyIntegrityFenceService,
              port: CategoryIntegrityPort,
            ) =>
              new CategoryIntegrityService(
                {} as never,
                {} as never,
                fence,
                port,
                {} as never,
                txAdapter,
              ),
            inject: [PolicyIntegrityFenceService, CategoryIntegrityPort],
          },
          {
            provide: PolicyIntegrityFenceService,
            useFactory: (port: PolicyIntegrityFencePort) =>
              new PolicyIntegrityFenceService(port, {} as never, txAdapter),
            inject: [PolicyIntegrityFencePort],
          },
          { provide: CACHE_MANAGER, useValue: recordedTokenCache },
          { provide: EmailService, useValue: recordedEmail },
          {
            provide: AdminScopeService,
            useValue: { resolveFromRequest: async () => HQ_ACCESS },
          },
          { provide: InvolveReadPort, useValue: readPort },
          { provide: InvolveCatalogueSyncPort, useValue: catalogueSyncPort },
          {
            provide: AffiliateCataloguePort,
            useValue: affiliateCataloguePort,
          },
          { provide: UserReadPort, useValue: userReadPort },
          {
            provide: InvolveClickWritePort,
            useValue: new PostgresInvolveClickWriteAdapter(pool, schema),
          },
          {
            provide: InvolveMintReservationPort,
            useValue: new PostgresInvolveMintReservationAdapter(pool, schema),
          },
          {
            provide: InvolveMintQuotaPort,
            useValue: new PostgresInvolveMintQuotaAdapter(pool, schema),
          },
          { provide: InvolveTrackingLivenessPort, useValue: livenessPort },
          { provide: AdminActivityPort, useValue: activityPort },
          { provide: AlertLedgerPort, useValue: alertLedgerPort },
          {
            provide: AlertDigestsPort,
            useValue: new PostgresAlertDigestsAdapter(pool, schema),
          },
          { provide: CategoryIntegrityPort, useValue: catIntegrityPort },
          { provide: PolicyIntegrityFencePort, useValue: fencePort },
          {
            provide: InvolveStorageIndexPort,
            useValue: { ensureAll: async () => undefined },
          },
          {
            provide: ProgrammeRulesService,
            useValue: { assertGoLiveAllowed: async () => undefined },
          },
          {
            provide: AnalyticsService,
            useValue: { capture: async () => undefined },
          },
          {
            provide: TrackingTapService,
            useValue: {
              observe: async (_ctx: unknown, work: Promise<unknown>) => work,
              stampResult: (_ctx: unknown, v: unknown) => v,
            },
          },
          { provide: ConversionIngestService, useValue: {} },
        ],
      });
      for (const guard of [
        AuthAdminGuard,
        RolesGuard,
        FirebaseAuthGuard,
        TermsAcceptanceGuard,
        RateLimitGuard,
        ApiKeyGuard,
      ]) {
        builder.overrideGuard(guard).useValue(letIn);
      }
      app = (await builder.compile()).createNestApplication({ logger: false });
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
        unreplayed(RECORDINGS, replayed),
        RECORDINGS,
        jestRunFilter(),
      );
      checkEveryStepReplayed(
        unreplayed(CREATED_RECORDINGS, createdReplayed),
        CREATED_RECORDINGS,
        jestRunFilter(),
      );
    });

    beforeEach(async () => {
      resetScript();
      tokenCache.clear();
      caller.sub = hex(MEMBER);
      await wipe();
    });

    function clock(name: string): void {
      jest.setSystemTime(
        new Date(STEP_BASE.getTime() + Number.parseInt(name, 10) * 60_000),
      );
      generatedIds.clear();
    }

    async function runRecorded(
      dir: string,
      seen: Set<string>,
      name: string,
      req: RecordedRequest,
      status: number,
    ): Promise<void> {
      clock(name);
      seen.add(`${name}.json`);
      const recorded = JSON.parse(
        readFileSync(path.join(dir, `${name}.json`), 'utf8'),
      ) as {
        response: { status: number; body: unknown };
        effects?: { partner?: unknown; rates?: unknown; email?: unknown };
      };
      const call = request(app.getHttpServer())[
        req.method.toLowerCase() as 'get' | 'post' | 'patch' | 'delete'
      ](req.path);
      const res = await (req.body === undefined
        ? call
        : call.send(req.body as object));

      expect(res.status).toBe(status);
      expect(recorded.response.status).toBe(status);
      let parsedBody: unknown;
      try {
        parsedBody = JSON.parse(res.text);
      } catch {
        parsedBody = res.text;
      }
      const body = normalizeIds(parsedBody);
      expect(normalizeJson(body)).toEqual(
        normalizeJson(recorded.response.body),
      );
      if (recorded.effects?.partner !== undefined) {
        expect(normalizeJson(partnerCalls)).toEqual(
          normalizeJson(recorded.effects.partner),
        );
      }
      if (recorded.effects?.rates !== undefined) {
        expect(normalizeJson(rateCalls)).toEqual(
          normalizeJson(recorded.effects.rates),
        );
      }
      if (recorded.effects?.email !== undefined) {
        const sortBullets = (list: unknown) =>
          (list as Row[]).map((item) =>
            typeof item.text === 'string'
              ? {
                  ...item,
                  text: item.text
                    .split('\n')
                    .map((line, i, arr) => {
                      if (!line.startsWith('<U+2022> ')) return line;
                      const start = arr.findIndex((l) =>
                        l.startsWith('<U+2022> '),
                      );
                      let end = start;
                      for (let j = arr.length - 1; j >= 0; j -= 1) {
                        if (arr[j].startsWith('<U+2022> ')) {
                          end = j;
                          break;
                        }
                      }
                      const sorted = arr.slice(start, end + 1).sort();
                      return sorted[i - start];
                    })
                    .join('\n'),
                }
              : item,
          );
        expect(sortBullets(normalizeJson(normalizeIds(emailCalls)))).toEqual(
          sortBullets(normalizeJson(recorded.effects.email)),
        );
      }
    }

    const step = (name: string, req: RecordedRequest, status: number) =>
      runRecorded(RECORDINGS, replayed, name, req, status);

    const stepCreated = (name: string, req: RecordedRequest, status: number) =>
      runRecorded(CREATED_RECORDINGS, createdReplayed, name, req, status);

    async function withEnv(vars: Env, run: () => Promise<void>): Promise<void> {
      const before = new Map(Object.keys(vars).map((k) => [k, process.env[k]]));
      for (const [k, v] of Object.entries(vars)) {
        if (v === null) delete process.env[k];
        else process.env[k] = v;
      }
      try {
        await run();
      } finally {
        for (const [k, v] of before) {
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
      }
    }

    async function aroundPort<T extends object>(
      target: T,
      method: keyof T,
      around: {
        match?: (args: unknown[]) => boolean;
        before?: () => Promise<void>;
        after?: () => Promise<void>;
        fail?: Error;
        returnValue?: unknown;
      },
      run: () => Promise<void>,
    ): Promise<void> {
      const real = (
        target[method] as (...args: unknown[]) => Promise<unknown>
      ).bind(target);
      let used = false;
      const spy = jest
        .spyOn(target, method as never)
        .mockImplementation((async (...args: unknown[]) => {
          if (used || (around.match && !around.match(args))) {
            return real(...args);
          }
          used = true;
          if (around.before) await around.before();
          if (around.fail) throw around.fail;
          if ('returnValue' in around) return around.returnValue;
          const answer = await real(...args);
          if (around.after) await around.after();
          return answer;
        }) as never);
      try {
        await run();
      } finally {
        spy.mockRestore();
      }
      expect(used).toBe(true);
    }

    const failPort = <T extends object>(
      target: T,
      method: keyof T,
      run: () => Promise<void>,
      match?: (args: unknown[]) => boolean,
    ) =>
      aroundPort(target, method, { fail: new Error('store down'), match }, run);

    const dupPgError = () =>
      Object.assign(
        new Error('duplicate key value violates unique constraint'),
        {
          code: '23505',
        },
      );

    it('01-duplicates-found', async () => {
      await seedOffers([
        storedOffer(oid('b1', 1), 5116),
        storedOffer(oid('b1', 2), 5116, { source: 'accesstrade' }),
        storedOffer(oid('b1', 3), 5116, { source: undefined }),
        storedOffer(oid('b1', 4), 6000),
        storedOffer(oid('b1', 5), 6000, { source: 'optimise' }),
        storedOffer(oid('b1', 6), 7000),
      ]);
      await step(
        '01-duplicates-found',
        get('/involve/checkOfferDuplicate'),
        200,
      );
    });

    it('02-duplicates-none', async () => {
      await seedOffers([storedOffer(oid('b1', 6), 7000)]);
      await step(
        '02-duplicates-none',
        get('/involve/checkOfferDuplicate'),
        200,
      );
    });

    it('03-duplicates-store-down', async () => {
      await seedOffers([
        storedOffer(oid('b1', 1), 5116),
        storedOffer(oid('b1', 2), 5116, { source: 'accesstrade' }),
      ]);
      await failPort(readPort, 'findDuplicateOfferIds', () =>
        step(
          '03-duplicates-store-down',
          get('/involve/checkOfferDuplicate'),
          500,
        ),
      );
    });

    it('04-patch', () =>
      step('04-patch', patch('/involve/7', { offer_name: 'Renamed' }), 200));

    it('05-patch-invalid-body', () =>
      step(
        '05-patch-invalid-body',
        patch('/involve/7', { offer_id: 'nope' }),
        400,
      ));

    it('06-delete', () => step('06-delete', del('/involve/7'), 200));

    it('07-delete-not-a-number', () =>
      step('07-delete-not-a-number', del('/involve/nope'), 200));

    it('10-import-invalid-id', () =>
      step(
        '10-import-invalid-id',
        post('/involve/import-offer', { offer_id: 0 }),
        400,
      ));

    it('11-import-missing-id', () =>
      step('11-import-missing-id', post('/involve/import-offer', {}), 400));

    it('12-import-already-in-admin', async () => {
      await seedOffers([
        storedOffer(oid('b1', 1), 5116),
        storedOffer(oid('b1', 2), 5116, {
          source: 'accesstrade',
          offer_name_display: 'Other network 5116',
        }),
      ]);
      await step(
        '12-import-already-in-admin',
        post('/involve/import-offer', { offer_id: 5116 }),
        201,
      );
    });

    it('13-import-already-in-admin-legacy-row', async () => {
      await seedOffers([
        storedOffer(oid('b1', 3), 5120, { source: undefined }),
        storedOffer(oid('b1', 4), 5120, {
          source: 'accesstrade',
          offer_name_display: 'Other network 5120',
        }),
      ]);
      await step(
        '13-import-already-in-admin-legacy-row',
        post('/involve/import-offer', { offer_id: 5120 }),
        201,
      );
    });

    it('14-import-already-in-admin-relinked-row', async () => {
      await seedOffers([
        storedOffer(oid('b1', 5), 4000, {
          provider_offer_id: 5130,
          provider_merchant_id: 5130,
          offer_name_display: 'Relinked 4000',
        }),
        storedOffer(oid('b1', 6), 4001, {
          source: 'accesstrade',
          provider_offer_id: 5130,
          offer_name_display: 'Other network 4001',
        }),
      ]);
      await step(
        '14-import-already-in-admin-relinked-row',
        post('/involve/import-offer', { offer_id: 5130 }),
        201,
      );
    });

    it('15-import-lookup-store-down', () =>
      failPort(catalogueSyncPort, 'findImportedOffer', () =>
        step(
          '15-import-lookup-store-down',
          post('/involve/import-offer', { offer_id: 5200 }),
          500,
        ),
      ));

    it('16-import-not-in-catalogue', () =>
      step(
        '16-import-not-in-catalogue',
        post('/involve/import-offer', { offer_id: 5300 }),
        404,
      ));

    it('17-import-bad-merchant', async () => {
      script.pages = [
        [...defaultCatalogue(), feedRow(5400, { merchant_id: -1 })],
      ];
      await step(
        '17-import-bad-merchant',
        post('/involve/import-offer', { offer_id: 5400 }),
        422,
      );
    });

    it('18-import-upstream-down', async () => {
      script.persistent.push({
        suffix: '/offers/all',
        error: httpError(503, 'catalogue down'),
      });
      await step(
        '18-import-upstream-down',
        post('/involve/import-offer', { offer_id: 5200 }),
        503,
      );
    });

    it('19-import-sign-in-rejected', async () => {
      script.persistent.push({
        suffix: '/authenticate',
        error: httpError(401, 'rejected credential'),
      });
      await step(
        '19-import-sign-in-rejected',
        post('/involve/import-offer', { offer_id: 5200 }),
        503,
      );
    });

    it('20-import-created', async () => {
      await importSeed();
      await stepCreated(
        '20-import-created',
        post('/involve/import-offer', { offer_id: 5200 }),
        201,
      );
    });

    it('21-import-created-enforced', async () => {
      await importSeed();
      await latch();
      await stepCreated(
        '21-import-created-enforced',
        post('/involve/import-offer', { offer_id: 5200 }),
        201,
      );
    });

    it('22-import-row-appears-before-the-write', async () => {
      await importSeed();
      await aroundPort(
        catalogueSyncPort,
        'insertImportedOffer',
        {
          before: async () => {
            await winner();
          },
        },
        () =>
          step(
            '22-import-row-appears-before-the-write',
            post('/involve/import-offer', { offer_id: 5200 }),
            201,
          ),
      );
    });

    it('23-import-lost-race', async () => {
      await importSeed();
      await aroundPort(
        catalogueSyncPort,
        'insertImportedOffer',
        {
          before: async () => {
            await winner();
          },
          returnValue: { outcome: 'duplicate', cause: dupPgError() },
        },
        () =>
          step(
            '23-import-lost-race',
            post('/involve/import-offer', { offer_id: 5200 }),
            201,
          ),
      );
    });

    it('24-import-lost-race-no-winner', async () => {
      await importSeed();
      await aroundPort(
        catalogueSyncPort,
        'insertImportedOffer',
        { returnValue: { outcome: 'duplicate', cause: dupPgError() } },
        () =>
          step(
            '24-import-lost-race-no-winner',
            post('/involve/import-offer', { offer_id: 5200 }),
            500,
          ),
      );
    });

    it('25-import-lost-race-enforced', async () => {
      await importSeed();
      await latch();
      await aroundPort(
        catalogueSyncPort,
        'insertImportedOffer',
        {
          before: async () => {
            await winner();
          },
          fail: dupPgError(),
        },
        () =>
          step(
            '25-import-lost-race-enforced',
            post('/involve/import-offer', { offer_id: 5200 }),
            201,
          ),
      );
    });

    it('26-import-write-store-down', async () => {
      await importSeed();
      await failPort(catalogueSyncPort, 'insertImportedOffer', () =>
        step(
          '26-import-write-store-down',
          post('/involve/import-offer', { offer_id: 5200 }),
          500,
        ),
      );
    });

    it('27-import-write-store-down-enforced', async () => {
      await importSeed();
      await latch();
      await failPort(catalogueSyncPort, 'insertImportedOffer', () =>
        step(
          '27-import-write-store-down-enforced',
          post('/involve/import-offer', { offer_id: 5200 }),
          500,
        ),
      );
    });

    it('28-import-row-vanishes-before-read-back', async () => {
      await importSeed();
      await aroundPort(
        catalogueSyncPort,
        'insertImportedOffer',
        {
          after: async () => {
            await pool.query(
              `DELETE FROM "${schema}".offers WHERE source = 'involve' AND offer_id = 5200`,
            );
          },
        },
        () =>
          step(
            '28-import-row-vanishes-before-read-back',
            post('/involve/import-offer', { offer_id: 5200 }),
            503,
          ),
      );
    });

    it('29-import-latch-not-ready', async () => {
      await importSeed();
      await latch('applying');
      await step(
        '29-import-latch-not-ready',
        post('/involve/import-offer', { offer_id: 5200 }),
        503,
      );
    });

    it('30-catalogue-first-run', async () => {
      await seedListedProgrammes();
      script.pages = [listedFeed()];
      await step('30-catalogue-first-run', get('/involve'), 200);
    });

    it('31-catalogue-changed-rate-is-audited', async () => {
      await seedOffers([
        storedOffer(oid('b1', 1), 5116, {
          commissions: [{ commission: '4%' }],
          validation_terms: 45,
        }),
      ]);
      script.pages = [[feedRow(5116)]];
      await step('31-catalogue-changed-rate-is-audited', get('/involve'), 200);
    });

    it('32-catalogue-warm-token', async () => {
      await seedListedProgrammes();
      script.pages = [listedFeed()];
      tokenCache.set('access_token_involve', 'recorded-token');
      await step('32-catalogue-warm-token', get('/involve'), 200);
    });

    it('33-catalogue-two-pages', async () => {
      await seedOffers([storedOffer(oid('b1', 1), 5116)]);
      script.pages = [[feedRow(5116)], [feedRow(5200)]];
      await step('33-catalogue-two-pages', get('/involve'), 200);
    });

    it('34-catalogue-token-expired', async () => {
      await seedOffers([storedOffer(oid('b1', 1), 5116)]);
      script.pages = [[feedRow(5116)]];
      script.failures.push({
        suffix: '/offers/all',
        page: 1,
        error: httpError(401, 'Token expired'),
      });
      await step('34-catalogue-token-expired', get('/involve'), 200);
    });

    it('35-catalogue-token-expires-on-page-2', async () => {
      await seedOffers([storedOffer(oid('b1', 1), 5116)]);
      script.pages = [[feedRow(5116)], [feedRow(5200)]];
      script.failures.push({
        suffix: '/offers/all',
        page: 2,
        error: httpError(401, 'Token expired'),
      });
      await step('35-catalogue-token-expires-on-page-2', get('/involve'), 200);
    });

    it('36-catalogue-validation-401', async () => {
      await seedOffers([storedOffer(oid('b1', 1), 5116)]);
      script.persistent.push({
        suffix: '/offers/all',
        error: httpError(401, 'Incorrect arguments: filters'),
      });
      await step('36-catalogue-validation-401', get('/involve'), 500);
    });

    it('37-catalogue-sign-in-rejected', async () => {
      await seedOffers([storedOffer(oid('b1', 1), 5116)]);
      script.persistent.push({
        suffix: '/authenticate',
        error: httpError(401, 'rejected credential'),
      });
      await step('37-catalogue-sign-in-rejected', get('/involve'), 500);
    });

    it('38-catalogue-upstream-down', async () => {
      await seedOffers([storedOffer(oid('b1', 1), 5116)]);
      script.persistent.push({
        suffix: '/offers/all',
        error: httpError(503, 'catalogue down'),
      });
      await step('38-catalogue-upstream-down', get('/involve'), 500);
    });

    it('39-catalogue-paging-cap', async () => {
      await seedOffers([storedOffer(oid('b1', 1), 5116)]);
      script.pages = 'cap';
      await step('39-catalogue-paging-cap', get('/involve'), 200);
    });

    it('40-catalogue-empty-feed', async () => {
      await seedListedProgrammes();
      script.pages = [[]];
      await step('40-catalogue-empty-feed', get('/involve'), 200);
    });

    it('41-catalogue-sweep-hides-missing-emails-on', async () => {
      await seedSweepProgrammes();
      script.pages = [[feedRow(5116)]];
      await withEnv({ CATALOGUE_VISIBILITY_EMAILS_ENABLED: '1' }, () =>
        step(
          '41-catalogue-sweep-hides-missing-emails-on',
          get('/involve'),
          200,
        ),
      );
    });

    it('42-catalogue-sweep-hides-missing', async () => {
      await seedSweepProgrammes();
      script.pages = [[feedRow(5116)]];
      await step('42-catalogue-sweep-hides-missing', get('/involve'), 200);
    });

    it('43-catalogue-short-list-refused', async () => {
      await seedBaseline(100);
      await seedOffers([
        storedOffer(oid('b1', 1), 5116),
        storedOffer(oid('b1', 21), 6001),
      ]);
      script.pages = [[feedRow(5116), feedRow(5200)]];
      await step('43-catalogue-short-list-refused', get('/involve'), 200);
    });

    it('44-catalogue-baseline-unreadable', async () => {
      await seedOffers([
        storedOffer(oid('b1', 1), 5116),
        storedOffer(oid('b1', 21), 6001),
      ]);
      script.pages = [[feedRow(5116), feedRow(5200)]];
      await failPort(affiliateCataloguePort, 'readFeedBaseline', () =>
        step('44-catalogue-baseline-unreadable', get('/involve'), 200),
      );
    });

    it('45-catalogue-relinks-recreated-programme', async () => {
      await seedRecreatedProgramme();
      script.pages = [recreatedFeed()];
      await step(
        '45-catalogue-relinks-recreated-programme',
        get('/involve'),
        200,
      );
    });

    it('46-catalogue-bound-programme-claimed', async () => {
      await seedOffers([
        storedOffer(oid('b1', 15), 4100, {
          provider_offer_id: 5116,
          provider_merchant_id: 5116,
          offer_name_display: 'Bound 4100',
        }),
        storedOffer(oid('b1', 16), 5116, {
          source: 'accesstrade',
          offer_name_display: 'Other network 5116',
        }),
      ]);
      script.pages = [[feedRow(5116)]];
      await step('46-catalogue-bound-programme-claimed', get('/involve'), 200);
    });

    it('47-catalogue-catalog-read-store-down', async () => {
      await seedListedProgrammes();
      script.pages = [listedFeed()];
      await failPort(catalogueSyncPort, 'listSyncCatalogue', () =>
        step('47-catalogue-catalog-read-store-down', get('/involve'), 500),
      );
    });

    it('48-catalogue-store-down-after-first-write', async () => {
      await seedOffers([
        storedOffer(oid('b1', 1), 5116, {
          commissions: [{ commission: '4%' }],
        }),
      ]);
      script.pages = [[feedRow(5116), feedRow(5200)]];
      await failPort(
        catalogueSyncPort,
        'refreshProgramme',
        () =>
          step(
            '48-catalogue-store-down-after-first-write',
            get('/involve'),
            500,
          ),
        ([offerId]) => offerId === 5200,
      );
    });

    it('49-catalogue-intake-rules-on', async () => {
      await seedOffers([storedOffer(oid('b1', 1), 5116)]);
      script.pages = [intakeFeed()];
      await withEnv({ PROGRAMME_INTAKE_RULES_ENABLED: '1' }, () =>
        step('49-catalogue-intake-rules-on', get('/involve'), 200),
      );
    });

    it('50-catalogue-cap-currency-guard-on', async () => {
      await capCurrencySeed();
      script.pages = [capCurrencyFeed()];
      await withEnv({ PROGRAM_CAP_CURRENCY_GUARD_ENABLED: '1' }, () =>
        step('50-catalogue-cap-currency-guard-on', get('/involve'), 200),
      );
    });

    it('51-catalogue-cap-currency-guard-dry-run', async () => {
      await capCurrencySeed();
      script.pages = [capCurrencyFeed()];
      await withEnv({ PROGRAM_CAP_CURRENCY_GUARD_ENABLED: 'dry-run' }, () =>
        step('51-catalogue-cap-currency-guard-dry-run', get('/involve'), 200),
      );
    });

    it('52-catalogue-manual-fee-flag-on', async () => {
      await manualFeeSeed();
      script.pages = [[feedRow(5116, { commissions: [{ commission: '5%' }] })]];
      await withEnv({ PROGRAM_MANUAL_FEE_ENABLED: '1' }, () =>
        step('52-catalogue-manual-fee-flag-on', get('/involve'), 200),
      );
    });

    it('53-catalogue-probes-switched-off', async () => {
      await seedListedProgrammes();
      script.pages = [listedFeed()];
      await withEnv({ TRACKING_LIVENESS_PROBES_ENABLED: 'false' }, () =>
        step('53-catalogue-probes-switched-off', get('/involve'), 200),
      );
    });

    it('54-catalogue-probe-reaches-merchant', async () => {
      await seedProbedProgramme();
      script.pages = [[feedRow(5116)]];
      script.hop = 'merchant';
      await step('54-catalogue-probe-reaches-merchant', get('/involve'), 200);
    });

    it('55-catalogue-probe-paused-hides-and-alerts', async () => {
      await seedProbedProgramme();
      script.pages = [[feedRow(5116)]];
      script.hop = 'paused';
      await step(
        '55-catalogue-probe-paused-hides-and-alerts',
        get('/involve'),
        200,
      );
    });

    it('56-catalogue-probe-network-error', async () => {
      await seedProbedProgramme();
      script.pages = [[feedRow(5116)]];
      script.hop = 'network';
      await step('56-catalogue-probe-network-error', get('/involve'), 200);
    });

    it('57-catalogue-enforced', async () => {
      await seedListedProgrammes();
      await latch();
      script.pages = [listedFeed()];
      await step('57-catalogue-enforced', get('/involve'), 200);
    });

    it('58-catalogue-enforced-sweep-hides-missing', async () => {
      await seedSweepProgrammes();
      await latch();
      script.pages = [[feedRow(5116)]];
      await step(
        '58-catalogue-enforced-sweep-hides-missing',
        get('/involve'),
        200,
      );
    });

    it('59-catalogue-enforced-intake-rules-on', async () => {
      await seedOffers([storedOffer(oid('b1', 1), 5116)]);
      await latch();
      script.pages = [intakeFeed()];
      await withEnv({ PROGRAMME_INTAKE_RULES_ENABLED: '1' }, () =>
        step('59-catalogue-enforced-intake-rules-on', get('/involve'), 200),
      );
    });

    it('60-catalogue-enforced-manual-fee-flag-on', async () => {
      await manualFeeSeed();
      await latch();
      script.pages = [[feedRow(5116, { commissions: [{ commission: '5%' }] })]];
      await withEnv({ PROGRAM_MANUAL_FEE_ENABLED: '1' }, () =>
        step('60-catalogue-enforced-manual-fee-flag-on', get('/involve'), 200),
      );
    });

    it('61-catalogue-enforced-store-down-aborts', async () => {
      await seedOffers([
        storedOffer(oid('b1', 1), 5116, {
          commissions: [{ commission: '4%' }],
        }),
      ]);
      await latch();
      script.pages = [[feedRow(5116), feedRow(5200)]];
      await failPort(
        catalogueSyncPort,
        'refreshProgramme',
        () =>
          step('61-catalogue-enforced-store-down-aborts', get('/involve'), 500),
        ([offerId]) => offerId === 5200,
      );
    });

    it('62-catalogue-latch-not-ready', async () => {
      await seedListedProgrammes();
      await latch('applying');
      script.pages = [listedFeed()];
      await step('62-catalogue-latch-not-ready', get('/involve'), 503);
    });

    it('63-catalogue-enforced-relinks-recreated-programme', async () => {
      await seedRecreatedProgramme();
      await latch();
      script.pages = [recreatedFeed()];
      await step(
        '63-catalogue-enforced-relinks-recreated-programme',
        get('/involve'),
        200,
      );
    });

    it('64-catalogue-enforced-cap-currency-guard-on', async () => {
      await capCurrencySeed();
      await latch();
      script.pages = [capCurrencyFeed()];
      await withEnv({ PROGRAM_CAP_CURRENCY_GUARD_ENABLED: '1' }, () =>
        step(
          '64-catalogue-enforced-cap-currency-guard-on',
          get('/involve'),
          200,
        ),
      );
    });

    it('65-catalogue-skips-unusable-feed-rows', async () => {
      await seedOffers([
        storedOffer(oid('b1', 1), 5116),
        storedOffer(oid('b1', 71), 5500),
      ]);
      script.pages = [
        [
          feedRow(5116),
          feedRow(0),
          feedRow(5116, { offer_id: 'abc' }),
          feedRow(5500, { merchant_id: -1 }),
        ],
      ];
      await step('65-catalogue-skips-unusable-feed-rows', get('/involve'), 200);
    });

    it('66-catalogue-listed-programme-is-not-relinked', async () => {
      await seedOffers([
        storedOffer(oid('b1', 1), 5116, {
          preview_url: 'https://shop.example.test/preview/5116',
          tracking_link: 'https://shop.example.test/track/5116',
        }),
      ]);
      script.pages = [[feedRow(5116), feedRow(5200)]];
      await step(
        '66-catalogue-listed-programme-is-not-relinked',
        get('/involve'),
        200,
      );
    });

    const conversionBody = { page: 1, limit: 10 };

    it('70-conversion-invalid-body', async () => {
      await seedMember();
      await step(
        '70-conversion-invalid-body',
        post('/involve/conversion/7001', { page: 'nope', limit: 10 }),
        400,
      );
    });

    it('71-conversion-bad-subject', async () => {
      caller.sub = 'not-an-object-id';
      await step(
        '71-conversion-bad-subject',
        post('/involve/conversion/7001', conversionBody),
        404,
      );
    });

    it('72-conversion-missing-user', async () => {
      caller.sub = hex(MISSING);
      await seedMember();
      await step(
        '72-conversion-missing-user',
        post('/involve/conversion/7001', conversionBody),
        404,
      );
    });

    it('73-conversion-found', async () => {
      await seedMember();
      await step(
        '73-conversion-found',
        post('/involve/conversion/7001', conversionBody),
        201,
      );
    });

    it('74-conversion-warm-token', async () => {
      await seedMember();
      tokenCache.set('access_token_involve', 'recorded-token');
      await step(
        '74-conversion-warm-token',
        post('/involve/conversion/7001', conversionBody),
        201,
      );
    });

    it('75-conversion-defaults', async () => {
      await seedMember();
      await step(
        '75-conversion-defaults',
        post('/involve/conversion/abc', { page: 0, limit: 0 }),
        201,
      );
    });

    it('76-conversion-token-expired', async () => {
      await seedMember();
      script.failures.push({
        suffix: '/conversions/all',
        error: httpError(401, 'Token expired'),
      });
      await step(
        '76-conversion-token-expired',
        post('/involve/conversion/7001', conversionBody),
        201,
      );
    });

    it('77-conversion-token-rejected-twice', async () => {
      await seedMember();
      script.persistent.push({
        suffix: '/conversions/all',
        error: httpError(401, 'Token expired'),
      });
      await step(
        '77-conversion-token-rejected-twice',
        post('/involve/conversion/7001', conversionBody),
        500,
      );
    });

    it('78-conversion-upstream-down', async () => {
      await seedMember();
      script.persistent.push({
        suffix: '/conversions/all',
        error: httpError(500, 'conversions down'),
      });
      await step(
        '78-conversion-upstream-down',
        post('/involve/conversion/7001', conversionBody),
        500,
      );
    });

    it('79-conversion-sign-in-rejected', async () => {
      await seedMember();
      script.persistent.push({
        suffix: '/authenticate',
        error: httpError(401, 'rejected credential'),
      });
      await step(
        '79-conversion-sign-in-rejected',
        post('/involve/conversion/7001', conversionBody),
        502,
      );
    });

    it('80-conversion-sign-in-no-token', async () => {
      await seedMember();
      script.authenticate = 'no-token';
      await step(
        '80-conversion-sign-in-no-token',
        post('/involve/conversion/7001', conversionBody),
        502,
      );
    });

    it('81-conversion-user-store-down', async () => {
      await seedMember();
      await failPort(userReadPort, 'existsById', () =>
        step(
          '81-conversion-user-store-down',
          post('/involve/conversion/7001', conversionBody),
          500,
        ),
      );
    });

    it('90-conversion-all-invalid-body', async () => {
      await seedMember();
      await seedFee();
      await step(
        '90-conversion-all-invalid-body',
        post('/involve/conversion-all', { page: 'nope', limit: 10 }),
        400,
      );
    });

    it('91-conversion-all-bad-subject', async () => {
      caller.sub = 'not-an-object-id';
      await seedFee();
      await step(
        '91-conversion-all-bad-subject',
        post('/involve/conversion-all', conversionBody),
        404,
      );
    });

    it('92-conversion-all-missing-user', async () => {
      caller.sub = hex(MISSING);
      await seedFee();
      await step(
        '92-conversion-all-missing-user',
        post('/involve/conversion-all', conversionBody),
        404,
      );
    });

    it('93-conversion-all-no-fee-rate', async () => {
      await seedMember();
      await step(
        '93-conversion-all-no-fee-rate',
        post('/involve/conversion-all', conversionBody),
        400,
      );
    });

    it('94-conversion-all-empty', async () => {
      await seedMember();
      await seedFee();
      await step(
        '94-conversion-all-empty',
        post('/involve/conversion-all', conversionBody),
        201,
      );
    });

    it('95-conversion-all-found', async () => {
      await seedOrders();
      await step(
        '95-conversion-all-found',
        post('/involve/conversion-all', conversionBody),
        201,
      );
    });

    it('96-conversion-all-paid-only-on', async () => {
      await seedOrders();
      await withEnv(
        { PAID_ONLY_WITHDRAW_FROM: '2026-11-01T00:00:00.000Z' },
        () =>
          step(
            '96-conversion-all-paid-only-on',
            post('/involve/conversion-all', conversionBody),
            201,
          ),
      );
    });

    it('97-conversion-all-user-store-down', async () => {
      await seedOrders();
      await failPort(userReadPort, 'existsById', () =>
        step(
          '97-conversion-all-user-store-down',
          post('/involve/conversion-all', conversionBody),
          500,
        ),
      );
    });

    it('98-conversion-all-fee-store-down', async () => {
      await seedOrders();
      await failPort(readPort, 'findFeeRate', () =>
        step(
          '98-conversion-all-fee-store-down',
          post('/involve/conversion-all', conversionBody),
          500,
        ),
      );
    });

    it('99-conversion-all-orders-store-down', async () => {
      await seedOrders();
      await failPort(readPort, 'listMemberConversions', () =>
        step(
          '99-conversion-all-orders-store-down',
          post('/involve/conversion-all', conversionBody),
          500,
        ),
      );
    });
  },
);
