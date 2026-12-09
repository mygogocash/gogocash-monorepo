import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { HttpException } from '@nestjs/common';
import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { PostgresAffiliateCatalogueAdapter } from 'src/affiliate/affiliate-catalogue.postgres.adapter';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { CategoryIntegrityService } from 'src/policy/category-integrity.service';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { PostgresUserReadAdapter } from 'src/user/user-read.postgres.adapter';

import { PostgresInvolveCatalogueSyncAdapter } from './involve-catalogue-sync.postgres.adapter';
import { PostgresInvolveClickWriteAdapter } from './involve-click-write.postgres.adapter';
import { INVOLVE_GENERAL_DESTINATION_SENTINEL } from './involve-general-destination';
import { PostgresInvolveMintReservationAdapter } from './involve-mint-reservation.postgres.adapter';
import { PostgresInvolveReadAdapter } from './involve-read.postgres.adapter';
import { InvolveStorageIndexPort } from './involve-storage-index.port';
import { PostgresInvolveTrackingLivenessAdapter } from './involve-tracking-liveness.postgres.adapter';
import { InvolveService } from './involve.service';

externalPostgresConfigured();

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[involve-click-write recorded postgres spec] skipped: ${skipReason}`,
  );
}

(globalThis as unknown as Record<string, number>).__involveClickWritePgUuid = 0;
jest.mock('node:crypto', () => ({
  ...jest.requireActual<typeof import('node:crypto')>('node:crypto'),
  randomUUID: () => {
    const slot = globalThis as unknown as Record<string, number>;
    slot.__involveClickWritePgUuid = (slot.__involveClickWritePgUuid ?? 0) + 1;
    return `00000000-0000-4000-8000-${String(slot.__involveClickWritePgUuid).padStart(12, '0')}`;
  },
}));
jest.mock('crypto', () => ({
  ...jest.requireActual<typeof import('crypto')>('crypto'),
  randomUUID: () => {
    const slot = globalThis as unknown as Record<string, number>;
    slot.__involveClickWritePgUuid = (slot.__involveClickWritePgUuid ?? 0) + 1;
    return `00000000-0000-4000-8000-${String(slot.__involveClickWritePgUuid).padStart(12, '0')}`;
  },
}));

const RECORDED_DIR = path.join(
  __dirname,
  '../test-support/recorded/involve-click-write',
);

type Row = Record<string, unknown>;

const oid = (group: string, n: number): Types.ObjectId =>
  new Types.ObjectId(`0f${group}${n.toString(16).padStart(20, '0')}`);

const BASE_NOW = new Date('2026-11-19T05:00:00.000Z');
const STEP_MS = 10 * 60_000;
const clockOf = (name: string): Date => {
  const [, number, letter] = /^(\d+)([a-z]?)/.exec(name) ?? [];
  const extra = letter ? (letter.charCodeAt(0) - 96) * 2 : 0;
  return new Date(
    BASE_NOW.getTime() + Number(number) * STEP_MS + extra * 60_000,
  );
};

const MEMBER = oid('a1', 1);
const OTHER_MEMBER = oid('a1', 2);
const AI_MEMBER = oid('a1', 3);
const AI_EMAIL = 'ai.member@example.test';
const CARD = oid('b1', 1);
const OTHER_CARD = oid('b1', 2);
const MANUAL_CARD = oid('b1', 9);
const MISSING_CARD = oid('b1', 99);
const OFFER = 7001;
const MERCHANT = 8001;
const MANUAL_OFFER = 9001;
const SHOP = 3001;
const XTRA_LINK = 'https://invol.co/xtra-3001';
const TARGET = 'https://shop.example.test/p/1';
const OTHER_TARGET = 'https://shop.example.test/p/2';
const STAMP = new Date('2026-11-18T05:00:00.000Z');
const TRACKED = 'https://invol.co/minted-7001';

const sha256 = (text: string): string =>
  createHash('sha256').update(text, 'utf8').digest('hex');
const hashOf = (destination: string): string =>
  sha256(destination ? destination : INVOLVE_GENERAL_DESTINATION_SENTINEL);
const reservationIdOf = (user: Types.ObjectId, destination: string): string =>
  sha256(
    ['involve', user.toHexString(), OFFER, MERCHANT, hashOf(destination)].join(
      ':',
    ),
  );

function stored(fields: Row): Row {
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined),
  );
}

const member = (
  id: Types.ObjectId,
  name: string,
  email = `${name}@example.test`,
): Row => ({
  _id: id,
  id_firebase: `recorded-${name}`,
  username: name,
  name,
  email,
});

const card = (fields: Row = {}): Row =>
  stored({
    _id: CARD,
    source: 'involve',
    offer_id: OFFER,
    merchant_id: MERCHANT,
    offer_name: 'Recorded Shop',
    offer_name_display: 'Recorded Shop',
    status: 'approved',
    disabled: false,
    partner_availability: 'available',
    cashback_allowed: true,
    preview_url: 'https://shop.example.test/',
    tracking_link: 'https://invol.co/rec-7001',
    ...fields,
  });

const otherCard = (fields: Row = {}): Row =>
  card({
    _id: OTHER_CARD,
    offer_id: OFFER + 1,
    merchant_id: MERCHANT + 1,
    offer_name: 'Another Shop',
    offer_name_display: 'Another Shop',
    preview_url: 'https://other.example.test/',
    tracking_link: 'https://invol.co/rec-7002',
    consecutive_mint_failures: 9,
    ...fields,
  });

const exactRow = (n: number, target: string, fields: Row = {}): Row =>
  stored({
    _id: oid('d1', n),
    offer_id: OFFER,
    merchant_id: MERCHANT,
    user_id: MEMBER,
    deeplink: `https://invol.co/cached-w${n}`,
    click_date: [STAMP],
    source: 'involve',
    destination_url: target,
    destination_hash: hashOf(target),
    createdAt: STAMP,
    updatedAt: STAMP,
    ...fields,
  });

const legacyRow = (n: number, fields: Row = {}): Row =>
  stored({
    _id: oid('d2', n),
    offer_id: OFFER,
    merchant_id: MERCHANT,
    user_id: MEMBER,
    deeplink: `https://invol.co/legacy-w${n}`,
    click_date: [STAMP],
    source: 'involve',
    destination_url: '',
    createdAt: STAMP,
    updatedAt: STAMP,
    ...fields,
  });

const xtraShop = (): Row => ({
  _id: oid('e1', 1),
  source: 'involve_shopeextra',
  shopId: SHOP,
  marketplace: 'shopee',
  shopName: 'Recorded Xtra Shop',
  shopLink: 'https://shop.example.test/xtra',
  country: 'TH',
  cashbackRate: 0.015,
  offerId: CARD,
  trackingLink: XTRA_LINK,
  active: true,
});

const xtraClickRow = (n: number, fields: Row = {}): Row =>
  stored({
    _id: oid('d3', n),
    source: 'involve_xtra_click',
    user_id: MEMBER,
    offer_id: OFFER,
    merchant_id: MERCHANT,
    deeplink: `https://invol.co/xtra-earlier-${n}`,
    click_date: [STAMP],
    createdAt: STAMP,
    updatedAt: STAMP,
    ...fields,
  });

const minutesBefore = (from: Date, n: number): Date =>
  new Date(from.getTime() - n * 60_000);

const reservation = (
  status: string,
  now: Date,
  destination: string,
  fields: Row = {},
): Row => ({
  _id: reservationIdOf(MEMBER, destination),
  source: 'involve',
  user_id: MEMBER,
  offer_id: OFFER,
  merchant_id: MERCHANT,
  destination_hash: hashOf(destination),
  destination_url: destination,
  status,
  owner_token: 'seeded-owner',
  attempt_token: 'seeded-attempt',
  lease_expires_at: minutesBefore(now, -2),
  created_at: minutesBefore(now, 60),
  updated_at: minutesBefore(now, 60),
  ...fields,
});

const request = (target = '') => ({
  offer_id: OFFER,
  merchant_id: MERCHANT,
  deeplink: target,
});

const INVOLVE_ENDPOINT = 'https://api.involve.asia/api';
type Reply = { status: number; data: unknown };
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
    {},
    response,
  );
}

type Call = { service: string; method: string; [key: string]: unknown };
const collaboratorCalls: Call[] = [];
const cacheStore = new Map<string, unknown>();

const cacheStandIn = {
  get: async (key: string) => {
    collaboratorCalls.push({ service: 'cache', method: 'get', key });
    return cacheStore.get(key);
  },
  set: async (key: string, value: unknown, ttl?: number) => {
    collaboratorCalls.push({ service: 'cache', method: 'set', key, ttl });
    cacheStore.set(key, value);
    return value;
  },
  del: async (key: string) => {
    collaboratorCalls.push({ service: 'cache', method: 'del', key });
    cacheStore.delete(key);
    return true;
  },
};

const activityStandIn = {
  append: async (input: unknown) => {
    collaboratorCalls.push({
      service: 'admin-activity',
      method: 'append',
      input,
    });
  },
};

const opsAlertStandIn = {
  dispatch: async (input: unknown) => {
    collaboratorCalls.push({ service: 'ops-alert', method: 'dispatch', input });
    return { status: 'skipped' };
  },
};

type Hooks = {
  onQuota?: () => Promise<void>;
  beforeIndexCheck?: () => Promise<void>;
  afterExactRead?: (call: number) => Promise<void>;
};

async function outcome(run: () => Promise<unknown>): Promise<Row> {
  try {
    const value = await run();
    return {
      ok: true,
      value: value === undefined ? null : value,
      json: JSON.stringify(value ?? null),
    };
  } catch (error) {
    if (error instanceof HttpException) {
      return {
        ok: false,
        name: error.constructor.name,
        status: error.getStatus(),
        response: error.getResponse(),
      };
    }
    const driver = error as {
      name?: string;
      code?: unknown;
      message?: string;
    };
    return {
      ok: false,
      name: driver.name,
      code: driver.code,
      message: driver.message,
    };
  }
}

type TapWrites = {
  recordExactTap: (...args: unknown[]) => Promise<void>;
  recordLegacyTap: (...args: unknown[]) => Promise<void>;
};
type CircuitWrites = {
  recordBrandMintCircuitFailure: (
    offerObjectId?: Types.ObjectId,
    options?: { hideCatalog?: boolean },
  ) => Promise<void>;
  recordBrandMintCircuitSuccess: (
    offerObjectId?: Types.ObjectId,
  ) => Promise<void>;
};

function hexOf(val: unknown): string {
  if (val instanceof Types.ObjectId) return val.toHexString();
  return String(val);
}

function isoOrNull(val: unknown): string | null {
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'string') return val;
  return null;
}

describePostgres(
  'InvolveService click writes, recorded parity on PostgreSQL 19 (#6424)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let on: InvolveService;
    const replayed = new Set<string>();
    const savedAdapter = axios.defaults.adapter;
    const savedEnv = new Map<string, string | undefined>();

    beforeAll(async () => {
      for (const [key, value] of [
        ['INVOLVE_SECRET', 'recorded-involve-secret'],
        ['INVOLVE_TRACKING_HOSTS', undefined],
        ['CATALOGUE_VISIBILITY_EMAILS_ENABLED', '1'],
      ] as const) {
        savedEnv.set(key, process.env[key]);
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      axios.defaults.adapter = involveTransport as never;
      server = await startTestPostgres();
      schema = await server.createSchema('involveclickwrite');
      pool = server.newPool(4);
      await applyAllMigrations(pool, schema);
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
      await server?.stop();
      const files = readdirSync(RECORDED_DIR)
        .filter((f) => f.endsWith('.json'))
        .map((f) => f.replace(/\.json$/, ''))
        .sort();
      const missing = files.filter((f) => !replayed.has(f));
      expect(missing).toEqual([]);
    });

    async function refuseWrites(
      table: 'deeplinks' | 'offers',
      pgRejectPredicate: string,
    ): Promise<void> {
      const fnName = `${schema}_refuse_${table}_write`;
      await pool.query(`
        CREATE OR REPLACE FUNCTION "${schema}".${fnName}() RETURNS trigger AS $$
        BEGIN
          IF ${pgRejectPredicate} THEN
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
    }

    async function allowWrites(): Promise<void> {
      await pool.query(
        `DROP TRIGGER IF EXISTS refuse_write_trigger ON "${schema}".deeplinks`,
      );
      await pool.query(
        `DROP TRIGGER IF EXISTS refuse_write_trigger ON "${schema}".offers`,
      );
    }

    async function insertDeeplink(row: Row): Promise<void> {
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
    }

    type Seed = Partial<
      Record<
        | 'users'
        | 'offers'
        | 'deeplinks'
        | 'reservations'
        | 'feeRates'
        | 'shops',
        Row[]
      >
    >;

    async function prepare(
      name: string,
      seed: Seed,
      options: { involve?: Record<string, Reply[]>; hooks?: Hooks } = {},
    ): Promise<void> {
      jest.setSystemTime(clockOf(name));
      (
        globalThis as unknown as Record<string, number>
      ).__involveClickWritePgUuid = 0;
      await allowWrites();
      await pool.query(
        `TRUNCATE "${schema}".users, "${schema}".offers, "${schema}".deeplinks, "${schema}".affiliate_mint_reservations, "${schema}".fee_rates, "${schema}".involve_shops, "${schema}".gogosense_activation_events CASCADE`,
      );

      for (const u of seed.users ?? []) {
        await pool.query(
          `INSERT INTO "${schema}".users (id, id_firebase, username, email)
           VALUES ($1, $2, $3, $4)`,
          [hexOf(u._id), u.id_firebase, u.username, u.email],
        );
      }

      for (const o of seed.offers ?? []) {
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
            tracking_days, confirm_days, currency, updated_at
          ) VALUES (
            $1, $2, $3::bigint, $4::bigint, $5, $6,
            $7, $8, $9, $10,
            $11, $12, $13::integer,
            $14, $15::timestamptz, $16,
            $17, $18, $19,
            $20::timestamptz, $21,
            $22::timestamptz, $23::timestamptz,
            $24::bigint, $25::bigint,
            $26::numeric, $27::numeric, $28, $29::timestamptz
          )`,
          [
            hexOf(o._id),
            o.source ?? 'involve',
            String(o.offer_id),
            o.merchant_id === undefined ? null : String(o.merchant_id),
            o.offer_name ?? null,
            o.offer_name_display ?? null,
            o.status ?? 'approved',
            o.disabled ?? false,
            o.partner_availability ?? null,
            o.cashback_allowed ?? null,
            o.preview_url ?? null,
            o.tracking_link ?? null,
            o.consecutive_mint_failures ?? null,
            o.partner_hidden_reason ?? null,
            isoOrNull(o.partner_hidden_at),
            o.partner_hidden_by_type ?? null,
            o.partner_hidden_by_id ?? null,
            o.partner_hidden_by_label ?? null,
            o.partner_hidden_was_live ?? null,
            isoOrNull(o.partner_last_synced_at),
            o.tracking_liveness_skip_auto_hide ?? null,
            isoOrNull(o.mint_circuit_last_failure_at),
            isoOrNull(o.mint_circuit_updated_at),
            o.provider_offer_id === undefined
              ? null
              : String(o.provider_offer_id),
            o.provider_merchant_id === undefined
              ? null
              : String(o.provider_merchant_id),
            o.tracking_days ?? null,
            o.confirm_days ?? null,
            o.currency ?? null,
            isoOrNull(o.updatedAt),
          ],
        );
      }

      for (const d of seed.deeplinks ?? []) {
        await insertDeeplink(d);
      }

      for (const r of seed.reservations ?? []) {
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
            provider_succeeded_at, committed_at, created_at, updated_at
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
            $23::timestamptz, $24::timestamptz, $25::timestamptz, $26::timestamptz
          )`,
          [
            String(r._id),
            r.source == null ? null : String(r.source),
            r.source == null ? null : 'value',
            r.user_id == null ? null : hexOf(r.user_id),
            r.user_id == null ? null : 'value',
            r.offer_id == null ? null : String(r.offer_id),
            r.offer_id == null ? null : 'value',
            r.merchant_id == null ? null : String(r.merchant_id),
            r.merchant_id == null ? null : 'value',
            r.destination_hash == null ? null : String(r.destination_hash),
            r.destination_hash == null ? null : 'value',
            r.destination_url == null ? null : String(r.destination_url),
            r.destination_url == null ? null : 'value',
            String(r.status),
            String(r.owner_token),
            String(r.attempt_token),
            isoOrNull(r.lease_expires_at),
            r.lease_expires_at == null ? null : 'value',
            (r.tracked_deeplink as string | undefined) ?? null,
            r.tracked_deeplink == null ? null : 'value',
            isoOrNull(r.provider_started_at),
            r.provider_started_at == null ? null : 'value',
            isoOrNull(r.provider_succeeded_at),
            isoOrNull(r.committed_at),
            isoOrNull(r.created_at),
            isoOrNull(r.updated_at),
          ],
        );
      }

      for (const f of seed.feeRates ?? []) {
        await pool.query(
          `INSERT INTO "${schema}".fee_rates (
            id, system, system_stored, system_kind,
            max_cap, max_cap_stored, max_cap_kind
          ) VALUES ($1, $2::numeric, TRUE, $3, $4::numeric, TRUE, $5)`,
          [
            hexOf(f._id),
            f.system,
            f.system == null ? 'null' : 'number',
            f.max_cap,
            f.max_cap == null ? 'null' : 'number',
          ],
        );
      }

      for (const s of seed.shops ?? []) {
        await pool.query(
          `INSERT INTO "${schema}".involve_shops (
            id, source, shop_id, shop_id_kind, marketplace, shop_name,
            shop_link, country,
            cashback_rate, cashback_rate_kind,
            offer_id, offer_id_kind,
            tracking_link,
            active, active_kind
          ) VALUES (
            $1, $2, $3, $4, $5, $6,
            $7, $8,
            $9::numeric, $10,
            $11, $12,
            $13,
            $14, $15
          )`,
          [
            hexOf(s._id),
            s.source,
            String(s.shopId),
            typeof s.shopId === 'number' ? 'number' : 'string',
            s.marketplace,
            s.shopName,
            s.shopLink,
            s.country,
            s.cashbackRate,
            s.cashbackRate == null ? null : 'number',
            s.offerId == null ? null : hexOf(s.offerId),
            s.offerId == null ? null : 'objectid',
            s.trackingLink,
            s.active,
            s.active == null ? null : 'bool',
          ],
        );
      }

      cacheStore.clear();
      cacheStore.set('access_token_involve', 'recorded-token-0');
      outbound.length = 0;
      unscripted.length = 0;
      collaboratorCalls.length = 0;
      for (const key of Object.keys(scripts)) delete scripts[key];
      for (const [sentPath, replies] of Object.entries(options.involve ?? {})) {
        scripts[sentPath] = [...replies];
      }
      on = await service(options.hooks);
    }

    async function service(hooks: Hooks = {}): Promise<InvolveService> {
      const storageIndex: InvolveStorageIndexPort = {
        ensureManualProviderIdentityIndex: async () => undefined,
        ensureManualActivationRetentionIndex: async () => undefined,
        ensureMintReservationRetentionIndex: async () => undefined,
        ensureStuckReservationSweepIndex: async () => undefined,
        ensureDestinationIdentityIndex: async () => undefined,
        hasDestinationIdentityIndex: async () => {
          await hooks.beforeIndexCheck?.();
          return true;
        },
      };
      const reads = new PostgresInvolveReadAdapter(pool, schema);
      if (hooks.afterExactRead) {
        const find = reads.findExactDestination.bind(reads);
        let call = 0;
        reads.findExactDestination = async (read) => {
          const found = await find(read);
          call += 1;
          await hooks.afterExactRead?.(call);
          return found;
        };
      }
      const quotaStandIn = {
        assertAllows: async (userId: string, merchantId: number) => {
          collaboratorCalls.push({
            service: 'mint-quota',
            method: 'assertAllows',
            userId,
            merchantId,
          });
          await hooks.onQuota?.();
        },
      };
      return new InvolveService(
        cacheStandIn as never,
        {} as CategoryIntegrityService,
        storageIndex,
        reads,
        new PostgresUserReadAdapter(pool, schema),
        new PostgresInvolveClickWriteAdapter(pool, schema),
        new PostgresAffiliateCatalogueAdapter(pool, schema),
        new PostgresInvolveMintReservationAdapter(pool, schema),
        new PostgresInvolveCatalogueSyncAdapter(pool, schema),
        new PostgresInvolveTrackingLivenessAdapter(pool, schema),
        opsAlertStandIn as never,
        quotaStandIn as never,
        activityStandIn as never,
      );
    }

    const normalizeOutput = (value: unknown): unknown => {
      if (Array.isArray(value)) {
        return value.map(normalizeOutput);
      }
      if (value !== null && typeof value === 'object') {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
          if (k === '__v') continue;
          if (k === 'json' && typeof v === 'string') {
            try {
              out[k] = normalizeOutput(JSON.parse(v));
              continue;
            } catch {
              // keep raw string if not JSON
            }
          }
          out[k] = normalizeOutput(v);
        }
        return out;
      }
      return value;
    };

    async function step(
      name: string,
      call: string,
      run: () => Promise<Row | Row[]>,
      start: () => Promise<unknown>,
      options: { normalizeActivationId?: boolean } = {},
    ): Promise<void> {
      replayed.add(name);
      try {
        await start();
        const recorded = JSON.parse(
          readFileSync(path.join(RECORDED_DIR, `${name}.json`), 'utf8'),
        ) as {
          call: string;
          output: Row | Row[];
          effects: { outbound: Wire[]; collaborators: Call[] };
        };
        expect(recorded.call).toBe(call);
        const actual = await run();
        if (options.normalizeActivationId) {
          const val = (actual as Row).value as {
            activationEventId?: string;
            deeplink?: string;
          };
          expect(val.activationEventId).toMatch(/^[0-9a-f]{24}$/);
          expect(val.deeplink).toBe(
            `https://invol.co/manual-9001?aff_sub=user_id%3A${MEMBER.toHexString()}&aff_sub2=${val.activationEventId}`,
          );
          expect((actual as Row).ok).toBe(true);
        } else {
          expect(normalizeOutput(JSON.parse(JSON.stringify(actual)))).toEqual(
            normalizeOutput(recorded.output),
          );
        }
        expect(unscripted).toEqual([]);
        expect(outbound).toEqual(recorded.effects.outbound);
        expect(JSON.parse(JSON.stringify(collaboratorCalls))).toEqual(
          recorded.effects.collaborators,
        );
      } finally {
        await allowWrites();
      }
    }

    const tapOf =
      (
        target: string,
        tap: 'recordExactTap' | 'recordLegacyTap',
        between?: () => Promise<void>,
      ) =>
      () =>
        outcome(async () => {
          const taps = jest.spyOn(on as unknown as TapWrites, tap);
          const served = await on.readCachedDestinationForUser(
            request(target),
            MEMBER.toHexString(),
          );
          if (!served) return null;
          await between?.();
          served.recordTap();
          await Promise.all(taps.mock.results.map((result) => result.value));
          return { deeplink: served.deeplink, taps: taps.mock.calls.length };
        });

    const mint = (target: string) => () =>
      outcome(() => on.createAffiliate(request(target), MEMBER.toHexString()));

    const circuitFailure =
      (id: Types.ObjectId | undefined, options?: { hideCatalog?: boolean }) =>
      () =>
        outcome(() =>
          (on as unknown as CircuitWrites).recordBrandMintCircuitFailure(
            id,
            options,
          ),
        );

    const circuitSuccess = (id: Types.ObjectId | undefined) => () =>
      outcome(() =>
        (on as unknown as CircuitWrites).recordBrandMintCircuitSuccess(id),
      );

    it('01-exact-tap-appends-to-the-served-row-alone', async () => {
      const name = '01-exact-tap-appends-to-the-served-row-alone';
      await step(
        name,
        'readCachedDestinationForUser:target, then recordTap',
        tapOf(TARGET, 'recordExactTap'),
        () =>
          prepare(name, {
            offers: [card()],
            deeplinks: [
              exactRow(1, TARGET),
              exactRow(11, TARGET, { user_id: OTHER_MEMBER }),
              exactRow(12, TARGET, { offer_id: OFFER + 1 }),
              exactRow(13, TARGET, { merchant_id: MERCHANT + 1 }),
              exactRow(14, OTHER_TARGET),
              exactRow(15, TARGET, { source: 'involve_xtra_click' }),
            ],
          }),
      );
    });

    it('02-exact-tap-refused-by-the-store-is-logged-not-thrown', async () => {
      const name = '02-exact-tap-refused-by-the-store-is-logged-not-thrown';
      await step(
        name,
        'readCachedDestinationForUser:target, then recordTap (store refuses)',
        tapOf(TARGET, 'recordExactTap'),
        async () => {
          await prepare(name, {
            offers: [card()],
            deeplinks: [exactRow(2, TARGET)],
          });
          await refuseWrites(
            'deeplinks',
            'COALESCE(array_length(NEW.click_date, 1), 0) >= 2',
          );
        },
      );
    });

    it('03-exact-tap-on-a-row-deleted-since-the-read-changes-nothing', async () => {
      const name =
        '03-exact-tap-on-a-row-deleted-since-the-read-changes-nothing';
      await step(
        name,
        'readCachedDestinationForUser:target, row deleted, then recordTap',
        tapOf(TARGET, 'recordExactTap', async () => {
          await pool.query(`DELETE FROM "${schema}".deeplinks WHERE id = $1`, [
            oid('d1', 3).toHexString(),
          ]);
        }),
        () =>
          prepare(name, {
            offers: [card()],
            deeplinks: [
              exactRow(3, TARGET),
              exactRow(31, TARGET, { user_id: OTHER_MEMBER }),
            ],
          }),
      );
    });

    it('04-legacy-tap-appends-to-the-served-row-alone', async () => {
      const name = '04-legacy-tap-appends-to-the-served-row-alone';
      await step(
        name,
        'readCachedDestinationForUser:general, then recordTap',
        tapOf('', 'recordLegacyTap'),
        () =>
          prepare(name, {
            offers: [card()],
            deeplinks: [
              legacyRow(4),
              legacyRow(41, { user_id: OTHER_MEMBER }),
              legacyRow(42, { offer_id: OFFER + 1 }),
            ],
          }),
      );
    });

    it('05-legacy-tap-skips-a-row-that-gained-a-hash-since-the-read', async () => {
      const name =
        '05-legacy-tap-skips-a-row-that-gained-a-hash-since-the-read';
      await step(
        name,
        'readCachedDestinationForUser:general, row gains a hash, then recordTap',
        tapOf('', 'recordLegacyTap', async () => {
          await pool.query(
            `UPDATE "${schema}".deeplinks SET destination_hash = $1, destination_hash_kind = 'string' WHERE id = $2`,
            [hashOf(''), oid('d2', 5).toHexString()],
          );
        }),
        () => prepare(name, { offers: [card()], deeplinks: [legacyRow(5)] }),
      );
    });

    it('06-legacy-tap-refused-by-the-store-is-logged-not-thrown', async () => {
      const name = '06-legacy-tap-refused-by-the-store-is-logged-not-thrown';
      await step(
        name,
        'readCachedDestinationForUser:general, then recordTap (store refuses)',
        tapOf('', 'recordLegacyTap'),
        async () => {
          await prepare(name, { offers: [card()], deeplinks: [legacyRow(6)] });
          await refuseWrites(
            'deeplinks',
            'COALESCE(array_length(NEW.click_date, 1), 0) >= 2',
          );
        },
      );
    });

    it('07-cache-hit-touch-finds-the-row-gone-and-answers-the-row-it-read', async () => {
      const name =
        '07-cache-hit-touch-finds-the-row-gone-and-answers-the-row-it-read';
      await step(
        name,
        'createAffiliate:target, row deleted before the touch',
        mint(TARGET),
        () =>
          prepare(
            name,
            {
              users: [member(MEMBER, 'member')],
              offers: [card()],
              deeplinks: [
                exactRow(7, TARGET),
                exactRow(71, TARGET, { user_id: OTHER_MEMBER }),
              ],
            },
            {
              hooks: {
                beforeIndexCheck: async () => {
                  await pool.query(
                    `DELETE FROM "${schema}".deeplinks WHERE id = $1`,
                    [oid('d1', 7).toHexString()],
                  );
                },
              },
            },
          ),
      );
    });

    it('08-finalize-touches-a-row-another-writer-cached-meanwhile', async () => {
      const name = '08-finalize-touches-a-row-another-writer-cached-meanwhile';
      const now = clockOf(name);
      await step(
        name,
        'createAffiliate:general, winner caches the row after the cache miss',
        mint(''),
        () =>
          prepare(
            name,
            {
              users: [member(MEMBER, 'member')],
              offers: [card()],
              reservations: [
                reservation('committed', now, '', {
                  tracked_deeplink: TRACKED,
                  provider_started_at: minutesBefore(now, 5),
                  provider_succeeded_at: minutesBefore(now, 4),
                  committed_at: minutesBefore(now, 3),
                }),
              ],
            },
            {
              hooks: {
                onQuota: async () => {
                  await insertDeeplink(exactRow(8, '', { deeplink: TRACKED }));
                },
              },
            },
          ),
      );
    });

    it('09-cache-insert-loses-the-race-and-serves-the-winners-row', async () => {
      const name = '09-cache-insert-loses-the-race-and-serves-the-winners-row';
      const now = clockOf(name);
      await step(
        name,
        'createAffiliate:target, winner inserts the row before the cache insert',
        mint(TARGET),
        () =>
          prepare(
            name,
            {
              users: [member(MEMBER, 'member')],
              offers: [card()],
              reservations: [
                reservation('provider_succeeded', now, TARGET, {
                  tracked_deeplink: TRACKED,
                  provider_started_at: minutesBefore(now, 5),
                  provider_succeeded_at: minutesBefore(now, 4),
                }),
              ],
            },
            {
              hooks: {
                afterExactRead: async (call) => {
                  if (call === 2) {
                    await insertDeeplink(
                      exactRow(9, TARGET, { deeplink: TRACKED }),
                    );
                  }
                },
              },
            },
          ),
      );
    });

    it('10-circuit-failure-below-the-threshold-counts-and-hides-nothing', async () => {
      const name =
        '10-circuit-failure-below-the-threshold-counts-and-hides-nothing';
      await step(
        name,
        'recordBrandMintCircuitFailure:below-threshold',
        circuitFailure(CARD),
        () =>
          prepare(name, {
            offers: [card({ consecutive_mint_failures: 3 }), otherCard()],
          }),
      );
    });

    it('11-circuit-tenth-failure-hides-a-live-row', async () => {
      const name = '11-circuit-tenth-failure-hides-a-live-row';
      await step(
        name,
        'recordBrandMintCircuitFailure:tenth-live',
        circuitFailure(CARD),
        () =>
          prepare(name, {
            offers: [card({ consecutive_mint_failures: 9 }), otherCard()],
          }),
      );
    });

    it.each([
      ['12a', 'switched-off', { disabled: true }],
      ['12b', 'pending-review', { status: 'pending_review' }],
      ['12c', 'rejected', { status: 'rejected' }],
      ['12d', 'cashback-forbidden', { cashback_allowed: false }],
    ] as const)(
      '%s-circuit-tenth-failure-hides-a-listed-row-that-is-%s-as-not-live',
      async (number, state, fields) => {
        const name = `${number}-circuit-tenth-failure-hides-a-listed-row-that-is-${state}-as-not-live`;
        await step(
          name,
          `recordBrandMintCircuitFailure:tenth-${state}`,
          circuitFailure(CARD),
          () =>
            prepare(name, {
              offers: [
                card({ consecutive_mint_failures: 9, ...fields }),
                otherCard(),
              ],
            }),
        );
      },
    );

    it('13-circuit-tenth-failure-on-a-row-hidden-already-keeps-its-reason', async () => {
      const name =
        '13-circuit-tenth-failure-on-a-row-hidden-already-keeps-its-reason';
      await step(
        name,
        'recordBrandMintCircuitFailure:tenth-hidden-already',
        circuitFailure(CARD),
        () =>
          prepare(name, {
            offers: [
              card({
                consecutive_mint_failures: 9,
                partner_availability: 'unavailable',
                partner_hidden_reason: 'partner_dropped',
                partner_hidden_at: STAMP,
                partner_hidden_by_type: 'system',
                partner_hidden_by_id: 'partner-sync:involve',
                partner_hidden_by_label: 'Involve sync',
                partner_hidden_was_live: true,
                partner_last_synced_at: STAMP,
              }),
              otherCard(),
            ],
          }),
      );
    });

    it('14-circuit-tenth-failure-never-hides-a-row-the-team-pinned', async () => {
      const name = '14-circuit-tenth-failure-never-hides-a-row-the-team-pinned';
      await step(
        name,
        'recordBrandMintCircuitFailure:tenth-skip-auto-hide',
        circuitFailure(CARD),
        () =>
          prepare(name, {
            offers: [
              card({
                consecutive_mint_failures: 9,
                tracking_liveness_skip_auto_hide: true,
              }),
              otherCard(),
            ],
          }),
      );
    });

    it('15-circuit-tenth-failure-counted-without-a-hide-when-asked', async () => {
      const name = '15-circuit-tenth-failure-counted-without-a-hide-when-asked';
      await step(
        name,
        'recordBrandMintCircuitFailure:tenth-hideCatalog-false',
        circuitFailure(CARD, { hideCatalog: false }),
        () =>
          prepare(name, {
            offers: [card({ consecutive_mint_failures: 9 }), otherCard()],
          }),
      );
    });

    it('16-circuit-failure-for-a-row-that-is-gone-writes-nothing', async () => {
      const name = '16-circuit-failure-for-a-row-that-is-gone-writes-nothing';
      await step(
        name,
        'recordBrandMintCircuitFailure:no-such-row',
        circuitFailure(MISSING_CARD),
        () => prepare(name, { offers: [otherCard()] }),
      );
    });

    it('17-circuit-count-refused-by-the-store-is-swallowed', async () => {
      const name = '17-circuit-count-refused-by-the-store-is-swallowed';
      await step(
        name,
        'recordBrandMintCircuitFailure:count-refused',
        circuitFailure(CARD),
        async () => {
          await prepare(name, {
            offers: [card({ consecutive_mint_failures: 9 }), otherCard()],
          });
          await refuseWrites(
            'offers',
            'COALESCE(NEW.consecutive_mint_failures, 0) >= 10',
          );
        },
      );
    });

    it('18-circuit-live-hide-refused-falls-to-the-listed-hide', async () => {
      const name = '18-circuit-live-hide-refused-falls-to-the-listed-hide';
      await step(
        name,
        'recordBrandMintCircuitFailure:live-hide-refused',
        circuitFailure(CARD),
        async () => {
          await prepare(name, {
            offers: [card({ consecutive_mint_failures: 9 }), otherCard()],
          });
          await refuseWrites('offers', 'NEW.partner_hidden_was_live IS TRUE');
        },
      );
    });

    it('19-circuit-both-hides-refused-falls-to-the-plain-unavailable-write', async () => {
      const name =
        '19-circuit-both-hides-refused-falls-to-the-plain-unavailable-write';
      await step(
        name,
        'recordBrandMintCircuitFailure:both-hides-refused',
        circuitFailure(CARD),
        async () => {
          await prepare(name, {
            offers: [card({ consecutive_mint_failures: 9 }), otherCard()],
          });
          await refuseWrites(
            'offers',
            `NEW.partner_hidden_reason = 'mint_failures'`,
          );
        },
      );
    });

    it('20-circuit-every-hide-refused-is-swallowed', async () => {
      const name = '20-circuit-every-hide-refused-is-swallowed';
      await step(
        name,
        'recordBrandMintCircuitFailure:every-hide-refused',
        circuitFailure(CARD),
        async () => {
          await prepare(name, {
            offers: [card({ consecutive_mint_failures: 9 }), otherCard()],
          });
          await refuseWrites(
            'offers',
            `NEW.partner_availability = 'unavailable'`,
          );
        },
      );
    });

    it('21-circuit-success-resets-the-count-and-leaves-a-hidden-row-hidden', async () => {
      const name =
        '21-circuit-success-resets-the-count-and-leaves-a-hidden-row-hidden';
      await step(
        name,
        'recordBrandMintCircuitSuccess:hidden-row',
        circuitSuccess(CARD),
        () =>
          prepare(name, {
            offers: [
              card({
                consecutive_mint_failures: 10,
                mint_circuit_last_failure_at: STAMP,
                mint_circuit_updated_at: STAMP,
                partner_availability: 'unavailable',
                partner_hidden_reason: 'mint_failures',
                partner_hidden_at: STAMP,
                partner_hidden_was_live: true,
              }),
              otherCard(),
            ],
          }),
      );
    });

    it('22-circuit-success-refused-by-the-store-is-swallowed', async () => {
      const name = '22-circuit-success-refused-by-the-store-is-swallowed';
      await step(
        name,
        'recordBrandMintCircuitSuccess:refused',
        circuitSuccess(CARD),
        async () => {
          await prepare(name, {
            offers: [card({ consecutive_mint_failures: 4 }), otherCard()],
          });
          await refuseWrites('offers', 'NEW.consecutive_mint_failures = 0');
        },
      );
    });

    it('23-circuit-writes-without-a-stored-card-send-nothing', async () => {
      const name = '23-circuit-writes-without-a-stored-card-send-nothing';
      await step(
        name,
        'recordBrandMintCircuitFailure:no-id, then recordBrandMintCircuitSuccess:no-id',
        async () => {
          const a = await circuitFailure(undefined)();
          const b = await circuitSuccess(undefined)();
          return [a, b];
        },
        () => prepare(name, { offers: [otherCard()] }),
      );
    });

    it('24-relink-repair-refused-by-the-store-keeps-the-partner-refusal', async () => {
      const name =
        '24-relink-repair-refused-by-the-store-keeps-the-partner-refusal';
      await step(
        name,
        'createAffiliate:general, partner 422, relink repair refused',
        mint(''),
        async () => {
          await prepare(
            name,
            {
              users: [member(MEMBER, 'member')],
              offers: [card(), otherCard()],
            },
            {
              involve: {
                '/deeplink/generate': [
                  {
                    status: 422,
                    data: {
                      status: 'error',
                      message: 'Program is not available in Involve Asia',
                      data: [],
                    },
                  },
                ],
                '/offers/all': [
                  {
                    status: 200,
                    data: {
                      status: 'success',
                      message: 'ok',
                      data: {
                        page: 1,
                        limit: 100,
                        count: 1,
                        nextPage: null,
                        data: [
                          {
                            offer_id: 7501,
                            merchant_id: 8501,
                            offer_name: 'Recorded Shop',
                            preview_url: 'https://shop.example.test/',
                            tracking_link: 'https://invol.co/relinked-7501',
                          },
                        ],
                      },
                    },
                  },
                ],
              },
            },
          );
          await refuseWrites('offers', 'NEW.provider_offer_id = 7501');
        },
      );
    });

    it('25-manual-activation-of-an-offer-with-no-merchant-id-stores-the-offer-id', async () => {
      const name =
        '25-manual-activation-of-an-offer-with-no-merchant-id-stores-the-offer-id';
      await step(
        name,
        'activateManualOffer:no-merchant-id',
        () =>
          outcome(() =>
            on.activateManualOffer(MEMBER.toHexString(), MANUAL_OFFER),
          ),
        () =>
          prepare(name, {
            offers: [
              {
                _id: MANUAL_CARD,
                offer_id: MANUAL_OFFER,
                offer_name: 'Recorded Manual Shop',
                source: 'manual',
                status: 'approved',
                disabled: false,
                cashback_allowed: true,
                provider_offer_id: OFFER,
                provider_merchant_id: MERCHANT,
                tracking_link: 'https://invol.co/manual-9001',
                tracking_days: 30,
                confirm_days: 60,
                currency: 'THB',
                updatedAt: new Date('2026-11-01T05:00:00.000Z'),
              },
            ],
            feeRates: [{ _id: oid('f1', 1), system: 30, max_cap: 1000 }],
          }),
        { normalizeActivationId: true },
      );
    });

    it('26-xtra-first-click-inserts-the-members-click-row', async () => {
      const name = '26-xtra-first-click-inserts-the-members-click-row';
      await step(
        name,
        'registerXtraClick:first-click',
        () =>
          outcome(() =>
            on.registerXtraClick(MEMBER.toHexString(), OFFER, SHOP),
          ),
        () =>
          prepare(name, {
            offers: [card()],
            shops: [xtraShop()],
            deeplinks: [
              xtraClickRow(61, { user_id: OTHER_MEMBER }),
              xtraClickRow(62, { offer_id: OFFER + 1 }),
              xtraClickRow(63, { merchant_id: MERCHANT + 1 }),
              xtraClickRow(64, { source: 'involve' }),
            ],
          }),
      );
    });

    it('27-xtra-repeat-click-appends-and-keeps-the-stored-link', async () => {
      const name = '27-xtra-repeat-click-appends-and-keeps-the-stored-link';
      await step(
        name,
        'registerXtraClick:repeat-click',
        () =>
          outcome(() =>
            on.registerXtraClick(MEMBER.toHexString(), OFFER, SHOP),
          ),
        () =>
          prepare(name, {
            offers: [card()],
            shops: [xtraShop()],
            deeplinks: [
              xtraClickRow(7),
              xtraClickRow(71, { user_id: OTHER_MEMBER }),
            ],
          }),
      );
    });

    it('28-affiliate-ai-finds-the-member-by-email-and-touches-their-link', async () => {
      const name =
        '28-affiliate-ai-finds-the-member-by-email-and-touches-their-link';
      await step(
        name,
        'createAffiliateAi:cache-hit',
        () =>
          outcome(() =>
            on.createAffiliateAi(
              { email: AI_EMAIL, offer_id: OFFER, merchant_id: MERCHANT },
              AI_EMAIL,
            ),
          ),
        () =>
          prepare(name, {
            users: [
              member(OTHER_MEMBER, 'other', 'other.member@example.test'),
              member(AI_MEMBER, 'ai', AI_EMAIL),
            ],
            offers: [card()],
            deeplinks: [
              exactRow(28, '', { user_id: AI_MEMBER }),
              exactRow(281, '', { user_id: OTHER_MEMBER }),
            ],
          }),
      );
    });

    it('29-affiliate-ai-email-of-no-member-is-refused-before-anything-else', async () => {
      const name =
        '29-affiliate-ai-email-of-no-member-is-refused-before-anything-else';
      await step(
        name,
        'createAffiliateAi:no-such-email',
        () =>
          outcome(() =>
            on.createAffiliateAi(
              { email: AI_EMAIL, offer_id: OFFER, merchant_id: MERCHANT },
              AI_EMAIL,
            ),
          ),
        () =>
          prepare(name, {
            users: [
              member(MEMBER, 'upper', 'AI.Member@example.test'),
              member(OTHER_MEMBER, 'spaced', `${AI_EMAIL} `),
              member(AI_MEMBER, 'other', 'other.member@example.test'),
            ],
            offers: [card()],
            deeplinks: [exactRow(29, '', { user_id: MEMBER })],
          }),
      );
    });
  },
);
