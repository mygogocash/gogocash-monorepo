import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { CACHE_MANAGER } from '@nestjs/cache-manager';
import {
  HttpException,
  ValidationPipe,
  type CanActivate,
  type ExecutionContext,
  type INestApplication,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { Types } from 'mongoose';
import type { Pool } from 'pg';
import request from 'supertest';

import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AffiliateCataloguePort } from 'src/affiliate/affiliate-catalogue.port';
import { PostgresAffiliateCatalogueAdapter } from 'src/affiliate/affiliate-catalogue.postgres.adapter';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { ApiKeyGuard } from 'src/common/api-key.guard';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { CategoryIntegrityService } from 'src/policy/category-integrity.service';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { TrackingTapService } from 'src/tracking-tap/tracking-tap.service';
import { UserReadPort } from 'src/user/user-read.port';
import { PostgresUserReadAdapter } from 'src/user/user-read.postgres.adapter';

import { ConversionIngestService } from './conversion-ingest.service';
import { InvolveCatalogueSyncPort } from './involve-catalogue-sync.port';
import { PostgresInvolveCatalogueSyncAdapter } from './involve-catalogue-sync.postgres.adapter';
import { InvolveClickWritePort } from './involve-click-write.port';
import { PostgresInvolveClickWriteAdapter } from './involve-click-write.postgres.adapter';
import { involveGeneralDestinationHash } from './involve-general-destination';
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
import { InvolveController } from './involve.controller';
import { InvolveService } from './involve.service';

externalPostgresConfigured();

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[involve-mint recorded postgres spec] skipped: ${skipReason}`);
}

(globalThis as unknown as Record<string, number>).__involveMintPgUuid = 0;
jest.mock('node:crypto', () => {
  const actual =
    jest.requireActual<typeof import('node:crypto')>('node:crypto');
  return {
    ...actual,
    randomUUID: () => {
      const slot = globalThis as unknown as Record<string, number>;
      slot.__involveMintPgUuid = (slot.__involveMintPgUuid ?? 0) + 1;
      return `00000000-0000-4000-8000-${String(slot.__involveMintPgUuid).padStart(12, '0')}`;
    },
    randomBytes: (size: number) => {
      const fn = (
        globalThis as unknown as {
          __involveMintPgNextOidBytes?: () => Buffer;
        }
      ).__involveMintPgNextOidBytes;
      return size === 12 && fn ? fn() : actual.randomBytes(size);
    },
  };
});
jest.mock('crypto', () => {
  const actual = jest.requireActual<typeof import('crypto')>('crypto');
  return {
    ...actual,
    randomUUID: () => {
      const slot = globalThis as unknown as Record<string, number>;
      slot.__involveMintPgUuid = (slot.__involveMintPgUuid ?? 0) + 1;
      return `00000000-0000-4000-8000-${String(slot.__involveMintPgUuid).padStart(12, '0')}`;
    },
    randomBytes: (size: number) => {
      const fn = (
        globalThis as unknown as {
          __involveMintPgNextOidBytes?: () => Buffer;
        }
      ).__involveMintPgNextOidBytes;
      return size === 12 && fn ? fn() : actual.randomBytes(size);
    },
  };
});

const RECORDED_DIR = path.join(
  __dirname,
  '../test-support/recorded/involve-mint',
);

type Row = Record<string, unknown>;
type RecordedRequest = {
  method: 'POST';
  path: string;
  body: unknown;
  headers: Record<string, string>;
};

const BASE_NOW = new Date('2026-11-15T05:00:00.000Z');
const STEP_MS = 10 * 60_000;

const idAt = (seconds: number) => Types.ObjectId.createFromTime(seconds);
const MEMBER = idAt(1_700_200_001);
const OTHER_MEMBER = idAt(1_700_200_002);
const AI_MEMBER = idAt(1_700_200_003);
const MISSING_MEMBER = idAt(1_700_200_099);
const LIVE_OFFER = idAt(1_700_200_100);
const XTRA_SHOP = idAt(1_700_200_110);
const MANUAL_OFFER = idAt(1_700_200_120);
const FEE_RATE = idAt(1_700_200_130);
const CACHE_ROW = idAt(1_700_200_200);

const OFFER_ID = 1001;
const MERCHANT_ID = 2001;
const SHOP_ID = 3001;
const MANUAL_OFFER_ID = 9001;
const GENERAL_HASH = involveGeneralDestinationHash();
const sha256 = (text: string) =>
  createHash('sha256').update(text).digest('hex');

const reservationIdOf = (
  userId: Types.ObjectId,
  offerId: number,
  merchantId: number,
  destinationHash: string,
): string =>
  createHash('sha256')
    .update(
      `involve:${userId.toHexString()}:${offerId}:${merchantId}:${destinationHash}`,
      'utf8',
    )
    .digest('hex');

const INVOLVE_ENDPOINT = 'https://api.involve.asia/api';
type Reply =
  | { kind: 'reply'; status: number; data: unknown }
  | { kind: 'drop'; message: string; code: string };
const replyOk = (data: unknown): Reply => ({
  kind: 'reply',
  status: 200,
  data,
});
const replyHttp = (status: number, data: unknown): Reply => ({
  kind: 'reply',
  status,
  data,
});
const replyDrop = (message: string, code: string): Reply => ({
  kind: 'drop',
  message,
  code,
});

type Wire = {
  method: string;
  path: string;
  authorization?: string;
  body: unknown;
  timeout?: number;
  unscripted?: true;
};

const outbound: Wire[] = [];
const unscripted: Wire[] = [];
const scripts: Record<string, Reply[]> = {};

const authenticateOk = (n: number): Reply =>
  replyOk({ status: 'success', data: { token: `recorded-token-${n}` } });
const generateOk = (
  url: string,
  offerId = OFFER_ID,
  merchantId = MERCHANT_ID,
): Reply =>
  replyOk({
    status: 'success',
    message: 'Success',
    data: {
      offer_id: offerId,
      merchant_id: merchantId,
      url,
      tracking_link: url,
    },
  });
const generateRefused = (status: number, message: string): Reply =>
  replyHttp(status, { status: 'error', message, data: [] });

function parseBody(data: unknown): unknown {
  if (typeof data !== 'string') return data ?? null;
  try {
    return JSON.parse(data);
  } catch {
    return data;
  }
}

async function involveTransport(config: InternalAxiosRequestConfig) {
  const url = String(config.url);
  const sentPath = url.startsWith(INVOLVE_ENDPOINT)
    ? url.slice(INVOLVE_ENDPOINT.length)
    : url;
  const authorization = config.headers?.get?.('Authorization');
  const wire: Wire = {
    method: String(config.method).toUpperCase(),
    path: sentPath,
    ...(authorization ? { authorization: String(authorization) } : {}),
    body: parseBody(config.data),
    timeout: config.timeout,
  };
  const next = scripts[sentPath]?.shift();
  if (!next) {
    outbound.push({ ...wire, unscripted: true });
    unscripted.push({ ...wire, unscripted: true });
    throw new AxiosError('unscripted call', AxiosError.ERR_NETWORK, config);
  }
  outbound.push(wire);
  if (next.kind === 'drop') {
    throw new AxiosError(next.message, next.code, config);
  }
  const response = {
    data: next.data,
    status: next.status,
    statusText: String(next.status),
    headers: {},
    config,
    request: {},
  };
  if (next.status >= 200 && next.status < 300) return response;
  throw new AxiosError(
    `Request failed with status code ${next.status}`,
    next.status >= 500
      ? AxiosError.ERR_BAD_RESPONSE
      : AxiosError.ERR_BAD_REQUEST,
    config,
    undefined,
    response,
  );
}

type Call = { service: string; method: string; [key: string]: unknown };
const collaboratorCalls: Call[] = [];
const cacheCalls: unknown[] = [];
const cacheStore = new Map<string, unknown>();

const cacheStandIn = {
  get: async (key: string) => {
    cacheCalls.push({ op: 'get', key });
    return cacheStore.get(key);
  },
  set: async (key: string, value: unknown, ttl?: number) => {
    cacheCalls.push({ op: 'set', key, ttl });
    cacheStore.set(key, value);
    return value;
  },
  del: async (key: string) => {
    cacheCalls.push({ op: 'del', key });
    cacheStore.delete(key);
    return true;
  },
};

const describeFailure = (error: unknown) =>
  error instanceof HttpException
    ? { status: error.getStatus(), response: error.getResponse() }
    : {
        name: error instanceof Error ? error.name : typeof error,
        message: error instanceof Error ? error.message : String(error),
      };

const trackingTapStandIn = {
  observe: <T>(context: Record<string, unknown>, work: PromiseLike<T> | T) => {
    const { tapId, ...rest } = context;
    const seen = { ...rest, hasTapId: tapId instanceof Types.ObjectId };
    return Promise.resolve(work).then(
      (value) => {
        collaboratorCalls.push({
          service: 'tracking-tap',
          method: 'observe',
          context: seen,
          result: 'success',
        });
        return value;
      },
      (error: unknown) => {
        collaboratorCalls.push({
          service: 'tracking-tap',
          method: 'observe',
          context: seen,
          result: 'failure',
          error: describeFailure(error),
        });
        throw error;
      },
    );
  },
  stampResult: <T>(_context: unknown, value: T) => value,
};

let analyticsDown = false;
const analyticsStandIn = {
  capture: async (...args: unknown[]) => {
    collaboratorCalls.push({ service: 'analytics', method: 'capture', args });
    if (analyticsDown) throw new Error('analytics is down');
  },
};

const opsAlertStandIn = {
  dispatch: async (input: unknown) => {
    collaboratorCalls.push({ service: 'ops-alert', method: 'dispatch', input });
    return { status: 'skipped' };
  },
};

const activityStandIn = {
  append: async () => undefined,
};

const userRow = (id: Types.ObjectId, name: string, email?: string): Row => ({
  _id: id,
  id_firebase: `recorded-${name.toLowerCase()}`,
  username: name.toLowerCase(),
  name,
  email: email ?? `${name.toLowerCase()}@example.test`,
});

const involveOffer = (over: Row = {}): Row => ({
  _id: LIVE_OFFER,
  offer_id: OFFER_ID,
  merchant_id: MERCHANT_ID,
  offer_name: 'Recorded Shop',
  offer_name_display: 'Recorded Shop',
  source: 'involve',
  status: 'approved',
  disabled: false,
  partner_availability: 'available',
  cashback_allowed: true,
  preview_url: 'https://shop.example.test/',
  tracking_link: 'https://invol.co/rec-1001',
  merchant_domains: ['shop.example.test'],
  countries: ['Thailand'],
  countries_iso: ['TH'],
  ...over,
});

const xtraShop = (over: Row = {}): Row => ({
  _id: XTRA_SHOP,
  source: 'involve_shopeextra',
  shopId: SHOP_ID,
  marketplace: 'shopee',
  shopName: 'Recorded Xtra Shop',
  shopLink: 'https://shop.example.test/xtra',
  country: 'TH',
  cashbackRate: 0.015,
  offerId: LIVE_OFFER,
  trackingLink: 'https://invol.co/xtra-3001',
  active: true,
  ...over,
});

const manualOffer = (over: Row = {}): Row => ({
  _id: MANUAL_OFFER,
  offer_id: MANUAL_OFFER_ID,
  merchant_id: 9101,
  offer_name: 'Recorded Manual Shop',
  source: 'manual',
  status: 'approved',
  disabled: false,
  cashback_allowed: true,
  provider_offer_id: OFFER_ID,
  provider_merchant_id: MERCHANT_ID,
  tracking_link: 'https://invol.co/manual-9001',
  tracking_days: 30,
  confirm_days: 60,
  max_cap: 500,
  currency: 'THB',
  updatedAt: new Date('2026-11-01T05:00:00.000Z'),
  ...over,
});

const post = (
  reqPath: string,
  body: unknown,
  headers: Record<string, string> = {},
): RecordedRequest => ({ method: 'POST', path: reqPath, body, headers });

type Seeds = {
  now: Date;
  insert: (collection: string, ...rows: Row[]) => Promise<void>;
  refuseWrites: (table: string, pgPredicate: string) => Promise<void>;
  allowWrites: (table: string) => Promise<void>;
  dropDestinationIndex: () => Promise<void>;
  restoreDestinationIndex: () => Promise<void>;
  setRetentionIndexError: (error: Error | null) => void;
};

type Scenario = {
  name: string;
  request: RecordedRequest;
  caller?: Types.ObjectId | string;
  seed?: (seeds: Seeds) => Promise<void>;
  after?: (seeds: Seeds) => Promise<void>;
  involve?: { authenticate?: Reply[]; generate?: Reply[]; offers?: Reply[] };
  warm?: boolean;
  env?: Record<string, string | undefined>;
  chain?: boolean;
  analyticsDown?: boolean;
};

const clockOf = (name: string): Date => {
  const [, number, letter] = /^(\d+)([a-z]?)/.exec(name) ?? [];
  const extra = letter ? (letter.charCodeAt(0) - 96) * 2 : 0;
  return new Date(
    BASE_NOW.getTime() + Number(number) * STEP_MS + extra * 60_000,
  );
};
const minutes = (from: Date, n: number) =>
  new Date(from.getTime() + n * 60_000);
const AI_EMAIL = 'ai.member@example.test';
const CLIENT = { 'x-gogocash-client': 'android/1.0.10' };

const createAffiliate = (
  body: Row = {},
  headers: Record<string, string> = {},
) =>
  post(
    '/involve/create-affiliate',
    { offer_id: OFFER_ID, merchant_id: MERCHANT_ID, deeplink: '', ...body },
    headers,
  );
const createAffiliateAi = (body: Row = {}, email = AI_EMAIL) =>
  post(
    `/involve/create-affiliate-ai/${encodeURIComponent(email)}`,
    { email, offer_id: OFFER_ID, merchant_id: MERCHANT_ID, ...body },
    CLIENT,
  );
const xtraClick = (body: Row = {}) =>
  post(
    '/involve/xtra-click',
    { offer_id: OFFER_ID, shop_id: SHOP_ID, ...body },
    CLIENT,
  );
const manualClick = (body: Row = {}) =>
  post('/involve/manual-click', { offer_id: MANUAL_OFFER_ID, ...body }, CLIENT);

const cacheRowFor = (over: Row = {}, user = MEMBER): Row => ({
  _id: CACHE_ROW,
  offer_id: OFFER_ID,
  merchant_id: MERCHANT_ID,
  user_id: user,
  deeplink: 'https://invol.co/cached-1001',
  source: 'involve',
  destination_url: '',
  destination_hash: GENERAL_HASH,
  click_date: [new Date('2026-11-14T05:00:00.000Z')],
  createdAt: new Date('2026-11-14T05:00:00.000Z'),
  updatedAt: new Date('2026-11-14T05:00:00.000Z'),
  ...over,
});

const reservationRow = (
  status: string,
  now: Date,
  over: Row = {},
  user = MEMBER,
): Row => ({
  _id: reservationIdOf(user, OFFER_ID, MERCHANT_ID, GENERAL_HASH),
  source: 'involve',
  user_id: user,
  offer_id: OFFER_ID,
  merchant_id: MERCHANT_ID,
  destination_hash: GENERAL_HASH,
  destination_url: '',
  status,
  owner_token: 'seeded-owner',
  attempt_token: 'seeded-attempt',
  lease_expires_at: minutes(now, 2),
  created_at: minutes(now, -60),
  updated_at: minutes(now, -60),
  ...over,
});

const feedRow = (over: Row = {}): Row => ({
  offer_id: 1501,
  merchant_id: 2501,
  offer_name: 'Recorded Shop',
  preview_url: 'https://shop.example.test/',
  tracking_link: 'https://invol.co/relinked-1501',
  ...over,
});
const catalogue = (rows: Row[]): Reply =>
  replyOk({
    status: 'success',
    message: 'ok',
    data: {
      page: 1,
      limit: 100,
      count: rows.length,
      nextPage: null,
      data: rows,
    },
  });

type Seed = (seeds: Seeds) => Promise<void>;
const seedAll =
  (...parts: Seed[]): Seed =>
  async (seeds) => {
    for (const part of parts) await part(seeds);
  };
const withMember: Seed = ({ insert }) =>
  insert('users', userRow(MEMBER, 'Member'));
const withAiMember: Seed = ({ insert }) =>
  insert('users', userRow(AI_MEMBER, 'AiMember', AI_EMAIL));
const withOffer =
  (over: Row = {}): Seed =>
  ({ insert }) =>
    insert('offers', involveOffer(over));
const withRows =
  (collection: string, build: (now: Date) => Row[]): Seed =>
  ({ insert, now }) =>
    insert(collection, ...build(now));
const memberAndOffer = (over: Row = {}) => seedAll(withMember, withOffer(over));
const aiMemberAndOffer = (over: Row = {}) =>
  seedAll(withAiMember, withOffer(over));

const refuseWrites =
  (table: string, pgPredicate: string): Seed =>
  async (seeds) =>
    seeds.refuseWrites(table, pgPredicate);
const allowWrites =
  (table: string): Seed =>
  async (seeds) =>
    seeds.allowWrites(table);
const dropDestinationIndex: Seed = async (seeds) => {
  await seeds.dropDestinationIndex();
};
const restoreDestinationIndex: Seed = async (seeds) => {
  await seeds.restoreDestinationIndex();
};
const refusedBy = (status: number, message: string) =>
  generateRefused(status, message);

const SCENARIOS: Scenario[] = [
  {
    name: '001-create-affiliate-offer-not-live',
    request: createAffiliate(),
    seed: memberAndOffer({ disabled: true }),
  },
  {
    name: '002-create-affiliate-offer-pending-review',
    request: createAffiliate(),
    seed: memberAndOffer({ status: 'pending_review' }),
  },
  {
    name: '003-create-affiliate-offer-rejected',
    request: createAffiliate(),
    seed: memberAndOffer({ status: 'rejected' }),
  },
  {
    name: '004-create-affiliate-offer-partner-unavailable',
    request: createAffiliate(),
    seed: memberAndOffer({ partner_availability: 'unavailable' }),
  },
  {
    name: '005-create-affiliate-offer-cashback-forbidden',
    request: createAffiliate(),
    seed: memberAndOffer({ cashback_allowed: false }),
  },
  {
    name: '006-create-affiliate-merchant-id-does-not-match-the-offer',
    request: createAffiliate({ merchant_id: 2002 }),
    seed: memberAndOffer(),
  },
  {
    name: '007-create-affiliate-unsafe-deeplink',
    request: createAffiliate({ deeplink: 'javascript:alert(1)' }),
    seed: memberAndOffer(),
  },
  {
    name: '008-create-affiliate-host-is-not-the-merchants',
    request: createAffiliate({ deeplink: 'https://other.example.test/p/1' }),
    seed: memberAndOffer(),
  },
  {
    name: '009-create-affiliate-unverified-product-deeplink',
    request: createAffiliate({
      offer_id: 5031,
      merchant_id: 103877,
      deeplink: 'https://shopee.co.th/product/123/456',
    }),
    seed: seedAll(
      withMember,
      withOffer({
        offer_id: 5031,
        merchant_id: 103877,
        preview_url: 'https://shopee.co.th/',
        merchant_domains: ['shopee.co.th'],
      }),
    ),
  },
  {
    name: '010-create-affiliate-invalid-member-id',
    request: createAffiliate(),
    caller: 'not-an-objectid',
    seed: withOffer(),
  },
  {
    name: '011-create-affiliate-user-missing',
    request: createAffiliate(),
    caller: MISSING_MEMBER,
    seed: withOffer(),
  },
  {
    name: '012-create-affiliate-wrapped-programme-forbids-cashback',
    request: createAffiliate(),
    seed: seedAll(
      withMember,
      withOffer({ provider_offer_id: 7001, provider_merchant_id: 8001 }),
      ({ insert }) =>
        insert(
          'offers',
          involveOffer({
            _id: idAt(1_700_200_101),
            offer_id: 7001,
            merchant_id: 8001,
            offer_name: 'Wrapped Programme',
            cashback_allowed: false,
          }),
        ),
    ),
  },
  {
    name: '013-create-affiliate-cache-hit',
    request: createAffiliate(),
    seed: seedAll(
      memberAndOffer(),
      withRows('deeplinks', () => [cacheRowFor()]),
    ),
  },
  {
    name: '014-create-affiliate-cache-hit-exact-destination',
    request: createAffiliate({ deeplink: 'https://shop.example.test/p/1' }),
    seed: seedAll(
      memberAndOffer(),
      withRows('deeplinks', () => [
        cacheRowFor({
          deeplink: 'https://invol.co/cached-exact',
          destination_url: 'https://shop.example.test/p/1',
          destination_hash: sha256('https://shop.example.test/p/1'),
        }),
      ]),
    ),
  },
  {
    name: '015-create-affiliate-cache-hit-completes-a-provider-succeeded-reservation',
    request: createAffiliate(),
    seed: seedAll(
      memberAndOffer(),
      withRows('deeplinks', () => [cacheRowFor()]),
      withRows('affiliate_mint_reservations', (now) => [
        reservationRow('provider_succeeded', now, {
          provider_started_at: minutes(now, -5),
          provider_succeeded_at: minutes(now, -4),
          tracked_deeplink: 'https://invol.co/cached-1001',
        }),
      ]),
    ),
  },
  {
    name: '016-create-affiliate-cache-hit-identity-collision',
    request: createAffiliate(),
    seed: seedAll(
      memberAndOffer(),
      withRows('deeplinks', () => [
        cacheRowFor({ destination_url: 'https://shop.example.test/elsewhere' }),
      ]),
    ),
  },
  {
    name: '017-create-affiliate-cache-hit-untrusted-stored-link',
    request: createAffiliate(),
    seed: seedAll(
      memberAndOffer(),
      withRows('deeplinks', () => [
        cacheRowFor({ deeplink: 'https://evil.example.test/stored' }),
      ]),
    ),
  },
  {
    name: '018-create-affiliate-legacy-general-row-reused',
    request: createAffiliate(),
    seed: seedAll(
      memberAndOffer(),
      withRows('deeplinks', () => [
        cacheRowFor({
          deeplink: 'https://invol.co/legacy-1001',
          destination_url: undefined,
          destination_hash: undefined,
        }),
      ]),
    ),
  },
  {
    name: '019-create-affiliate-legacy-row-without-source-reused',
    request: createAffiliate(),
    seed: seedAll(
      memberAndOffer(),
      withRows('deeplinks', () => [
        cacheRowFor({
          deeplink: 'https://invol.co/legacy-1001',
          source: undefined,
          destination_url: undefined,
          destination_hash: undefined,
        }),
      ]),
    ),
  },
  {
    name: '020-create-affiliate-cache-lookalikes-are-not-reused',
    request: createAffiliate(),
    warm: true,
    seed: seedAll(
      memberAndOffer(),
      withRows('deeplinks', () => [
        cacheRowFor({ _id: idAt(1_700_200_201), source: 'optimise' }),
        cacheRowFor({ _id: idAt(1_700_200_202) }, OTHER_MEMBER),
        cacheRowFor({ _id: idAt(1_700_200_203), offer_id: 1002 }),
        cacheRowFor({ _id: idAt(1_700_200_204), merchant_id: 2002 }),
        cacheRowFor({
          _id: idAt(1_700_200_205),
          destination_url: 'https://shop.example.test/another',
          destination_hash: sha256('https://shop.example.test/another'),
        }),
      ]),
    ),
    involve: { generate: [generateOk('https://invol.co/mint-lookalikes')] },
  },
  {
    name: '021-create-affiliate-legacy-lookalikes-are-not-reused',
    request: createAffiliate(),
    warm: true,
    seed: seedAll(
      memberAndOffer(),
      withRows('deeplinks', () => {
        const legacy = (over: Row, user = MEMBER) =>
          cacheRowFor(
            {
              destination_url: undefined,
              destination_hash: undefined,
              ...over,
            },
            user,
          );
        return [
          legacy({ _id: idAt(1_700_200_211), source: 'optimise' }),
          legacy({ _id: idAt(1_700_200_212) }, OTHER_MEMBER),
          legacy({ _id: idAt(1_700_200_213), offer_id: 1002 }),
          legacy({ _id: idAt(1_700_200_214), merchant_id: 2002 }),
          legacy({
            _id: idAt(1_700_200_215),
            destination_url: 'https://shop.example.test/landing',
          }),
        ];
      }),
    ),
    involve: {
      generate: [generateOk('https://invol.co/mint-legacy-lookalikes')],
    },
  },
  {
    name: '022-create-affiliate-cache-hit-destination-index-missing',
    request: createAffiliate(),
    seed: seedAll(
      memberAndOffer(),
      dropDestinationIndex,
      withRows('deeplinks', () => [cacheRowFor()]),
    ),
    after: restoreDestinationIndex,
  },
  {
    name: '023-create-affiliate-new-mint-cold-token',
    request: createAffiliate({}, CLIENT),
    seed: memberAndOffer(),
    involve: {
      authenticate: [authenticateOk(1)],
      generate: [generateOk('https://invol.co/mint-023')],
    },
  },
  {
    name: '024-create-affiliate-new-mint-warm-token',
    request: createAffiliate(),
    warm: true,
    seed: memberAndOffer(),
    involve: { generate: [generateOk('https://invol.co/mint-024')] },
  },
  {
    name: '025-create-affiliate-new-mint-on-an-offer-without-source',
    request: createAffiliate(),
    warm: true,
    seed: memberAndOffer({ source: undefined }),
    involve: { generate: [generateOk('https://invol.co/mint-no-source')] },
  },
  {
    name: '026-create-affiliate-new-mint-on-a-relinked-card',
    request: createAffiliate(),
    warm: true,
    seed: memberAndOffer({
      provider_offer_id: 1501,
      provider_merchant_id: 2501,
    }),
    involve: {
      generate: [generateOk('https://invol.co/mint-relinked', 1501, 2501)],
    },
  },
  {
    name: '027-create-affiliate-new-mint-exact-destination',
    request: createAffiliate({ deeplink: 'https://shop.example.test/p/2' }),
    warm: true,
    seed: memberAndOffer(),
    involve: { generate: [generateOk('https://invol.co/mint-027')] },
  },
  {
    name: '028-create-affiliate-untrusted-legacy-row-minted-fresh',
    request: createAffiliate(),
    warm: true,
    seed: seedAll(
      memberAndOffer(),
      withRows('deeplinks', () => [
        cacheRowFor({
          deeplink: 'https://evil.example.test/legacy',
          destination_url: undefined,
          destination_hash: undefined,
        }),
      ]),
    ),
    involve: { generate: [generateOk('https://invol.co/mint-028')] },
  },
  {
    name: '029-create-affiliate-ai-new-mint-without-a-stored-offer',
    request: createAffiliateAi(),
    warm: true,
    seed: withAiMember,
    involve: { generate: [generateOk('https://invol.co/mint-029')] },
  },
  {
    name: '030-create-affiliate-ai-offer-switched-off-is-refused',
    request: createAffiliateAi(),
    warm: true,
    seed: aiMemberAndOffer({ disabled: true }),
  },
  {
    name: '031-create-affiliate-ai-offer-pending-review-is-refused',
    request: createAffiliateAi(),
    warm: true,
    seed: aiMemberAndOffer({ status: 'pending_review' }),
  },
  {
    name: '032-create-affiliate-ai-offer-rejected-is-refused',
    request: createAffiliateAi(),
    warm: true,
    seed: aiMemberAndOffer({ status: 'rejected' }),
  },
  {
    name: '033-create-affiliate-ai-offer-partner-unavailable-is-refused',
    request: createAffiliateAi(),
    warm: true,
    seed: aiMemberAndOffer({ partner_availability: 'unavailable' }),
  },
  {
    name: '034-create-affiliate-ai-offer-hidden-below-the-circuit-threshold-is-refused',
    request: createAffiliateAi(),
    warm: true,
    seed: aiMemberAndOffer({
      partner_availability: 'unavailable',
      partner_hidden_reason: 'mint_failures',
      consecutive_mint_failures: 3,
    }),
  },
  {
    name: '035-create-affiliate-circuit-open-is-refused',
    request: createAffiliate(),
    warm: true,
    seed: memberAndOffer({
      consecutive_mint_failures: 10,
      mint_circuit_last_failure_at: new Date('2026-11-15T05:00:00.000Z'),
    }),
  },
  {
    name: '036-create-affiliate-ai-circuit-half-open-trial-closes-it',
    request: createAffiliateAi(),
    warm: true,
    seed: aiMemberAndOffer({
      consecutive_mint_failures: 10,
      mint_circuit_last_failure_at: new Date('2026-11-14T05:00:00.000Z'),
      partner_availability: 'unavailable',
      partner_hidden_reason: 'mint_failures',
    }),
    involve: { generate: [generateOk('https://invol.co/mint-036')] },
  },
  {
    name: '037-create-affiliate-authentication-refused',
    request: createAffiliate(),
    seed: memberAndOffer(),
    involve: {
      authenticate: [
        replyHttp(401, {
          status: 'error',
          message: 'Invalid credentials',
          status_code: 401,
        }),
      ],
    },
  },
  {
    name: '038-create-affiliate-retry-reclaims-the-pre-mint-failure',
    request: createAffiliate(),
    chain: true,
    involve: {
      authenticate: [authenticateOk(1)],
      generate: [generateOk('https://invol.co/mint-038')],
    },
  },
  {
    name: '039-create-affiliate-authentication-answer-has-no-token',
    request: createAffiliate(),
    seed: memberAndOffer(),
    involve: { authenticate: [replyOk({ status: 'success', data: {} })] },
  },
  {
    name: '040-create-affiliate-provider-422-no-replacement',
    request: createAffiliate(),
    warm: true,
    seed: memberAndOffer(),
    involve: {
      generate: [refusedBy(422, 'Program is not available in Involve Asia')],
      offers: [
        catalogue([
          feedRow({
            offer_id: 1900,
            merchant_id: 2900,
            offer_name: 'Other Shop',
            preview_url: 'https://other.example.test/',
          }),
        ]),
      ],
    },
  },
  {
    name: '041-create-affiliate-rejection-cooldown-refuses-a-retry',
    request: createAffiliate(),
    warm: true,
    seed: seedAll(
      memberAndOffer(),
      withRows('affiliate_mint_reservations', (now) => [
        reservationRow('provider_rejected', now, {
          provider_started_at: minutes(now, -1),
          provider_rejected_at: minutes(now, -0.5),
          provider_status_code: 422,
          failure_code: 'provider_program_unavailable',
          lease_expires_at: new Date(now.getTime() + 20_000),
          expires_at: minutes(now, 60 * 24 * 90),
        }),
      ]),
    ),
  },
  {
    name: '042-create-affiliate-rejected-reservation-reclaimed-after-cooldown',
    request: createAffiliate(),
    warm: true,
    seed: seedAll(
      memberAndOffer(),
      withRows('affiliate_mint_reservations', (now) => [
        reservationRow('provider_rejected', now, {
          provider_started_at: minutes(now, -2),
          provider_rejected_at: minutes(now, -1),
          provider_status_code: 422,
          failure_code: 'provider_program_unavailable',
          lease_expires_at: new Date(now.getTime() - 1000),
          expires_at: minutes(now, 60 * 24 * 90),
        }),
      ]),
    ),
    involve: { generate: [generateOk('https://invol.co/mint-042')] },
  },
  {
    name: '043-create-affiliate-provider-404',
    request: createAffiliate(),
    warm: true,
    seed: memberAndOffer(),
    involve: { generate: [refusedBy(404, 'Offer not found')] },
  },
  {
    name: '044-create-affiliate-provider-429',
    request: createAffiliate(),
    warm: true,
    seed: memberAndOffer(),
    involve: { generate: [refusedBy(429, 'Too many requests')] },
  },
  {
    name: '045-create-affiliate-provider-400',
    request: createAffiliate(),
    warm: true,
    seed: memberAndOffer(),
    involve: { generate: [refusedBy(400, 'Invalid parameters')] },
  },
  {
    name: '046-create-affiliate-provider-500-something-went-wrong',
    request: createAffiliate(),
    warm: true,
    seed: memberAndOffer(),
    involve: {
      generate: [refusedBy(500, 'Something went wrong')],
      offers: [catalogue([])],
    },
  },
  {
    name: '047-create-affiliate-provider-422-relinks-the-card-and-mints',
    request: createAffiliate(),
    warm: true,
    seed: memberAndOffer(),
    involve: {
      generate: [
        refusedBy(422, 'Program is not available in Involve Asia'),
        generateOk('https://invol.co/mint-047', 1501, 2501),
      ],
      offers: [catalogue([feedRow()])],
    },
  },
  {
    name: '048-create-affiliate-provider-422-catalogue-unreadable',
    request: createAffiliate(),
    warm: true,
    seed: memberAndOffer(),
    involve: {
      generate: [refusedBy(422, 'Program is not available in Involve Asia')],
      offers: [
        replyHttp(503, { status: 'error', message: 'Service unavailable' }),
      ],
    },
  },
  {
    name: '049-create-affiliate-provider-422-replacement-forbids-cashback',
    request: createAffiliate(),
    warm: true,
    seed: seedAll(memberAndOffer(), ({ insert }) =>
      insert(
        'offers',
        involveOffer({
          _id: idAt(1_700_200_102),
          offer_id: 1501,
          merchant_id: 2501,
          offer_name: 'Replacement Programme',
          cashback_allowed: false,
        }),
      ),
    ),
    involve: {
      generate: [refusedBy(422, 'Program is not available in Involve Asia')],
      offers: [catalogue([feedRow()])],
    },
  },
  {
    name: '050-create-affiliate-provider-timeout',
    request: createAffiliate(),
    warm: true,
    seed: memberAndOffer(),
    involve: {
      generate: [replyDrop('timeout of 20000ms exceeded', 'ECONNABORTED')],
    },
  },
  {
    name: '051-create-affiliate-provider-401-authenticates-again',
    request: createAffiliate(),
    warm: true,
    seed: memberAndOffer(),
    involve: {
      authenticate: [authenticateOk(2)],
      generate: [
        refusedBy(401, 'Token expired'),
        generateOk('https://invol.co/mint-051'),
      ],
    },
  },
  {
    name: '052-create-affiliate-provider-401-incorrect-arguments',
    request: createAffiliate(),
    warm: true,
    seed: memberAndOffer(),
    involve: { generate: [refusedBy(401, 'Incorrect arguments supplied')] },
  },
  {
    name: '053-create-affiliate-provider-answers-an-untrusted-host',
    request: createAffiliate(),
    warm: true,
    seed: memberAndOffer(),
    involve: { generate: [generateOk('https://evil.example.test/mint-40')] },
  },
  {
    name: '054-create-affiliate-provider-answers-no-url',
    request: createAffiliate(),
    warm: true,
    seed: memberAndOffer(),
    involve: { generate: [generateOk('not a url')] },
  },
  {
    name: '055-create-affiliate-tenth-refusal-hides-the-brand',
    request: createAffiliate(),
    warm: true,
    seed: memberAndOffer({
      consecutive_mint_failures: 9,
      mint_circuit_last_failure_at: new Date('2026-11-15T05:00:00.000Z'),
    }),
    involve: { generate: [refusedBy(404, 'Offer not found')] },
  },
  {
    name: '056-create-affiliate-committed-reservation-without-a-cache-row',
    request: createAffiliate(),
    seed: seedAll(
      memberAndOffer(),
      withRows('affiliate_mint_reservations', (now) => [
        reservationRow('committed', now, {
          provider_started_at: minutes(now, -5),
          provider_succeeded_at: minutes(now, -4),
          committed_at: minutes(now, -3),
          tracked_deeplink: 'https://invol.co/committed-1001',
          expires_at: minutes(now, 60 * 24 * 90),
        }),
      ]),
    ),
  },
  {
    name: '057-create-affiliate-provider-succeeded-reservation-is-completed',
    request: createAffiliate(),
    seed: seedAll(
      memberAndOffer(),
      withRows('affiliate_mint_reservations', (now) => [
        reservationRow('provider_succeeded', now, {
          provider_started_at: minutes(now, -5),
          provider_succeeded_at: minutes(now, -4),
          tracked_deeplink: 'https://invol.co/succeeded-1001',
        }),
      ]),
    ),
  },
  {
    name: '058-create-affiliate-expired-unstarted-reservation-reclaimed',
    request: createAffiliate(),
    warm: true,
    seed: seedAll(
      memberAndOffer(),
      withRows('affiliate_mint_reservations', (now) => [
        reservationRow('reserved', now, {
          lease_expires_at: minutes(now, -1),
          expires_at: minutes(now, 60 * 24 * 90),
        }),
      ]),
    ),
    involve: { generate: [generateOk('https://invol.co/mint-058')] },
  },
  {
    name: '059-create-affiliate-uncertain-attempt-within-grace-is-refused',
    request: createAffiliate(),
    warm: true,
    seed: seedAll(
      memberAndOffer(),
      withRows('affiliate_mint_reservations', (now) => [
        reservationRow('provider_started', now, {
          provider_started_at: minutes(now, -5),
          lease_expires_at: minutes(now, -1),
        }),
      ]),
    ),
  },
  {
    name: '060-create-affiliate-uncertain-attempt-past-grace-is-minted-again',
    request: createAffiliate(),
    warm: true,
    seed: seedAll(
      memberAndOffer(),
      withRows('affiliate_mint_reservations', (now) => [
        reservationRow('provider_started', now, {
          provider_started_at: minutes(now, -30),
          lease_expires_at: minutes(now, -20),
        }),
      ]),
    ),
    involve: { generate: [generateOk('https://invol.co/mint-060')] },
  },
  {
    name: '061-create-affiliate-reservation-identity-collision',
    request: createAffiliate(),
    warm: true,
    seed: seedAll(
      memberAndOffer(),
      withRows('affiliate_mint_reservations', (now) => [
        reservationRow('reserved', now, { offer_id: 1002 }),
      ]),
    ),
  },
  {
    name: '062-create-affiliate-quota-warns-and-rations',
    request: createAffiliate(),
    warm: true,
    env: {
      INVOLVE_MINT_QUOTA_CAP: '10',
      INVOLVE_MINT_QUOTA_HIGH_WATER_PCT: '50',
    },
    seed: seedAll(
      memberAndOffer(),
      withRows('deeplinks', (now) =>
        Array.from({ length: 7 }, (_, i) => ({
          _id: idAt(1_700_300_000 + i),
          offer_id: 5000 + i,
          merchant_id: 6000 + i,
          user_id: idAt(1_700_300_100 + i),
          deeplink: `https://invol.co/quota-${i}`,
          source: 'involve',
          destination_url: '',
          destination_hash: sha256(`quota-${i}`),
          click_date: [minutes(now, -60)],
          createdAt: minutes(now, -60),
          updatedAt: minutes(now, -60),
        })),
      ),
    ),
  },
  {
    name: '063-create-affiliate-reservation-insert-refused',
    request: createAffiliate(),
    warm: true,
    seed: seedAll(
      memberAndOffer(),
      refuseWrites('affiliate_mint_reservations', `NEW.source = 'involve'`),
    ),
    after: allowWrites('affiliate_mint_reservations'),
  },
  {
    name: '064-create-affiliate-provider-result-write-refused',
    request: createAffiliate(),
    warm: true,
    seed: seedAll(
      memberAndOffer(),
      refuseWrites(
        'affiliate_mint_reservations',
        `NEW.status = 'provider_succeeded'`,
      ),
    ),
    after: allowWrites('affiliate_mint_reservations'),
    involve: { generate: [generateOk('https://invol.co/mint-064')] },
  },
  {
    name: '065-create-affiliate-cache-insert-refused',
    request: createAffiliate(),
    warm: true,
    seed: seedAll(
      memberAndOffer(),
      refuseWrites('deeplinks', `NEW.source = 'involve'`),
    ),
    after: allowWrites('deeplinks'),
    involve: { generate: [generateOk('https://invol.co/mint-065')] },
  },
  {
    name: '066-create-affiliate-commit-mark-refused-still-answers',
    request: createAffiliate(),
    warm: true,
    seed: seedAll(
      memberAndOffer(),
      refuseWrites('affiliate_mint_reservations', `NEW.status = 'committed'`),
    ),
    after: allowWrites('affiliate_mint_reservations'),
    involve: { generate: [generateOk('https://invol.co/mint-066')] },
  },
  {
    name: '066a-create-affiliate-cache-insert-collides-with-another-row',
    request: createAffiliate(),
    warm: true,
    seed: seedAll(memberAndOffer(), ({ insert, now }) =>
      insert(
        'deeplinks',
        cacheRowFor(
          {
            _id: Types.ObjectId.createFromHexString(
              `${Math.floor(now.getTime() / 1000)
                .toString(16)
                .padStart(8, '0')}0102030405000002`,
            ),
          },
          OTHER_MEMBER,
        ),
      ),
    ),
    involve: { generate: [generateOk('https://invol.co/mint-066a')] },
  },
  {
    name: '067-create-affiliate-cache-hit-touch-refused',
    request: createAffiliate(),
    seed: seedAll(
      memberAndOffer(),
      withRows('deeplinks', () => [cacheRowFor()]),
      refuseWrites(
        'deeplinks',
        'COALESCE(array_length(NEW.click_date, 1), 0) >= 2',
      ),
    ),
    after: allowWrites('deeplinks'),
  },
  {
    name: '068-xtra-click-first-click',
    request: xtraClick(),
    seed: seedAll(withOffer(), ({ insert }) =>
      insert('involve_shops', xtraShop()),
    ),
  },
  {
    name: '069-xtra-click-repeat-click-appends',
    request: xtraClick(),
    seed: seedAll(
      withOffer(),
      ({ insert }) => insert('involve_shops', xtraShop()),
      withRows('deeplinks', () => [
        cacheRowFor({
          deeplink: 'https://invol.co/xtra-3001',
          source: 'involve_xtra_click',
          destination_url: undefined,
          destination_hash: undefined,
        }),
      ]),
    ),
  },
  {
    name: '070-xtra-click-shop-period-ends-in-the-future',
    request: xtraClick(),
    seed: seedAll(withOffer(), ({ insert, now }) =>
      insert('involve_shops', xtraShop({ periodEnd: minutes(now, 24 * 60) })),
    ),
  },
  {
    name: '071-xtra-click-shop-period-is-null',
    request: xtraClick(),
    seed: seedAll(withOffer(), ({ insert }) =>
      insert('involve_shops', xtraShop({ periodEnd: null })),
    ),
  },
  {
    name: '072-xtra-click-offer-missing',
    request: xtraClick(),
    seed: ({ insert }) => insert('involve_shops', xtraShop()),
  },
  {
    name: '073-xtra-click-offer-switched-off',
    request: xtraClick(),
    seed: seedAll(withOffer({ disabled: true }), ({ insert }) =>
      insert('involve_shops', xtraShop()),
    ),
  },
  {
    name: '074-xtra-click-offer-pending-review',
    request: xtraClick(),
    seed: seedAll(withOffer({ status: 'pending_review' }), ({ insert }) =>
      insert('involve_shops', xtraShop()),
    ),
  },
  {
    name: '075-xtra-click-offer-partner-unavailable',
    request: xtraClick(),
    seed: seedAll(
      withOffer({ partner_availability: 'unavailable' }),
      ({ insert }) => insert('involve_shops', xtraShop()),
    ),
  },
  {
    name: '076-xtra-click-offer-cashback-forbidden',
    request: xtraClick(),
    seed: seedAll(withOffer({ cashback_allowed: false }), ({ insert }) =>
      insert('involve_shops', xtraShop()),
    ),
  },
  {
    name: '077-xtra-click-offer-rejected',
    request: xtraClick(),
    seed: seedAll(withOffer({ status: 'rejected' }), ({ insert }) =>
      insert('involve_shops', xtraShop()),
    ),
  },
  {
    name: '078-xtra-click-offer-of-another-network',
    request: xtraClick(),
    seed: seedAll(withOffer({ source: 'accesstrade' }), ({ insert }) =>
      insert('involve_shops', xtraShop()),
    ),
  },
  {
    name: '079-xtra-click-offer-without-merchant-id',
    request: xtraClick(),
    seed: seedAll(
      ({ insert }) => {
        const { merchant_id: _omitted, ...row } = involveOffer();
        return insert('offers', row);
      },
      ({ insert }) => insert('involve_shops', xtraShop()),
    ),
  },
  {
    name: '080-xtra-click-lookalike-rows-are-not-appended',
    request: xtraClick(),
    seed: seedAll(
      withOffer(),
      ({ insert }) => insert('involve_shops', xtraShop()),
      withRows('deeplinks', () => {
        const click = (over: Row, user = MEMBER) =>
          cacheRowFor(
            {
              deeplink: 'https://invol.co/xtra-3001',
              source: 'involve_xtra_click',
              destination_url: undefined,
              destination_hash: undefined,
              ...over,
            },
            user,
          );
        return [
          click({ _id: idAt(1_700_200_221) }, OTHER_MEMBER),
          click({ _id: idAt(1_700_200_222), offer_id: 1002 }),
          click({ _id: idAt(1_700_200_223), merchant_id: 2002 }),
          click({ _id: idAt(1_700_200_224), source: 'involve' }),
        ];
      }),
    ),
  },
  {
    name: '081-xtra-click-shop-missing',
    request: xtraClick(),
    seed: seedAll(withOffer(), ({ insert }) =>
      insert('involve_shops', xtraShop({ shopId: 3999 })),
    ),
  },
  {
    name: '082-xtra-click-shop-inactive',
    request: xtraClick(),
    seed: seedAll(withOffer(), ({ insert }) =>
      insert('involve_shops', xtraShop({ active: false })),
    ),
  },
  {
    name: '083-xtra-click-shop-period-has-ended',
    request: xtraClick(),
    seed: seedAll(withOffer(), ({ insert, now }) =>
      insert('involve_shops', xtraShop({ periodEnd: minutes(now, -24 * 60) })),
    ),
  },
  {
    name: '084-xtra-click-shop-of-another-offer',
    request: xtraClick(),
    seed: seedAll(withOffer(), ({ insert }) =>
      insert('involve_shops', xtraShop({ offerId: idAt(1_700_200_999) })),
    ),
  },
  {
    name: '085-xtra-click-untrusted-shop-link',
    request: xtraClick(),
    seed: seedAll(withOffer(), ({ insert }) =>
      insert(
        'involve_shops',
        xtraShop({ trackingLink: 'https://evil.example.test/xtra' }),
      ),
    ),
  },
  {
    name: '086-xtra-click-analytics-down-still-answers',
    request: xtraClick(),
    analyticsDown: true,
    seed: seedAll(withOffer(), ({ insert }) =>
      insert('involve_shops', xtraShop()),
    ),
  },
  {
    name: '087-xtra-click-store-refused',
    request: xtraClick(),
    seed: seedAll(
      withOffer(),
      ({ insert }) => insert('involve_shops', xtraShop()),
      refuseWrites('deeplinks', `NEW.source = 'involve_xtra_click'`),
    ),
    after: allowWrites('deeplinks'),
  },
  {
    name: '088-manual-click-receipt-written',
    request: manualClick(),
    seed: ({ insert }) => insert('offers', manualOffer()),
  },
  {
    name: '089-manual-click-two-step-flow-keeps-the-receipt-for-the-confirm-window',
    request: manualClick(),
    seed: ({ insert }) =>
      insert('offers', manualOffer({ flow_type: 'two_step' })),
  },
  {
    name: '090-manual-click-cap-comes-from-the-fee-rate',
    request: manualClick(),
    seed: seedAll(
      ({ insert }) => {
        const { max_cap: _omitted, ...row } = manualOffer();
        return insert('offers', row);
      },
      ({ insert }) => insert('feerates', { _id: FEE_RATE, max_cap: 800 }),
    ),
  },
  {
    name: '091-manual-click-offer-missing',
    request: manualClick(),
  },
  {
    name: '092-manual-click-offer-of-another-source',
    request: manualClick(),
    seed: ({ insert }) =>
      insert(
        'offers',
        manualOffer({ source: 'involve', offer_id: MANUAL_OFFER_ID }),
      ),
  },
  {
    name: '093-manual-click-offer-pending',
    request: manualClick(),
    seed: ({ insert }) =>
      insert('offers', manualOffer({ status: 'pending_review' })),
  },
  {
    name: '094-manual-click-offer-switched-off',
    request: manualClick(),
    seed: ({ insert }) => insert('offers', manualOffer({ disabled: true })),
  },
  {
    name: '095-manual-click-offer-cashback-forbidden',
    request: manualClick(),
    seed: ({ insert }) =>
      insert('offers', manualOffer({ cashback_allowed: false })),
  },
  {
    name: '096-manual-click-without-provider-ids',
    request: manualClick(),
    seed: ({ insert }) =>
      insert(
        'offers',
        manualOffer({
          provider_offer_id: undefined,
          provider_merchant_id: undefined,
        }),
      ),
  },
  {
    name: '097-manual-click-accesstrade-link',
    request: manualClick(),
    seed: ({ insert }) =>
      insert(
        'offers',
        manualOffer({ tracking_link: 'https://atth.me/aff-9001' }),
      ),
  },
  {
    name: '098-manual-click-wrapped-programme-forbids-cashback',
    request: manualClick(),
    seed: seedAll(
      ({ insert }) => insert('offers', manualOffer()),
      withOffer({ cashback_allowed: false }),
    ),
  },
  {
    name: '099-manual-click-policy-incomplete-no-cap',
    request: manualClick(),
    seed: ({ insert }) => {
      const { max_cap: _omitted, ...row } = manualOffer();
      return insert('offers', row);
    },
  },
  {
    name: '100-manual-click-policy-incomplete-bad-currency',
    request: manualClick(),
    seed: ({ insert }) => insert('offers', manualOffer({ currency: 'X' })),
  },
  {
    name: '101-manual-click-policy-incomplete-no-version',
    request: manualClick(),
    seed: ({ insert }) => {
      const { updatedAt: _omitted, ...row } = manualOffer();
      return insert('offers', row);
    },
  },
  {
    name: '102-manual-click-receipt-refused',
    request: manualClick(),
    seed: seedAll(
      ({ insert }) => insert('offers', manualOffer()),
      refuseWrites(
        'gogosense_activation_events',
        `NEW.source = 'shop_detail_manual'`,
      ),
    ),
    after: allowWrites('gogosense_activation_events'),
  },
  {
    name: '103-manual-click-retention-index-unavailable',
    request: manualClick(),
    seed: seedAll(
      ({ insert }) => insert('offers', manualOffer()),
      async (seeds) => {
        seeds.setRetentionIndexError(
          new Error('manual activation retention index conflict'),
        );
      },
    ),
    after: async (seeds) => {
      seeds.setRetentionIndexError(null);
    },
  },
  {
    name: '104-create-affiliate-ai-new-mint',
    request: createAffiliateAi(),
    seed: aiMemberAndOffer(),
    involve: {
      authenticate: [authenticateOk(1)],
      generate: [generateOk('https://invol.co/mint-104')],
    },
  },
  {
    name: '105-create-affiliate-ai-user-missing',
    request: createAffiliateAi({}, 'nobody@example.test'),
    seed: withOffer(),
  },
  {
    name: '106-create-affiliate-ai-cache-hit',
    request: createAffiliateAi(),
    seed: seedAll(
      aiMemberAndOffer(),
      withRows('deeplinks', () => [cacheRowFor({}, AI_MEMBER)]),
    ),
  },
  {
    name: '107-create-affiliate-ai-flagged-card-is-refused',
    request: createAffiliateAi(),
    seed: aiMemberAndOffer({ cashback_allowed: false }),
  },
  {
    name: '108-create-affiliate-destination-index-unavailable',
    request: createAffiliate(),
    warm: true,
    seed: seedAll(
      memberAndOffer(),
      dropDestinationIndex,
      withRows('deeplinks', () =>
        [1, 2].map((n) =>
          cacheRowFor({
            _id: idAt(1_700_200_300 + n),
            user_id: OTHER_MEMBER,
            deeplink: `https://invol.co/duplicate-${n}`,
          }),
        ),
      ),
    ),
    after: restoreDestinationIndex,
  },
];

const hexOf = (val: unknown): string =>
  val instanceof Types.ObjectId ? val.toHexString() : String(val);

const isoOrNull = (val: unknown): string | null => {
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'string') return val;
  return null;
};

const stripVolatileBody = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(stripVolatileBody);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === '__v') continue;
      out[k] = stripVolatileBody(v);
    }
    return out;
  }
  return value;
};

describePostgres(
  'involve mint, xtra-click, manual-click and affiliate-AI routes, recorded on PostgreSQL 19 (#6424)',
  () => {
    jest.setTimeout(180_000);

    const savedAdapter = axios.defaults.adapter;
    const savedEnv = new Map<string, string | undefined>();
    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let app: INestApplication;
    let hasDestinationIndex = true;
    let retentionIndexError: Error | null = null;
    const caller: Record<string, unknown> = { sub: MEMBER.toHexString() };
    const replayed = new Set<string>();

    beforeAll(async () => {
      for (const [key, value] of [
        ['INVOLVE_SECRET', undefined],
        ['INVOLVE_TRACKING_HOSTS', undefined],
      ] as const) {
        savedEnv.set(key, process.env[key]);
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      axios.defaults.adapter = involveTransport as never;
      server = await startTestPostgres();
      schema = await server.createSchema('involvemint');
      pool = server.newPool(4);
      await applyAllMigrations(pool, schema);

      const storageIndex: InvolveStorageIndexPort = {
        ensureManualProviderIdentityIndex: async () => undefined,
        ensureManualActivationRetentionIndex: async () => {
          if (retentionIndexError) throw retentionIndexError;
        },
        ensureMintReservationRetentionIndex: async () => undefined,
        ensureStuckReservationSweepIndex: async () => undefined,
        ensureDestinationIdentityIndex: async () => {
          if (hasDestinationIndex) return 'ready';
          const dup = await pool.query(
            `SELECT 1 FROM "${schema}".deeplinks
             WHERE destination_hash IS NOT NULL AND source IS NOT NULL
             GROUP BY source, user_id, offer_id, merchant_id, destination_hash
             HAVING COUNT(*) > 1
             LIMIT 1`,
          );
          if (dup.rows.length > 0) return 'duplicates';
          return 'ready';
        },
        hasDestinationIdentityIndex: async () => hasDestinationIndex,
      };

      const letIn: CanActivate = {
        canActivate: (context: ExecutionContext) => {
          context.switchToHttp().getRequest().user = { ...caller };
          return true;
        },
      };

      const builder = Test.createTestingModule({
        controllers: [InvolveController],
        providers: [
          InvolveService,
          InvolveMintQuotaService,
          { provide: CACHE_MANAGER, useValue: cacheStandIn },
          { provide: CategoryIntegrityService, useValue: {} },
          { provide: InvolveStorageIndexPort, useValue: storageIndex },
          {
            provide: InvolveReadPort,
            useValue: new PostgresInvolveReadAdapter(pool, schema),
          },
          {
            provide: UserReadPort,
            useValue: new PostgresUserReadAdapter(pool, schema),
          },
          {
            provide: InvolveClickWritePort,
            useValue: new PostgresInvolveClickWriteAdapter(pool, schema),
          },
          {
            provide: AffiliateCataloguePort,
            useValue: new PostgresAffiliateCatalogueAdapter(pool, schema),
          },
          {
            provide: InvolveMintReservationPort,
            useValue: new PostgresInvolveMintReservationAdapter(pool, schema),
          },
          {
            provide: InvolveCatalogueSyncPort,
            useValue: new PostgresInvolveCatalogueSyncAdapter(pool, schema),
          },
          {
            provide: InvolveTrackingLivenessPort,
            useValue: new PostgresInvolveTrackingLivenessAdapter(pool, schema),
          },
          {
            provide: InvolveMintQuotaPort,
            useValue: new PostgresInvolveMintQuotaAdapter(pool, schema),
          },
          { provide: OpsAlertService, useValue: opsAlertStandIn },
          { provide: AdminActivityService, useValue: activityStandIn },
          { provide: AnalyticsService, useValue: analyticsStandIn },
          { provide: TrackingTapService, useValue: trackingTapStandIn },
          { provide: ConversionIngestService, useValue: {} },
        ],
      });
      for (const guard of [
        FirebaseAuthGuard,
        TermsAcceptanceGuard,
        RateLimitGuard,
        ApiKeyGuard,
        AuthAdminGuard,
        RolesGuard,
      ]) {
        builder.overrideGuard(guard).useValue(letIn);
      }
      app = (await builder.compile()).createNestApplication({ logger: false });
      app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
      app.useGlobalFilters(new SanitisedExceptionFilter());
      await app.init();

      jest.useFakeTimers({
        now: BASE_NOW,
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
      axios.defaults.adapter = savedAdapter;
      for (const [key, value] of savedEnv) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await app?.close();
      await server?.stop();
      const files = readdirSync(RECORDED_DIR)
        .filter((f) => f.endsWith('.json'))
        .map((f) => f.replace(/\.json$/, ''))
        .sort();
      const missing = files.filter((f) => !replayed.has(f));
      expect(missing).toEqual([]);
    });

    function resetGenerators(): void {
      const objectId = Types.ObjectId as unknown as {
        PROCESS_UNIQUE: Uint8Array;
        index: number;
      };
      objectId.PROCESS_UNIQUE = new Uint8Array([1, 2, 3, 4, 5]);
      objectId.index = 0;
      (globalThis as unknown as Record<string, number>).__involveMintPgUuid = 0;
      (
        globalThis as unknown as {
          __involveMintPgNextOidBytes?: () => Buffer;
        }
      ).__involveMintPgNextOidBytes = () =>
        Buffer.from(new Types.ObjectId().toHexString(), 'hex');
    }

    async function clearTables(): Promise<void> {
      await pool.query(
        `TRUNCATE "${schema}".users, "${schema}".offers, "${schema}".deeplinks, "${schema}".affiliate_mint_reservations, "${schema}".fee_rates, "${schema}".involve_shops, "${schema}".gogosense_activation_events CASCADE`,
      );
    }

    async function insertRows(collection: string, rows: Row[]): Promise<void> {
      for (const row of rows) {
        if (collection === 'users') {
          await pool.query(
            `INSERT INTO "${schema}".users (id, id_firebase, username, email)
             VALUES ($1, $2, $3, $4)`,
            [hexOf(row._id), row.id_firebase, row.username, row.email],
          );
          continue;
        }
        if (collection === 'offers') {
          await pool.query(
            `INSERT INTO "${schema}".offers (
              id, source, offer_id, merchant_id, offer_name, offer_name_display,
              status, disabled, partner_availability, cashback_allowed,
              preview_url, tracking_link, consecutive_mint_failures,
              partner_hidden_reason, partner_hidden_at, partner_hidden_by_type,
              partner_hidden_by_id, partner_hidden_by_label, partner_hidden_was_live,
              partner_last_synced_at, tracking_liveness_skip_auto_hide,
              mint_circuit_last_failure_at, mint_circuit_updated_at,
              provider_offer_id, provider_merchant_id,
              tracking_days, confirm_days, max_cap, currency, flow_type,
              merchant_domains, countries_iso, updated_at
            ) VALUES (
              $1, $2, $3::bigint, $4::bigint, $5, $6,
              $7, $8, $9, $10,
              $11, $12, $13::integer,
              $14, $15::timestamptz, $16,
              $17, $18, $19,
              $20::timestamptz, $21,
              $22::timestamptz, $23::timestamptz,
              $24::bigint, $25::bigint,
              $26::numeric, $27::numeric, $28::numeric, $29, $30,
              $31::text[], $32::jsonb, $33::timestamptz
            )`,
            [
              hexOf(row._id),
              row.source ?? null,
              String(row.offer_id),
              row.merchant_id === undefined ? null : String(row.merchant_id),
              row.offer_name ?? null,
              row.offer_name_display ?? null,
              row.status ?? 'approved',
              row.disabled ?? false,
              row.partner_availability ?? null,
              row.cashback_allowed ?? null,
              row.preview_url ?? null,
              row.tracking_link ?? null,
              row.consecutive_mint_failures ?? null,
              row.partner_hidden_reason ?? null,
              isoOrNull(row.partner_hidden_at),
              row.partner_hidden_by_type ?? null,
              row.partner_hidden_by_id ?? null,
              row.partner_hidden_by_label ?? null,
              row.partner_hidden_was_live ?? null,
              isoOrNull(row.partner_last_synced_at),
              row.tracking_liveness_skip_auto_hide ?? null,
              isoOrNull(row.mint_circuit_last_failure_at),
              isoOrNull(row.mint_circuit_updated_at),
              row.provider_offer_id === undefined
                ? null
                : String(row.provider_offer_id),
              row.provider_merchant_id === undefined
                ? null
                : String(row.provider_merchant_id),
              row.tracking_days ?? null,
              row.confirm_days ?? null,
              row.max_cap ?? null,
              row.currency ?? null,
              row.flow_type ?? null,
              (row.merchant_domains as string[] | undefined) ?? null,
              row.countries_iso !== undefined
                ? JSON.stringify(row.countries_iso)
                : null,
              isoOrNull(row.updatedAt),
            ],
          );
          continue;
        }
        if (collection === 'deeplinks') {
          const clicks = (row.click_date as Date[] | undefined) ?? [];
          await pool.query(
            `INSERT INTO "${schema}".deeplinks (
              id, user_id, user_id_kind, offer_id, offer_id_kind, merchant_id,
              source, source_kind, deeplink, destination_url, destination_url_kind,
              destination_hash, destination_hash_kind, click_date, click_date_kind,
              created_at, updated_at
            ) VALUES (
              $1, $2, 'objectid', $3::bigint, 'number', $4::bigint,
              $5, $6, $7, $8, $9,
              $10, $11, $12::timestamptz[], 'array',
              $13::timestamptz, $14::timestamptz
            )`,
            [
              hexOf(row._id),
              hexOf(row.user_id),
              String(row.offer_id),
              String(row.merchant_id),
              (row.source as string | undefined) ?? null,
              row.source !== undefined ? 'string' : null,
              (row.deeplink as string | undefined) ?? null,
              (row.destination_url as string | undefined) ?? null,
              row.destination_url !== undefined ? 'string' : null,
              (row.destination_hash as string | undefined) ?? null,
              row.destination_hash !== undefined ? 'string' : null,
              clicks.map((d) => d.toISOString()),
              isoOrNull(row.createdAt),
              isoOrNull(row.updatedAt),
            ],
          );
          continue;
        }
        if (collection === 'affiliate_mint_reservations') {
          await pool.query(
            `INSERT INTO "${schema}".affiliate_mint_reservations (
              id,
              source, source_kind,
              user_id, user_id_kind,
              offer_id, offer_id_kind,
              merchant_id, merchant_id_kind,
              destination_hash, destination_hash_kind,
              destination_url, destination_url_kind,
              status, owner_token, attempt_token,
              lease_expires_at, lease_expires_at_kind,
              tracked_deeplink, tracked_deeplink_kind,
              provider_started_at, provider_started_at_kind,
              provider_succeeded_at, provider_rejected_at,
              provider_status_code, provider_status_code_kind,
              failure_code, committed_at, expires_at,
              created_at, updated_at
            ) VALUES (
              $1,
              $2, $3,
              $4, $5,
              $6::bigint, $7,
              $8::bigint, $9,
              $10, $11,
              $12, $13,
              $14, $15, $16,
              $17::timestamptz, $18,
              $19, $20,
              $21::timestamptz, $22,
              $23::timestamptz, $24::timestamptz,
              $25::integer, $26,
              $27, $28::timestamptz, $29::timestamptz,
              $30::timestamptz, $31::timestamptz
            )`,
            [
              String(row._id),
              row.source == null ? null : String(row.source),
              row.source == null ? null : 'value',
              row.user_id == null ? null : hexOf(row.user_id),
              row.user_id == null ? null : 'value',
              row.offer_id == null ? null : String(row.offer_id),
              row.offer_id == null ? null : 'value',
              row.merchant_id == null ? null : String(row.merchant_id),
              row.merchant_id == null ? null : 'value',
              row.destination_hash == null
                ? null
                : String(row.destination_hash),
              row.destination_hash == null ? null : 'value',
              row.destination_url == null ? null : String(row.destination_url),
              row.destination_url == null ? null : 'value',
              String(row.status),
              String(row.owner_token),
              String(row.attempt_token),
              isoOrNull(row.lease_expires_at),
              row.lease_expires_at == null ? null : 'value',
              (row.tracked_deeplink as string | undefined) ?? null,
              row.tracked_deeplink == null ? null : 'value',
              isoOrNull(row.provider_started_at),
              row.provider_started_at == null ? null : 'value',
              isoOrNull(row.provider_succeeded_at),
              isoOrNull(row.provider_rejected_at),
              row.provider_status_code ?? null,
              row.provider_status_code == null ? null : 'value',
              (row.failure_code as string | undefined) ?? null,
              isoOrNull(row.committed_at),
              isoOrNull(row.expires_at),
              isoOrNull(row.created_at),
              isoOrNull(row.updated_at),
            ],
          );
          continue;
        }
        if (collection === 'involve_shops') {
          await pool.query(
            `INSERT INTO "${schema}".involve_shops (
              id, source, shop_id, shop_id_kind, marketplace, shop_name,
              shop_link, country,
              cashback_rate, cashback_rate_kind,
              offer_id, offer_id_kind,
              tracking_link,
              period_end, period_end_kind,
              active, active_kind
            ) VALUES (
              $1, $2, $3, $4, $5, $6,
              $7, $8,
              $9::numeric, $10,
              $11, $12,
              $13,
              $14::timestamptz, $15,
              $16, $17
            )`,
            [
              hexOf(row._id),
              row.source,
              String(row.shopId),
              typeof row.shopId === 'number' ? 'number' : 'string',
              row.marketplace,
              row.shopName,
              row.shopLink,
              row.country,
              row.cashbackRate,
              row.cashbackRate == null ? null : 'number',
              row.offerId == null ? null : hexOf(row.offerId),
              row.offerId == null ? null : 'objectid',
              row.trackingLink,
              isoOrNull(row.periodEnd),
              row.periodEnd === undefined
                ? null
                : row.periodEnd === null
                  ? 'null'
                  : 'instant',
              row.active,
              row.active == null ? null : 'bool',
            ],
          );
          continue;
        }
        if (collection === 'feerates') {
          await pool.query(
            `INSERT INTO "${schema}".fee_rates (
              id, system, system_stored, system_kind,
              max_cap, max_cap_stored, max_cap_kind
            ) VALUES ($1, $2::numeric, TRUE, $3, $4::numeric, TRUE, $5)`,
            [
              hexOf(row._id),
              row.system ?? null,
              row.system == null ? 'null' : 'number',
              row.max_cap ?? null,
              row.max_cap == null ? 'null' : 'number',
            ],
          );
          continue;
        }
        throw new Error(`Unsupported seed collection: ${collection}`);
      }
    }

    function applyEnv(env: Record<string, string | undefined>): () => void {
      const saved = new Map<string, string | undefined>();
      for (const [key, value] of Object.entries(env)) {
        saved.set(key, process.env[key]);
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      return () => {
        for (const [key, value] of saved) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      };
    }

    async function step(scenario: Scenario): Promise<void> {
      replayed.add(scenario.name);
      const stepNow = clockOf(scenario.name);
      jest.setSystemTime(stepNow);
      resetGenerators();
      if (!scenario.chain) {
        await clearTables();
        cacheStore.clear();
      }
      outbound.length = 0;
      unscripted.length = 0;
      cacheCalls.length = 0;
      collaboratorCalls.length = 0;
      for (const key of Object.keys(scripts)) delete scripts[key];
      scripts['/authenticate'] = [...(scenario.involve?.authenticate ?? [])];
      scripts['/deeplink/generate'] = [...(scenario.involve?.generate ?? [])];
      scripts['/offers/all'] = [...(scenario.involve?.offers ?? [])];
      if (scenario.warm) {
        cacheStore.set('access_token_involve', 'recorded-token-0');
      }
      const who = scenario.caller ?? MEMBER;
      caller.sub = typeof who === 'string' ? who : who.toHexString();
      analyticsDown = scenario.analyticsDown === true;
      const restoreEnv = applyEnv({
        INVOLVE_SECRET: 'recorded-involve-secret',
        ...scenario.env,
      });

      const seeds: Seeds = {
        now: stepNow,
        insert: (collection, ...rows) => insertRows(collection, rows),
        refuseWrites: async (table, pgPredicate) => {
          const fnName = `${schema}_refuse_${table}_write`;
          await pool.query(`
            CREATE OR REPLACE FUNCTION "${schema}".${fnName}() RETURNS trigger AS $$
            BEGIN
              IF ${pgPredicate} THEN
                RAISE EXCEPTION 'Document failed validation' USING ERRCODE = '23514';
              END IF;
              RETURN NEW;
            END;
            $$ LANGUAGE plpgsql;
            DROP TRIGGER IF EXISTS refuse_write_trigger ON "${schema}".${table};
            CREATE TRIGGER refuse_write_trigger
              BEFORE INSERT OR UPDATE ON "${schema}".${table}
              FOR EACH ROW EXECUTE FUNCTION "${schema}".${fnName}();
          `);
        },
        allowWrites: async (table) => {
          await pool.query(
            `DROP TRIGGER IF EXISTS refuse_write_trigger ON "${schema}".${table}`,
          );
        },
        dropDestinationIndex: async () => {
          hasDestinationIndex = false;
          await pool.query(
            `DROP INDEX IF EXISTS "${schema}".affiliate_destination_identity_unique_v1`,
          );
        },
        restoreDestinationIndex: async () => {
          await pool.query(`TRUNCATE "${schema}".deeplinks CASCADE`);
          await pool.query(
            `CREATE UNIQUE INDEX IF NOT EXISTS affiliate_destination_identity_unique_v1
             ON "${schema}".deeplinks (source, user_id, offer_id, merchant_id, destination_hash)
             NULLS NOT DISTINCT
             WHERE destination_hash IS NOT NULL AND source IS NOT NULL`,
          );
          hasDestinationIndex = true;
        },
        setRetentionIndexError: (error) => {
          retentionIndexError = error;
        },
      };

      try {
        await scenario.seed?.(seeds);
        const recorded = JSON.parse(
          readFileSync(
            path.join(RECORDED_DIR, `${scenario.name}.json`),
            'utf8',
          ),
        ) as {
          request: RecordedRequest;
          response: { status: number; body: unknown };
          effects: {
            outbound: Wire[];
            cache: unknown[];
            collaborators: Call[];
          };
        };

        expect(scenario.request).toEqual(recorded.request);
        const httpReq = request(app.getHttpServer()).post(
          scenario.request.path,
        );
        for (const [k, v] of Object.entries(scenario.request.headers)) {
          httpReq.set(k, v);
        }
        const res = await httpReq.send(scenario.request.body as object);

        expect(res.status).toBe(recorded.response.status);
        expect(stripVolatileBody(res.body)).toEqual(
          stripVolatileBody(recorded.response.body),
        );
        expect(unscripted).toEqual([]);
        expect(outbound).toEqual(recorded.effects.outbound);
        expect(cacheCalls).toEqual(recorded.effects.cache);
        const normalizeStoreErrors = (calls: Call[]): Call[] =>
          calls.map((c) => {
            if (
              c.service === 'tracking-tap' &&
              c.error &&
              typeof c.error === 'object'
            ) {
              const err = c.error as { name?: string; message?: string };
              if (
                err.message?.startsWith(
                  'a statement on the test database failed: 23514',
                ) ||
                err.message?.includes('Document failed validation')
              ) {
                return {
                  ...c,
                  error: { name: 'store-refused', message: 'store-refused' },
                };
              }
            }
            return c;
          });
        expect(
          normalizeStoreErrors(
            JSON.parse(JSON.stringify(collaboratorCalls)) as Call[],
          ),
        ).toEqual(normalizeStoreErrors(recorded.effects.collaborators));
      } finally {
        restoreEnv();
        await scenario.after?.(seeds);
      }
    }

    it.each(SCENARIOS.map((scenario) => [scenario.name, scenario] as const))(
      '%s',
      (_name, scenario) => step(scenario),
    );
  },
);
