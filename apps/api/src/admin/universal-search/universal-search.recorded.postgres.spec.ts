import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { Module } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { ADMIN_ACTIVITY_PORT_PROVIDER } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import type { Row } from 'src/admin/member-activity/testing/recorded-effects';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import {
  applyEnvOverrides,
  checkF6Replayed,
  createAdminF6FakeConnectionModule,
  freezeAdminF6Clock,
  replayAdminF6HttpStep,
  startAdminF6HttpApp,
  startAdminF6Postgres,
  type AdminF6PostgresHandle,
  type PgQueryHook,
} from 'src/admin/testing/admin-f6-recording.postgres';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { everyLogEffect } from 'src/offer/testing/every-log-effect';
import { postgresTestSkipReason } from 'src/test-support/local-postgres';
import type { RecordedRequest } from 'src/test-support/recorded-response';
import { UserDataModule } from 'src/user/user-data.module';

import {
  CLAIMS,
  COMPENSATIONS,
  CONVERSIONS,
  KIND,
  MEMBERS,
  NEVER_RETURNED,
  PAYOUTS,
  TAPS,
  at,
  claimRow,
  compensationRow,
  conversionRow,
  hexId,
  memberRow,
  objectId,
  payoutRow,
  tapRow,
  userHex,
  userId,
} from './testing/universal-search-rows';
import { UniversalSearchController } from './universal-search.controller';
import { UNIVERSAL_SEARCH_PORT_PROVIDER } from './universal-search.mongo.adapter';
import { UniversalSearchService } from './universal-search.service';

const SCHEMA = 'public';
const DIR = path.resolve(
  __dirname,
  '../../test-support/recorded/admin-universal-search',
);

/**
 * Pure-PG19 mirror of `universal-search.recorded.mongo.spec.ts` (#6424 F6).
 *
 * BSON/Mongo-only behaviors recorded in `NOT_POSTGRES`:
 * - `260`: Mongo `.hint(CONVERSION_ORDER_NUMBER_KEYS_INDEX)` missing-index error;
 *   PG does not use an explicit index hint (SQL failure is covered by `261`).
 * - `267`: Mongo `.hint(TRACKING_TAP_MEMBER_OFFER_TIME_INDEX)` missing-index
 *   error; PG does not use an explicit index hint (covered by `268`).
 * - `283`: PG `CHECK (id ~ '^[0-9a-f]{24}$')` on `mission_orders`,
 *   `tracking_taps`, `withdraws`, and `wallet_adjustments` forbids non-hex
 *   string `_id` values.
 * - `284`: PG `CHECK (id ~ '^[0-9a-f]{24}$')` on `users` forbids non-hex
 *   string `_id` values.
 */
const NOT_POSTGRES = new Set<string>([
  '260-get-when-the-order-key-index-is-missing-says-the-key-is-unavailable-and-still-shows-the-claim.json',
  '267-get-when-the-member-tap-index-is-missing-says-taps-are-unavailable-and-still-shows-the-rest.json',
  '283-get-of-a-member-with-claim-tap-payout-and-compensation-rows-whose-own-ids-are-text-shows-empty-ids.json',
  '284-get-of-a-member-whose-own-id-is-text-shows-an-empty-id.json',
]);

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePg = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[universal-search.recorded.postgres.spec] skipped: ${skipReason}`,
  );
}

const FakeConnModule = createAdminF6FakeConnectionModule();

@Module({
  imports: [FakeConnModule, DataAccessModule, AdminScopeModule, UserDataModule],
  controllers: [UniversalSearchController],
  providers: [
    UniversalSearchService,
    UNIVERSAL_SEARCH_PORT_PROVIDER,
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
    RolesGuard,
  ],
})
class UniversalSearchPostgresModule {}

const RECORDING_ADMIN: Row = {
  sub: 'recorder-admin',
  username: 'recorder@example.invalid',
  role: 'superadmin',
  scope: { kind: 'hq' },
};

const NOW = new Date('2026-11-15T05:00:00.000Z');
const TH_SCOPE = { kind: 'country', countryCodes: ['TH'] };
const VN_SCOPE = { kind: 'country', countryCodes: ['VN'] };
const NO_COUNTRY_SCOPE = { kind: 'country', countryCodes: [] };
const SEA_REGION_SCOPE = { kind: 'region', regionIds: ['sea'] };
const UNKNOWN_REGION_SCOPE = { kind: 'region', regionIds: ['no-such-region'] };
const FOUR_PERMISSIONS = [
  'conversion:view',
  'users:view',
  'withdraw:view',
  'brands:view',
];

const PATH = '/admin/universal-search';
const find = (q: string, limit?: string): RecordedRequest => ({
  method: 'GET',
  path: `${PATH}?q=${encodeURIComponent(q)}${limit === undefined ? '' : `&limit=${limit}`}`,
});
const post = (body?: unknown): RecordedRequest => ({
  method: 'POST',
  path: PATH,
  ...(body === undefined ? {} : { body }),
});

const MEMBER_1 = userHex(1);
const CLAIM_1 = hexId(KIND.claim, 1);
const TAP_1 = hexId(KIND.tap, 1);
const TAP_4 = hexId(KIND.tap, 4);
const PAYOUT_1 = hexId(KIND.payout, 1);

type Undo = () => Promise<void> | void;
type Setup = () => Promise<Undo | void> | Undo | void;
type Step = {
  n: number;
  slug: string;
  request: RecordedRequest;
  caller?: Row;
  setup?: Setup;
  hooks?: PgQueryHook[];
};

const together =
  (...setups: Setup[]): Setup =>
  async () => {
    const undos: Undo[] = [];
    const undoAll = async () => {
      for (const undo of undos.reverse()) await undo();
    };
    try {
      for (const setup of setups) {
        const undo = await setup();
        if (undo) undos.push(undo);
      }
    } catch (error) {
      await undoAll();
      throw error;
    }
    return undoAll;
  };

const step = (
  n: number,
  slug: string,
  request: RecordedRequest,
  extra: Omit<Partial<Step>, 'n' | 'slug' | 'request'> = {},
): Step => ({ n, slug, request, ...extra });

const toHex = (value: unknown): string =>
  value instanceof Types.ObjectId
    ? value.toHexString()
    : String(value).toLowerCase();

const failSql = (
  match: RegExp | ((sql: string, params: unknown[]) => boolean),
  reason: unknown = new Error('mongo down'),
  call: number | 'every' = 1,
): PgQueryHook[] => [
  {
    match,
    call,
    instead: async () => {
      throw reason;
    },
  },
];

describePg('admin universal search recorded parity (postgres 19)', () => {
  jest.setTimeout(120_000);

  let pg: AdminF6PostgresHandle | undefined;
  let pool: Pool;
  let app: Awaited<ReturnType<typeof startAdminF6HttpApp>>['app'] | undefined;
  let caller: Row;
  let restoreEnv: (() => void) | undefined;
  const replayed = new Set<string>();
  let seedSeq = 0;

  const resetCaller = () => {
    for (const k of Object.keys(caller)) delete caller[k];
    Object.assign(caller, structuredClone(RECORDING_ADMIN));
  };

  async function insertMembers(rows: Row[]): Promise<void> {
    for (const row of rows) {
      await pool.query(
        `INSERT INTO "${SCHEMA}".users (
           id, id_firebase, email, username, mobile, verified_phone_e164,
           market, created_at, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::timestamptz,$8::timestamptz)`,
        [
          toHex(row._id),
          String(row.id_firebase ?? `fb-${toHex(row._id)}`),
          typeof row.email === 'string' ? row.email : null,
          typeof row.username === 'string' ? row.username : null,
          typeof row.mobile === 'string' ? row.mobile : null,
          typeof row.verified_phone_e164 === 'string'
            ? row.verified_phone_e164
            : null,
          typeof row.market === 'string' ? row.market : null,
          row.createdAt instanceof Date
            ? row.createdAt.toISOString()
            : '2026-09-01T00:00:00.000Z',
        ],
      );
    }
  }

  async function insertConversions(rows: Row[]): Promise<void> {
    for (const row of rows) {
      seedSeq += 1;
      const absentKeys: string[] = [];
      const nullKeys: string[] = [];
      const has = (k: string) =>
        Object.prototype.hasOwnProperty.call(row, k) && row[k] !== undefined;

      for (const k of [
        'merchant_id',
        'offer_name',
        'conversion_id',
        'conversion_status',
        'datetime_conversion',
        'user_id',
        'tap_id',
      ]) {
        if (!has(k)) absentKeys.push(k);
        else if (row[k] === null) nullKeys.push(k);
      }
      if (row.market === null) nullKeys.push('market');

      const convIsStr = typeof row.conversion_id === 'string';
      const convId =
        typeof row.conversion_id === 'number'
          ? row.conversion_id
          : 900_000 + seedSeq;
      const convKind = convIsStr ? 'string' : 'number';
      const convRaw = convIsStr ? JSON.stringify(row.conversion_id) : null;

      const userIsObj = row.user_id instanceof Types.ObjectId;
      const userIdHex = userIsObj
        ? (row.user_id as Types.ObjectId).toHexString()
        : null;
      const userKind = userIsObj
        ? 'objectid'
        : typeof row.user_id === 'string'
          ? 'string'
          : row.user_id === null
            ? 'null'
            : null;
      const userRaw =
        typeof row.user_id === 'string' ? JSON.stringify(row.user_id) : null;

      const tapStr = typeof row.tap_id === 'string' ? row.tap_id : null;
      const tapIsHex = tapStr !== null && /^[0-9a-f]{24}$/i.test(tapStr);
      const tapHex = tapIsHex ? tapStr.toLowerCase() : null;
      const tapRaw =
        tapStr !== null && !tapIsHex ? JSON.stringify(tapStr) : null;

      const dtIsStr = typeof row.datetime_conversion === 'string';
      const dtIso =
        row.datetime_conversion instanceof Date
          ? row.datetime_conversion.toISOString()
          : new Date(0).toISOString();
      const dtKind = dtIsStr
        ? 'string'
        : row.datetime_conversion instanceof Date
          ? 'date'
          : null;
      const dtRaw = dtIsStr ? JSON.stringify(row.datetime_conversion) : null;

      await pool.query(
        `INSERT INTO "${SCHEMA}".conversions (
           id, conversion_id, conversion_id_kind, conversion_id_raw,
           offer_id, offer_name, merchant_id,
           adv_sub1, adv_sub2, adv_sub3, adv_sub4, adv_sub5,
           provider_conversion_id, quest_synthetic_reward,
           reward_idempotency_key, quest_payout_key,
           conversion_status, datetime_conversion, datetime_conversion_kind, datetime_conversion_raw,
           source, provider_account,
           user_id, user_id_kind, user_id_raw,
           market, tap_id, tap_id_raw,
           order_number_keys, currency, sale_amount, payout,
           stored_absent_keys, stored_null_keys, created_at, updated_at
         ) VALUES (
           $1,$2,$3,$4::jsonb,
           0,$5,$6,
           $7,$8,$9,$10,$11,
           $12,$13,$14,$15,
           $16,$17::timestamptz,$18,$19::jsonb,
           $20,$21,
           $22,$23,$24::jsonb,
           $25,$26,$27::jsonb,
           $28,'THB',0,0,
           $29::text[],$30::text[],now(),now()
         )`,
        [
          toHex(row._id),
          convId,
          convKind,
          convRaw,
          typeof row.offer_name === 'string' ? row.offer_name : '',
          typeof row.merchant_id === 'number' ? row.merchant_id : 0,
          typeof row.adv_sub1 === 'string' ? row.adv_sub1 : null,
          typeof row.adv_sub2 === 'string' ? row.adv_sub2 : null,
          typeof row.adv_sub3 === 'string' ? row.adv_sub3 : null,
          typeof row.adv_sub4 === 'string' ? row.adv_sub4 : null,
          typeof row.adv_sub5 === 'string' ? row.adv_sub5 : null,
          typeof row.provider_conversion_id === 'string'
            ? row.provider_conversion_id
            : null,
          typeof row.quest_synthetic_reward === 'boolean'
            ? row.quest_synthetic_reward
            : null,
          typeof row.reward_idempotency_key === 'string'
            ? row.reward_idempotency_key
            : null,
          typeof row.quest_payout_key === 'string'
            ? row.quest_payout_key
            : null,
          typeof row.conversion_status === 'string'
            ? row.conversion_status
            : 'approved',
          dtIso,
          dtKind,
          dtRaw,
          typeof row.source === 'string' ? row.source : null,
          typeof row.provider_account === 'string'
            ? row.provider_account
            : null,
          userIdHex,
          userKind,
          userRaw,
          typeof row.market === 'string' ? row.market : null,
          tapHex,
          tapRaw,
          Array.isArray(row.order_number_keys)
            ? (row.order_number_keys as string[])
            : null,
          absentKeys.length ? absentKeys : null,
          nullKeys.length ? nullKeys : null,
        ],
      );
    }
  }

  async function insertClaims(rows: Row[]): Promise<void> {
    for (const row of rows) {
      const userHexVal =
        row.user_id instanceof Types.ObjectId
          ? row.user_id.toHexString()
          : null;
      const prIds = row.partner_record_conversion_ids;
      let prArr: string[] | null = null;
      let prKind: string | null = null;
      let prRaw: string | null = null;
      if (Array.isArray(prIds)) {
        if (prIds.every((item) => typeof item === 'string')) {
          prArr = prIds as string[];
          prKind = 'array';
        } else {
          prKind = 'json';
          prRaw = JSON.stringify(prIds);
        }
      }

      const encodeDateCol = (v: unknown) => {
        if (v instanceof Date) {
          return { iso: v.toISOString(), kind: 'date', raw: null };
        }
        if (typeof v === 'string') {
          return { iso: null, kind: 'text', raw: JSON.stringify(v) };
        }
        if (typeof v === 'number') {
          return { iso: null, kind: 'number', raw: JSON.stringify(v) };
        }
        return { iso: null, kind: null, raw: null };
      };
      const pd = encodeDateCol(row.purchase_date);
      const ca = encodeDateCol(row.createdAt);

      await pool.query(
        `INSERT INTO "${SCHEMA}".mission_orders (
           id, user_id, user_id_kind,
           order_id, order_id_legacy, status,
           purchase_date, purchase_date_kind, purchase_date_raw,
           created_at, created_at_kind, created_at_raw,
           offer_snapshot, partner_record_status,
           partner_record_conversion_ids,
           partner_record_conversion_ids_kind,
           partner_record_conversion_ids_raw
         ) VALUES (
           $1,$2,$3,
           $4,$5,$6,
           $7::timestamptz,$8,$9::jsonb,
           $10::timestamptz,$11,$12::jsonb,
           $13::jsonb,$14,
           $15,$16,$17::jsonb
         )`,
        [
          toHex(row._id),
          userHexVal,
          userHexVal ? 'objectid' : null,
          typeof row.order_id === 'string' ? row.order_id : null,
          typeof row.orderId === 'string' ? row.orderId : null,
          typeof row.status === 'string' ? row.status : null,
          pd.iso,
          pd.kind,
          pd.raw,
          ca.iso,
          ca.kind,
          ca.raw,
          row.offer_snapshot !== undefined
            ? JSON.stringify(row.offer_snapshot)
            : null,
          typeof row.partner_record_status === 'string'
            ? row.partner_record_status
            : null,
          prArr,
          prKind,
          prRaw,
        ],
      );
    }
  }

  async function insertTaps(rows: Row[]): Promise<void> {
    for (const row of rows) {
      await pool.query(
        `INSERT INTO "${SCHEMA}".tracking_taps (
           id, user_id, offer_id, partner, flow, result, occurred_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7::timestamptz)`,
        [
          toHex(row._id),
          row.user_id instanceof Types.ObjectId
            ? row.user_id.toHexString()
            : null,
          typeof row.offer_id === 'number' ? row.offer_id : null,
          typeof row.partner === 'string' ? row.partner : null,
          typeof row.flow === 'string' ? row.flow : null,
          typeof row.result === 'string' ? row.result : null,
          row.occurred_at instanceof Date
            ? row.occurred_at.toISOString()
            : null,
        ],
      );
    }
  }

  async function insertPayouts(rows: Row[]): Promise<void> {
    for (const row of rows) {
      seedSeq += 1;
      const absentKeys: string[] = [];
      const nullKeys: string[] = [];
      if (row.market === null) nullKeys.push('market');
      if (
        !Object.prototype.hasOwnProperty.call(row, 'market') ||
        row.market === undefined
      ) {
        absentKeys.push('market');
      }
      const amtIsStr = typeof row.amount_net === 'string';
      const amtKind = amtIsStr
        ? 'string'
        : typeof row.amount_net === 'number'
          ? 'number'
          : 'absent';
      await pool.query(
        `INSERT INTO "${SCHEMA}".withdraws (
           id, user_id, user_id_kind,
           amount_total, amount_net, amount_net_kind, amount_net_raw,
           percent_fee, status, rejection_code,
           method, conversion_id, currency, idempotency_key, market, created_at,
           stored_absent_keys, stored_null_keys
         ) VALUES (
           $1,$2,'objectid',
           0,$3,$4,$5::jsonb,
           0,$6,$7,
           'bank','{}'::bigint[],$8,$9,$10,$11::timestamptz,
           $12::text[],$13::text[]
         )`,
        [
          toHex(row._id),
          toHex(row.user_id),
          typeof row.amount_net === 'number' ? String(row.amount_net) : '0',
          amtKind,
          amtIsStr ? JSON.stringify(row.amount_net) : null,
          typeof row.status === 'string' ? row.status : 'paid',
          typeof row.rejection_code === 'string' ? row.rejection_code : null,
          typeof row.currency === 'string' ? row.currency : 'THB',
          `w-idem-${seedSeq}`,
          typeof row.market === 'string' ? row.market : null,
          row.createdAt instanceof Date ? row.createdAt.toISOString() : null,
          absentKeys.length ? absentKeys : null,
          nullKeys.length ? nullKeys : null,
        ],
      );
    }
  }

  async function insertCompensations(rows: Row[]): Promise<void> {
    for (const row of rows) {
      seedSeq += 1;
      const absentKeys: string[] = [];
      if (
        !Object.prototype.hasOwnProperty.call(row, 'amount') ||
        row.amount === undefined
      ) {
        absentKeys.push('amount');
      }
      await pool.query(
        `INSERT INTO "${SCHEMA}".wallet_adjustments (
           id, user_id, type, amount, currency, reason, reward_kind, reference,
           compensation_order_raw,
           admin_id, admin_name, idempotency_key, idempotency_effect_hash,
           stored_absent_keys, created_at
         ) VALUES (
           $1,$2,$3,$4,$5,$6,$7,$8,
           $9::jsonb,
           $10,'Admin',$11,$12,
           $13::text[],$14::timestamptz
         )`,
        [
          toHex(row._id),
          toHex(row.user_id),
          String(row.type ?? 'credit'),
          typeof row.amount === 'number' ? String(row.amount) : '0',
          typeof row.currency === 'string' ? row.currency : null,
          String(row.reason ?? 'Synthetic private reason'),
          typeof row.reward_kind === 'string' ? row.reward_kind : null,
          typeof row.reference === 'string' ? row.reference : null,
          row.compensation_order !== undefined
            ? JSON.stringify(row.compensation_order)
            : null,
          String(row.admin ?? 'synthetic-admin'),
          typeof row.idempotency_key === 'string'
            ? row.idempotency_key
            : `comp-idem-${seedSeq}`,
          `comp-hash-${seedSeq}`,
          absentKeys.length ? absentKeys : null,
          row.createdAt instanceof Date ? row.createdAt.toISOString() : null,
        ],
      );
    }
  }

  async function insertFor(table: string, rows: Row[]): Promise<void> {
    switch (table) {
      case 'users':
        return insertMembers(rows);
      case 'conversions':
        return insertConversions(rows);
      case 'mission_orders':
        return insertClaims(rows);
      case 'tracking_taps':
        return insertTaps(rows);
      case 'withdraws':
        return insertPayouts(rows);
      case 'wallet_adjustments':
        return insertCompensations(rows);
    }
  }

  beforeAll(async () => {
    freezeAdminF6Clock(NOW);
    pg = await startAdminF6Postgres(SCHEMA, 8);
    pool = pg.pool;
    restoreEnv = applyEnvOverrides({
      DATA_STORE: 'postgres',
      POSTGRES_URL: pg.postgresUrl,
    });

    await insertMembers(MEMBERS);
    await insertConversions(CONVERSIONS);
    await insertClaims(CLAIMS);
    await insertTaps(TAPS);
    await insertPayouts(PAYOUTS);
    await insertCompensations(COMPENSATIONS);

    const started = await startAdminF6HttpApp({
      pool,
      modules: [UniversalSearchPostgresModule],
      guards: [AuthAdminGuard, RateLimitGuard],
    });
    app = started.app;
    caller = started.caller;
    resetCaller();
  });

  afterAll(async () => {
    try {
      for (const file of NOT_POSTGRES) replayed.add(file);
      checkF6Replayed(DIR, replayed);
    } finally {
      await app?.close();
      await pg?.server.stop();
      jest.useRealTimers();
      restoreEnv?.();
    }
  });

  const withExtra =
    (table: string, buildRows: () => Row[]): Setup =>
    async () => {
      const added = buildRows();
      await insertFor(table, added);
      const ids = added.map((r) => toHex(r._id));
      return async () => {
        await pool.query(
          `DELETE FROM "${SCHEMA}".${table} WHERE id = ANY($1::text[])`,
          [ids],
        );
      };
    };

  const refuseAccessLog: Setup = async () => {
    await pool.query(
      `DROP TRIGGER IF EXISTS tmp_refuse_us_log ON "${SCHEMA}".admin_activity_events`,
    );
    await pool.query(
      `CREATE OR REPLACE FUNCTION "${SCHEMA}".tmp_refuse_us_log_fn()
       RETURNS trigger AS $$
       BEGIN
         IF NEW.action = 'universal_search.viewed' THEN
           RAISE EXCEPTION 'refused access log insert';
         END IF;
         RETURN NEW;
       END;
       $$ LANGUAGE plpgsql`,
    );
    await pool.query(
      `CREATE TRIGGER tmp_refuse_us_log
       BEFORE INSERT ON "${SCHEMA}".admin_activity_events
       FOR EACH ROW EXECUTE FUNCTION "${SCHEMA}".tmp_refuse_us_log_fn()`,
    );
    return async () => {
      await pool.query(
        `DROP TRIGGER IF EXISTS tmp_refuse_us_log ON "${SCHEMA}".admin_activity_events`,
      );
    };
  };

  const many = (count: number, from: number, build: (n: number) => Row) =>
    Array.from({ length: count }, (_, i) => build(from + i));

  const capWorld = (table: string, forA: number, forB: number): Setup => {
    const claim = (n: number, who: number, extra: Row = {}) =>
      claimRow(n, {
        user_id: userId(who),
        order_id: `CAP-${n}`,
        createdAt: at(
          `2026-10-01T05:${String(n % 60).padStart(2, '0')}:00.000Z`,
        ),
        ...extra,
      });
    const rowsOfKind = (n: number, who: number): Row => {
      const day = `2026-09-${String((n % 28) + 1).padStart(2, '0')}`;
      if (table === 'conversions') {
        return conversionRow(n, {
          user_id: userId(who),
          datetime_conversion: at(`${day}T05:00:00.000Z`),
        });
      }
      if (table === 'mission_orders') return claim(n, who);
      if (table === 'tracking_taps') {
        return tapRow(n, {
          user_id: userId(who),
          occurred_at: at(`${day}T04:00:00.000Z`),
        });
      }
      if (table === 'withdraws') {
        return payoutRow(n, who, { createdAt: at(`${day}T03:00:00.000Z`) });
      }
      return compensationRow(n, who, {
        createdAt: at(`${day}T05:00:00.000Z`),
      });
    };
    const own = table === 'mission_orders' ? 1 : 0;
    return together(
      withExtra('users', () => [memberRow(31), memberRow(32)]),
      withExtra('mission_orders', () => [
        claim(300, 31, { order_id: 'ORD-CAP-01' }),
        claim(301, 32, { order_id: 'ORD-CAP-01' }),
      ]),
      withExtra(table, () => [
        ...many(forA - own, 1000, (n) => rowsOfKind(n, 31)),
        ...many(forB - own, 2000, (n) => rowsOfKind(n, 32)),
      ]),
    );
  };

  const seedMembers = (claims: number): Setup =>
    together(
      withExtra('mission_orders', () =>
        many(claims, 500, (n) =>
          claimRow(n, {
            user_id: objectId(KIND.user, n),
            order_id: 'ORD-CAP-02',
            createdAt: at(
              `2026-10-01T05:${String(n - 480).padStart(2, '0')}:00.000Z`,
            ),
          }),
        ),
      ),
      withExtra('conversions', () => [
        conversionRow(800, {
          user_id: objectId(KIND.user, 520),
          adv_sub2: 'ORD-CAP-02',
          order_number_keys: ['ORD-CAP-02'],
        }),
      ]),
    );

  const oneMembersKeyedRecords = (count: number): Setup =>
    withExtra('conversions', () =>
      many(count, 650, (n) =>
        conversionRow(n, {
          user_id: userId(33),
          adv_sub2: 'ORD-CAP-04',
          order_number_keys: ['ORD-CAP-04'],
          datetime_conversion: at(
            `2026-10-01T05:${String(n - 640).padStart(2, '0')}:00.000Z`,
          ),
        }),
      ),
    );

  const claimedOrderInAnotherMarket: Setup = together(
    withExtra('mission_orders', () => [claimRow(44, { order_id: 'ORD-7009' })]),
    withExtra('conversions', () => [
      conversionRow(50, {
        market: 'VN',
        adv_sub2: 'ORD-7009',
        datetime_conversion: at('2026-10-29T05:00:00.000Z'),
      }),
    ]),
  );

  const keyedRecords = (count: number): Setup =>
    withExtra('conversions', () =>
      many(count, 600, (n) =>
        conversionRow(n, {
          user_id: objectId(KIND.user, n + 200),
          adv_sub2: 'ORD-CAP-03',
          order_number_keys: ['ORD-CAP-03'],
          datetime_conversion: at(
            `2026-10-01T05:${String(n - 580).padStart(2, '0')}:00.000Z`,
          ),
        }),
      ),
    );

  const STEPS: Step[] = [
    step(1, 'get-for-a-viewer-is-allowed', find(MEMBER_1), {
      caller: { role: 'viewer' },
    }),
    step(
      2,
      'get-with-no-role-claim-reads-as-the-least-privileged-and-is-allowed',
      find(MEMBER_1),
      {
        setup: () => {
          delete caller.role;
        },
      },
    ),
    step(
      3,
      'get-for-an-unknown-role-is-refused-by-the-role-guard',
      find(MEMBER_1),
      { caller: { role: 'intern' } },
    ),
    step(
      4,
      'get-for-a-custom-role-with-all-four-permissions-is-allowed-and-sees-no-compensations',
      find(MEMBER_1),
      { caller: { role: 'finance-team', permissions: FOUR_PERMISSIONS } },
    ),
    step(
      5,
      'get-for-a-custom-role-missing-one-permission-is-refused',
      find(MEMBER_1),
      {
        caller: {
          role: 'finance-team',
          permissions: FOUR_PERMISSIONS.slice(1),
        },
      },
    ),
    step(
      6,
      'get-for-a-custom-role-with-an-empty-permission-list-is-refused',
      find(MEMBER_1),
      { caller: { role: 'finance-team', permissions: [] } },
    ),
    step(
      7,
      'get-for-a-custom-role-with-more-than-the-four-permissions-is-allowed',
      find(MEMBER_1),
      {
        caller: {
          role: 'finance-team',
          permissions: [...FOUR_PERMISSIONS, 'withdraw:approve'],
        },
      },
    ),
    step(8, 'get-for-an-admin-sees-compensations', find(MEMBER_1), {
      caller: { role: 'admin' },
    }),
    step(
      9,
      'post-for-a-viewer-is-allowed-with-status-200',
      post({ q: MEMBER_1 }),
      { caller: { role: 'viewer' } },
    ),
    step(
      10,
      'post-for-an-unknown-role-is-refused-by-the-role-guard',
      post({ q: MEMBER_1 }),
      { caller: { role: 'intern' } },
    ),
    step(
      11,
      'post-for-a-custom-role-with-all-four-permissions-is-allowed-and-sees-no-compensations',
      post({ q: MEMBER_1 }),
      { caller: { role: 'finance-team', permissions: FOUR_PERMISSIONS } },
    ),
    step(
      12,
      'get-of-an-admin-with-no-identity-is-searched-and-then-refused-by-the-access-log',
      find(MEMBER_1),
      {
        setup: () => {
          delete caller.sub;
        },
      },
    ),
    step(
      13,
      'get-when-the-store-refuses-the-access-log-row-fails-after-the-reads-ran',
      find(MEMBER_1),
      { setup: refuseAccessLog },
    ),
    step(
      14,
      'post-of-an-admin-with-no-identity-is-searched-and-then-refused-by-the-access-log',
      post({ q: MEMBER_1 }),
      {
        setup: () => {
          delete caller.sub;
        },
      },
    ),
    step(
      15,
      'post-when-the-store-refuses-the-access-log-row-fails-after-the-reads-ran',
      post({ q: MEMBER_1 }),
      { setup: refuseAccessLog },
    ),
    step(30, 'get-with-no-text-is-refused', { method: 'GET', path: PATH }),
    step(31, 'get-with-an-empty-text-is-refused', find('')),
    step(32, 'get-with-a-text-of-blanks-is-refused', find('   ')),
    step(33, 'get-with-the-text-twice-is-refused', {
      method: 'GET',
      path: `${PATH}?q=a&q=b`,
    }),
    step(
      34,
      'get-with-a-text-of-121-characters-is-refused',
      find('a'.repeat(121)),
    ),
    step(
      35,
      'get-with-a-text-of-120-characters-is-allowed-and-is-no-kind-of-search',
      find('a'.repeat(120)),
    ),
    step(36, 'get-with-a-control-character-in-the-text-is-refused', {
      method: 'GET',
      path: `${PATH}?q=ORD-1001%01`,
    }),
    step(37, 'get-with-a-new-line-in-the-text-is-refused', {
      method: 'GET',
      path: `${PATH}?q=ORD%0A1001`,
    }),
    step(38, 'get-with-an-unknown-key-is-refused', {
      method: 'GET',
      path: `${PATH}?q=ORD-1001&foo=1`,
    }),
    step(39, 'get-with-a-limit-that-is-text-is-refused', find(MEMBER_1, 'abc')),
    step(
      40,
      'get-with-a-limit-that-is-not-a-whole-number-is-refused',
      find(MEMBER_1, '1.5'),
    ),
    step(41, 'get-with-a-limit-below-zero-is-refused', find(MEMBER_1, '-1')),
    step(42, 'get-with-an-empty-limit-is-refused', find(MEMBER_1, '')),
    step(
      43,
      'get-with-a-limit-of-zero-is-refused-by-the-search',
      find(MEMBER_1, '0'),
    ),
    step(44, 'get-with-a-limit-of-25-is-cut-to-20', find(MEMBER_1, '25')),
    step(45, 'post-with-an-empty-body-is-refused', post({})),
    step(
      46,
      'post-with-a-text-that-is-a-number-is-refused',
      post({ q: 123456789 }),
    ),
    step(
      47,
      'post-with-a-text-of-121-characters-is-refused',
      post({ q: 'a'.repeat(121) }),
    ),
    step(
      48,
      'post-with-a-limit-of-zero-is-refused',
      post({ q: MEMBER_1, limit: 0 }),
    ),
    step(
      49,
      'post-with-a-limit-that-is-not-a-whole-number-is-refused',
      post({ q: MEMBER_1, limit: 2.5 }),
    ),
    step(
      50,
      'post-with-a-limit-that-is-text-is-refused',
      post({ q: MEMBER_1, limit: '5' }),
    ),
    step(
      51,
      'post-with-a-limit-of-25-is-cut-to-20',
      post({ q: MEMBER_1, limit: 25 }),
    ),
    step(
      52,
      'post-with-an-unknown-key-is-refused',
      post({ q: MEMBER_1, foo: 1 }),
    ),
    step(
      53,
      'post-with-a-text-of-blanks-is-refused-by-the-search',
      post({ q: '   ' }),
    ),
    step(
      54,
      'post-with-a-control-character-in-the-text-is-refused-by-the-search',
      post({ q: 'ORD-1001\u0001' }),
    ),
    step(
      55,
      'post-with-a-limit-of-null-reads-as-the-default',
      post({ q: MEMBER_1, limit: null }),
    ),
    step(56, 'get-with-a-delete-character-in-the-text-is-refused', {
      method: 'GET',
      path: `${PATH}?q=ORD-1001%7F`,
    }),
    step(
      70,
      'get-of-free-text-is-no-kind-of-search-and-reads-nothing',
      find('hello world'),
    ),
    step(71, 'get-of-three-digits-is-only-a-partner-record', find('123')),
    step(
      72,
      'get-of-eight-digits-is-a-phone-a-partner-record-and-an-order-number',
      find('12345678'),
    ),
    step(73, 'get-of-a-date-is-read-as-a-phone-number', find('2026-11-10')),
    step(74, 'get-of-pattern-characters-is-no-kind-of-search', find('.*')),
    step(
      75,
      'get-of-an-email-with-no-dot-after-the-at-sign-is-no-kind-of-search',
      find('main.synthetic-1@example'),
    ),
    step(
      76,
      'get-of-an-order-number-shape-nobody-has-is-searched-and-finds-nothing',
      find('ORD-9999'),
    ),
    step(
      77,
      'get-of-a-tap-reference-with-a-bad-id-is-no-kind-of-search',
      find('t_zzzz'),
    ),
    step(
      78,
      'get-of-a-nineteen-digit-number-is-only-an-order-number',
      find('1234567890123456789'),
    ),
    step(
      79,
      'get-of-sixteen-digits-is-a-partner-record-and-an-order-number',
      find('1234567890123456'),
    ),
    step(
      81,
      'get-of-fifteen-digits-is-a-phone-a-partner-record-and-an-order-number',
      find('123456789012345'),
    ),
    step(80, 'get-of-seven-digits-is-not-a-phone', find('1234567')),
    step(
      100,
      'get-of-a-member-id-shows-the-member-and-every-row-linked-to-them',
      find(MEMBER_1),
    ),
    step(
      101,
      'get-of-an-id-no-row-has-shows-nothing',
      find(hexId(KIND.user, 998)),
    ),
    step(
      102,
      'get-of-an-email-shows-the-member-with-the-email-masked',
      find('main.synthetic-1@example.invalid'),
    ),
    step(
      103,
      'get-of-an-email-typed-in-capitals-finds-the-lower-case-one',
      find('MAIN.SYNTHETIC-1@EXAMPLE.INVALID'),
    ),
    step(
      104,
      'get-of-an-email-typed-in-lower-case-does-not-find-one-stored-in-capitals',
      find('mixed.case.synthetic-9@example.invalid'),
    ),
    step(
      105,
      'get-of-an-email-typed-as-it-is-stored-in-capitals-finds-it',
      find('Mixed.Case.Synthetic-9@Example.invalid'),
    ),
    step(
      106,
      'get-of-part-of-an-email-finds-nothing',
      find('main.synthetic-1@example.invali'),
    ),
    step(
      107,
      'get-of-a-phone-number-as-stored-finds-the-member-by-mobile',
      find('0001000001'),
    ),
    step(
      108,
      'get-of-a-phone-number-typed-with-spaces-finds-the-member-by-the-compact-form',
      find('000 100 0001'),
    ),
    step(
      109,
      'get-of-a-verified-international-number-finds-the-member-by-it',
      find('+66000100901'),
    ),
    step(
      110,
      'get-of-an-international-number-typed-with-spaces-finds-the-member',
      find('+66 000 100 901'),
    ),
    step(
      111,
      'get-of-a-phone-number-stored-with-dashes-and-typed-so-finds-the-member',
      find('000-100-0010'),
    ),
    step(
      112,
      'get-of-a-conversion-id-shows-the-record-and-the-chain-of-its-member',
      find('640240001'),
    ),
    step(
      113,
      'get-of-a-52-bit-id-stored-as-a-number-finds-the-record',
      find('9007199254740991'),
    ),
    step(
      114,
      'get-of-a-52-bit-id-stored-as-text-finds-nothing-because-the-store-casts-the-typed-id-to-a-number',
      find('9007199254740990'),
    ),
    step(
      115,
      'get-of-a-claim-id-shows-the-claim-its-member-and-the-record-it-links',
      find(CLAIM_1),
    ),
    step(116, 'get-of-a-tap-id-shows-the-tap-and-its-member', find(TAP_1)),
    step(
      117,
      'get-of-a-tap-reference-shows-the-tap-and-its-member',
      find(`t_${TAP_1}`),
    ),
    step(
      118,
      'get-of-a-tap-reference-in-capitals-finds-the-same-tap',
      find(`T_${TAP_1.toUpperCase()}`),
    ),
    step(
      119,
      'get-of-the-id-of-a-tap-with-no-member-is-a-chain-with-no-member-for-head-office',
      find(TAP_4),
    ),
    step(
      120,
      'get-of-a-payout-id-shows-the-payout-and-its-member',
      find(PAYOUT_1),
    ),
    step(
      121,
      'get-of-a-member-with-a-username-that-is-the-email-local-part-masks-both',
      find('otp.synthetic-5@example.invalid'),
    ),
    step(
      122,
      'get-of-a-member-with-a-username-that-is-an-email-masks-it',
      find('six.synthetic-6@example.invalid'),
    ),
    step(
      123,
      'get-of-a-member-with-a-username-that-is-a-phone-number-masks-it',
      find('seven.synthetic-7@example.invalid'),
    ),
    step(
      124,
      'get-of-a-member-with-a-phone-and-no-email-or-username',
      find('0001000008'),
    ),
    step(
      125,
      'get-of-a-member-with-no-market-for-head-office',
      find('legacy.synthetic-4@example.invalid'),
    ),
    step(
      126,
      'get-of-a-vietnam-member-for-head-office',
      find('vn.synthetic-3@example.invalid'),
    ),
    step(
      127,
      'get-of-a-phone-number-typed-with-dashes-finds-the-member-by-the-compact-form',
      find('000-100-0001'),
    ),
    step(
      128,
      'get-of-a-member-id-typed-in-capitals-finds-the-same-member',
      find(MEMBER_1.toUpperCase()),
    ),
    step(
      140,
      'get-of-an-order-number-two-members-share-shows-both-chains-and-the-other-market-for-head-office',
      find('ORD-1001'),
    ),
    step(
      141,
      'get-of-an-order-number-typed-in-lower-case-with-spaces-finds-the-same',
      find(' ord-1001 '),
    ),
    step(
      142,
      'get-of-an-order-number-with-a-dot-does-not-read-it-as-any-character',
      find('ORD.1001'),
    ),
    step(
      143,
      'get-of-a-shopee-order-finds-the-record-by-its-order-part',
      find('SHP-2002'),
    ),
    step(
      144,
      'get-of-a-shopee-checkout-id-is-a-key-and-not-the-order-so-finds-nothing',
      find('CHK-2002'),
    ),
    step(145, 'get-of-a-trip-booking-id-finds-the-record', find('BK-3003')),
    step(146, 'get-of-a-trip-booking-type-is-no-order-number', find('hotel')),
    step(
      147,
      'get-of-the-key-of-a-quest-prize-finds-nothing-because-a-prize-is-never-an-order',
      find('ORD-5005'),
    ),
    step(
      148,
      'get-of-an-order-typed-in-a-claim-with-spaces-finds-the-claim-and-the-record-it-links',
      find('ORD-4004'),
    ),
    step(
      149,
      'get-of-an-order-stored-with-no-key-is-found-by-the-claim-trace-and-the-miss-is-logged',
      find('ORD-7007'),
    ),
    step(
      150,
      'get-of-an-order-with-a-stale-key-and-no-claim-finds-nothing',
      find('ORD-7008'),
    ),
    step(151, 'get-of-a-legacy-claim-number-finds-the-claim', find('LEG-9009')),
    step(152, 'get-of-a-rejected-claim-with-no-shop-name', find('REJ-9999')),
    step(
      153,
      'get-of-a-claim-with-no-member-shows-the-claim-alone-and-marks-the-result-cut-for-the-record-of-another-member',
      find('NOUSER-6006'),
    ),
    step(
      154,
      'get-of-a-claim-whose-member-has-no-record-says-the-member-is-missing',
      find('GONE-7007'),
    ),
    step(
      155,
      'get-of-a-vietnam-members-claim-for-head-office',
      find('VN-5005'),
    ),
    step(
      156,
      'get-of-an-order-number-with-limit-1-shows-one-chain-and-says-truncated',
      find('ORD-1001', '1'),
    ),
    step(
      157,
      'get-of-an-order-number-with-limit-2-shows-two-chains-and-says-truncated',
      find('ORD-1001', '2'),
    ),
    step(
      180,
      'get-of-a-thailand-member-for-a-thailand-admin-shows-the-chain',
      find(MEMBER_1),
      { caller: { scope: TH_SCOPE } },
    ),
    step(
      181,
      'get-of-a-thailand-member-for-a-vietnam-admin-shows-nothing',
      find(MEMBER_1),
      { caller: { scope: VN_SCOPE } },
    ),
    step(
      182,
      'get-of-a-vietnam-member-for-a-thailand-admin-shows-nothing',
      find(userHex(3)),
      { caller: { scope: TH_SCOPE } },
    ),
    step(
      183,
      'get-for-an-admin-with-no-countries-reads-nothing-and-says-what-was-searched',
      find(MEMBER_1),
      { caller: { scope: NO_COUNTRY_SCOPE } },
    ),
    step(
      184,
      'get-for-an-admin-whose-region-has-no-countries-reads-nothing',
      find(MEMBER_1),
      { caller: { scope: UNKNOWN_REGION_SCOPE } },
    ),
    step(
      185,
      'get-of-a-member-for-a-region-admin-shows-the-chain',
      find(MEMBER_1),
      { caller: { scope: SEA_REGION_SCOPE } },
    ),
    step(
      186,
      'get-of-an-order-number-two-members-share-for-a-thailand-admin-leaves-out-the-vietnam-rows',
      find('ORD-1001'),
      { caller: { scope: TH_SCOPE } },
    ),
    step(
      187,
      'get-of-an-order-number-for-a-vietnam-admin-shows-only-the-vietnam-chain',
      find('ORD-1001'),
      { caller: { scope: VN_SCOPE } },
    ),
    step(
      188,
      'get-of-an-order-number-for-a-region-admin-shows-every-market-of-the-region',
      find('ORD-1001'),
      { caller: { scope: SEA_REGION_SCOPE } },
    ),
    step(
      189,
      'get-of-a-claim-id-of-a-vietnam-member-for-a-thailand-admin-shows-nothing',
      find(hexId(KIND.claim, 5)),
      { caller: { scope: TH_SCOPE } },
    ),
    step(
      190,
      'get-of-a-tap-id-with-no-member-for-a-thailand-admin-shows-nothing',
      find(TAP_4),
      { caller: { scope: TH_SCOPE } },
    ),
    step(
      191,
      'get-of-a-vietnam-payout-id-for-a-thailand-admin-shows-nothing',
      find(hexId(KIND.payout, 6)),
      { caller: { scope: TH_SCOPE } },
    ),
    step(
      192,
      'get-of-a-payout-id-with-no-market-for-a-thailand-admin-reads-it-as-thailand',
      find(hexId(KIND.payout, 3)),
      { caller: { scope: TH_SCOPE } },
    ),
    step(
      193,
      'get-of-a-payout-id-of-a-thailand-member-in-the-vietnam-market-for-a-thailand-admin-shows-nothing',
      find(hexId(KIND.payout, 7)),
      { caller: { scope: TH_SCOPE } },
    ),
    step(
      194,
      'get-of-an-order-linked-by-a-claim-with-no-member-for-a-thailand-admin-shows-nothing',
      find('NOUSER-6006'),
      { caller: { scope: TH_SCOPE } },
    ),
    step(
      195,
      'get-of-a-claim-with-a-missing-member-for-a-thailand-admin-shows-nothing',
      find('GONE-7007'),
      { caller: { scope: TH_SCOPE } },
    ),
    step(
      196,
      'get-of-an-order-an-in-scope-claim-links-to-an-untagged-record-for-a-thailand-admin-shows-the-record',
      find('ORD-4004'),
      { caller: { scope: TH_SCOPE } },
    ),
    step(
      197,
      'get-of-a-conversion-id-with-no-market-for-a-thailand-admin-reads-it-as-thailand',
      find(String(640240000 + 10)),
      { caller: { scope: TH_SCOPE } },
    ),
    step(
      198,
      'get-of-a-conversion-id-in-the-vietnam-market-for-a-thailand-admin-shows-nothing',
      find(String(640240000 + 11)),
      { caller: { scope: TH_SCOPE } },
    ),
    step(
      200,
      'get-of-a-member-id-for-a-viewer-shows-the-compensations-of-the-member-only',
      find(MEMBER_1),
      { caller: { role: 'viewer' } },
    ),
    step(
      201,
      'get-with-no-member-to-expand-for-a-custom-role-has-no-compensation-flag',
      find('NOUSER-6006'),
      { caller: { role: 'finance-team', permissions: FOUR_PERMISSIONS } },
    ),
    step(
      202,
      'get-of-an-email-for-a-custom-role-says-compensations-are-hidden',
      find('main.synthetic-1@example.invalid'),
      { caller: { role: 'finance-team', permissions: FOUR_PERMISSIONS } },
    ),
    step(
      203,
      'get-of-a-member-with-no-compensation-shows-an-empty-list',
      find('vn.synthetic-3@example.invalid'),
    ),
    step(
      280,
      'get-of-a-record-whose-member-id-and-tap-id-are-not-ids-shows-a-chain-with-no-member-and-no-tap',
      find('640240040'),
      {
        setup: withExtra('conversions', () => [
          conversionRow(40, {
            user_id: 'not-an-object-id',
            tap_id: 'not-a-tap-id',
          }),
        ]),
      },
    ),
    step(
      281,
      'get-of-a-member-with-a-record-with-no-id-or-status-and-purchase-times-that-are-text-or-not-a-date',
      find(MEMBER_1),
      {
        setup: withExtra('conversions', () => [
          conversionRow(41, {
            conversion_id: undefined,
            conversion_status: undefined,
            datetime_conversion: '2026-10-30T05:00:00.000Z',
          }),
          conversionRow(42, { datetime_conversion: 'not a date' }),
        ]),
      },
    ),
    step(
      282,
      'get-of-a-member-with-claims-whose-dates-are-text-a-number-and-not-a-date',
      find(MEMBER_1),
      {
        setup: withExtra('mission_orders', () => [
          claimRow(40, {
            purchase_date: '2026-10-30T05:00:00.000Z',
            createdAt: 'not a date',
          }),
          claimRow(43, { purchase_date: 1762836000000 }),
        ]),
      },
    ),
    step(
      285,
      'get-of-a-member-with-an-email-that-has-no-at-sign-shows-none-for-the-email',
      find('0001000011'),
    ),
    step(
      286,
      'get-of-a-member-with-a-username-and-no-email-keeps-the-username',
      find('0001000012'),
    ),
    step(
      287,
      'get-of-a-claim-whose-typed-order-number-is-not-an-order-number-traces-nothing',
      find(hexId(KIND.claim, 42)),
      {
        setup: withExtra('mission_orders', () => [
          claimRow(42, { order_id: 'no order yet' }),
        ]),
      },
    ),
    step(
      220,
      'get-of-a-member-with-11-conversions-shows-ten-and-says-truncated',
      find(MEMBER_1),
      {
        setup: withExtra('conversions', () =>
          many(3, 200, (n) =>
            conversionRow(n, {
              datetime_conversion: at(
                `2026-10-${String(n - 189).padStart(2, '0')}T05:00:00.000Z`,
              ),
            }),
          ),
        ),
      },
    ),
    step(
      221,
      'get-of-a-member-with-11-claims-shows-ten-and-says-truncated',
      find(MEMBER_1),
      {
        setup: withExtra('mission_orders', () =>
          many(6, 200, (n) =>
            claimRow(n, {
              createdAt: at(
                `2026-10-${String(n - 189).padStart(2, '0')}T05:00:00.000Z`,
              ),
            }),
          ),
        ),
      },
    ),
    step(
      222,
      'get-of-a-member-with-11-taps-shows-ten-and-says-truncated',
      find(MEMBER_1),
      {
        setup: withExtra('tracking_taps', () =>
          many(9, 200, (n) =>
            tapRow(n, {
              occurred_at: at(
                `2026-10-${String(n - 189).padStart(2, '0')}T04:00:00.000Z`,
              ),
            }),
          ),
        ),
      },
    ),
    step(
      223,
      'get-of-a-member-with-11-payouts-shows-ten-and-says-truncated',
      find(MEMBER_1),
      {
        setup: withExtra('withdraws', () =>
          many(6, 200, (n) =>
            payoutRow(n, 1, {
              createdAt: at(
                `2026-10-${String(n - 189).padStart(2, '0')}T03:00:00.000Z`,
              ),
            }),
          ),
        ),
      },
    ),
    step(
      224,
      'get-of-a-member-with-11-compensations-shows-ten-and-says-truncated',
      find(MEMBER_1),
      {
        setup: withExtra('wallet_adjustments', () =>
          many(8, 200, (n) =>
            compensationRow(n, 1, {
              createdAt: at(
                `2026-10-${String(n - 189).padStart(2, '0')}T05:00:00.000Z`,
              ),
            }),
          ),
        ),
      },
    ),
    step(
      230,
      'get-of-two-members-whose-conversions-fill-the-read-says-truncated-though-each-chain-shows-all-ten',
      find('ORD-CAP-01'),
      { setup: capWorld('conversions', 10, 10) },
    ),
    step(
      231,
      'get-of-two-members-whose-conversions-leave-the-read-one-short-says-not-truncated',
      find('ORD-CAP-01'),
      { setup: capWorld('conversions', 10, 9) },
    ),
    step(
      232,
      'get-of-two-members-whose-claims-fill-the-read-says-truncated',
      find('ORD-CAP-01'),
      { setup: capWorld('mission_orders', 10, 10) },
    ),
    step(
      233,
      'get-of-two-members-whose-taps-fill-the-read-says-truncated',
      find('ORD-CAP-01'),
      { setup: capWorld('tracking_taps', 10, 10) },
    ),
    step(
      234,
      'get-of-two-members-whose-payouts-fill-the-read-says-truncated',
      find('ORD-CAP-01'),
      { setup: capWorld('withdraws', 10, 10) },
    ),
    step(
      235,
      'get-of-two-members-whose-compensations-fill-the-read-says-truncated',
      find('ORD-CAP-01'),
      { setup: capWorld('wallet_adjustments', 10, 10) },
    ),
    step(
      236,
      'get-of-two-members-whose-compensations-would-fill-the-read-for-a-custom-role-reads-none-and-says-not-truncated',
      find('ORD-CAP-01'),
      {
        caller: { role: 'finance-team', permissions: FOUR_PERMISSIONS },
        setup: capWorld('wallet_adjustments', 10, 10),
      },
    ),
    step(
      240,
      'get-of-an-order-that-names-21-members-follows-20-and-says-truncated',
      find('ORD-CAP-02', '20'),
      { setup: seedMembers(20) },
    ),
    step(
      241,
      'get-of-an-order-that-names-20-members-follows-all-and-says-not-truncated',
      find('ORD-CAP-02', '20'),
      { setup: seedMembers(19) },
    ),
    step(
      242,
      'get-of-a-claim-that-links-21-partner-records-reads-the-first-20-ids',
      find('LNK-2121'),
      {
        setup: together(
          withExtra('mission_orders', () => [
            claimRow(760, {
              user_id: undefined,
              order_id: 'LNK-2121',
              createdAt: at('2026-10-02T05:00:00.000Z'),
              partner_record_conversion_ids: Array.from(
                { length: 21 },
                (_, i) => String(640240901 + i),
              ),
            }),
          ]),
          withExtra('conversions', () => [
            conversionRow(901, {
              user_id: undefined,
              adv_sub2: 'LNK-0901',
              datetime_conversion: at('2026-10-02T05:00:00.000Z'),
            }),
            conversionRow(921, {
              user_id: undefined,
              adv_sub2: 'LNK-0921',
              datetime_conversion: at('2026-10-02T06:00:00.000Z'),
            }),
          ]),
        ),
      },
    ),
    step(
      245,
      'get-of-an-order-20-records-carry-reads-20-keyed-rows-and-says-truncated',
      find('ORD-CAP-03', '20'),
      { setup: keyedRecords(20) },
    ),
    step(
      246,
      'get-of-an-order-19-records-carry-reads-19-keyed-rows-and-says-not-truncated',
      find('ORD-CAP-03', '20'),
      { setup: keyedRecords(19) },
    ),
    step(
      248,
      'get-of-an-order-one-member-has-three-keyed-records-of-with-limit-2-says-truncated',
      find('ORD-CAP-04', '2'),
      { setup: oneMembersKeyedRecords(3) },
    ),
    step(
      249,
      'get-of-an-order-one-member-has-three-keyed-records-of-with-limit-3-says-not-truncated',
      find('ORD-CAP-04', '3'),
      { setup: oneMembersKeyedRecords(3) },
    ),
    step(
      288,
      'get-of-a-claimed-order-whose-record-is-in-another-market-for-a-thailand-admin-leaves-the-record-out',
      find('ORD-7009'),
      { caller: { scope: TH_SCOPE }, setup: claimedOrderInAnotherMarket },
    ),
    step(
      289,
      'get-of-a-claimed-order-whose-record-is-in-another-market-for-head-office-finds-it-by-the-claim-trace-and-logs-the-miss',
      find('ORD-7009'),
      { setup: claimedOrderInAnotherMarket },
    ),
    step(
      247,
      'get-of-an-order-six-claims-name-traces-five-of-them',
      find('TRC-0000', '20'),
      {
        setup: withExtra('mission_orders', () =>
          many(6, 700, (n) =>
            claimRow(n, {
              order_id: 'TRC-0000',
              createdAt: at(
                `2026-10-01T05:${String(n - 690).padStart(2, '0')}:00.000Z`,
              ),
            }),
          ),
        ),
      },
    ),
    step(
      244,
      'get-of-an-order-whose-claimant-holds-six-unkeyed-records-logs-six-misses-and-lists-five',
      find('MIS-0606', '20'),
      {
        setup: together(
          withExtra('users', () => [memberRow(34)]),
          withExtra('mission_orders', () =>
            many(6, 720, (n) =>
              claimRow(n, {
                user_id: userId(34),
                order_id: 'MIS-0606',
                createdAt: at(
                  `2026-10-03T05:${String(n - 700).padStart(2, '0')}:00.000Z`,
                ),
              }),
            ),
          ),
          withExtra('conversions', () =>
            many(6, 930, (n) =>
              conversionRow(n, {
                user_id: userId(34),
                adv_sub2: 'MIS-0606',
                datetime_conversion: at(
                  `2026-10-03T05:${String(n - 900).padStart(2, '0')}:00.000Z`,
                ),
              }),
            ),
          ),
        ),
      },
    ),
    step(
      261,
      'get-when-the-order-key-read-fails-says-the-key-is-unavailable',
      find('ORD-1001'),
      { hooks: failSql(/ANY\(order_number_keys\)/i) },
    ),
    step(
      262,
      'get-when-the-order-key-read-fails-with-something-that-is-not-an-error-logs-unknown',
      find('ORD-1001'),
      { hooks: failSql(/ANY\(order_number_keys\)/i, 'refused') },
    ),
    step(
      263,
      'get-when-the-claim-seed-read-fails-no-chain-is-matched-by-claim-number-and-no-flag-is-set-because-the-seed-read-answers-undefined',
      find('ORD-1001'),
      { hooks: failSql(/FROM\s+"?mission_orders"?[\s\S]*order_id/i) },
    ),
    step(
      264,
      'get-when-the-claims-of-the-members-read-fails-says-claims-are-unavailable',
      find(MEMBER_1),
      { hooks: failSql(/FROM\s+"?mission_orders"?[\s\S]*user_id\s*=\s*ANY/i) },
    ),
    step(
      266,
      'get-when-a-claim-read-fails-with-something-that-is-not-an-error-logs-unknown',
      find(MEMBER_1),
      {
        hooks: failSql(
          /FROM\s+"?mission_orders"?[\s\S]*user_id\s*=\s*ANY/i,
          'refused',
        ),
      },
    ),
    step(
      268,
      'get-when-the-member-tap-read-fails-says-taps-are-unavailable',
      find('main.synthetic-1@example.invalid'),
      { hooks: failSql(/FROM\s+"?tracking_taps"?/i) },
    ),
    step(
      269,
      'get-when-the-member-tap-read-fails-with-something-that-is-not-an-error-logs-unknown',
      find('main.synthetic-1@example.invalid'),
      { hooks: failSql(/FROM\s+"?tracking_taps"?/i, 'refused') },
    ),
    step(
      270,
      'get-when-the-compensation-read-fails-says-compensations-are-unavailable',
      find(MEMBER_1),
      { hooks: failSql(/FROM\s+"?wallet_adjustments"?/i) },
    ),
    step(
      271,
      'get-when-the-compensation-read-fails-with-something-that-is-not-an-error-logs-unknown',
      find(MEMBER_1),
      { hooks: failSql(/FROM\s+"?wallet_adjustments"?/i, 'refused') },
    ),
    step(
      300,
      'get-when-the-member-read-fails',
      find('main.synthetic-1@example.invalid'),
      { hooks: failSql(/FROM\s+"?users"?/i) },
    ),
    step(
      301,
      'get-when-the-read-of-the-members-the-rows-belong-to-fails',
      find(CLAIM_1),
      {
        hooks: failSql(
          (sql, params) =>
            /FROM\s+"?users"?/i.test(sql) &&
            JSON.stringify(params).includes(MEMBER_1),
        ),
      },
    ),
    step(302, 'get-when-the-partner-record-read-fails', find('640240001'), {
      hooks: failSql(/FROM\s+"?conversions"?/i),
    }),
    step(
      303,
      'get-when-the-conversions-of-the-members-read-fails',
      find(MEMBER_1),
      { hooks: failSql(/FROM\s+"?conversions"?[\s\S]*user_id\s*=\s*ANY/i) },
    ),
    step(
      304,
      'get-when-the-read-of-the-records-a-claim-links-fails',
      find(CLAIM_1),
      {
        hooks: failSql(/FROM\s+"?conversions"?[\s\S]*conversion_id\s*=\s*ANY/i),
      },
    ),
    step(305, 'get-when-the-trace-of-a-claimed-order-fails', find(CLAIM_1), {
      hooks: failSql(/FROM\s+"?conversions"?[\s\S]*adv_sub1\s*~\*/i),
    }),
    step(306, 'get-when-the-tap-seed-read-fails', find(TAP_1), {
      hooks: failSql(/FROM\s+"?tracking_taps"?/i),
    }),
    step(307, 'get-when-the-payout-seed-read-fails', find(PAYOUT_1), {
      hooks: failSql(/FROM\s+"?withdraws"?/i),
    }),
    step(
      308,
      'get-when-the-payouts-of-the-members-read-fails',
      find('main.synthetic-1@example.invalid'),
      { hooks: failSql(/FROM\s+"?withdraws"?/i) },
    ),
    step(
      400,
      'post-of-an-email-shows-the-member-with-the-email-masked',
      post({ q: 'main.synthetic-1@example.invalid' }),
    ),
    step(
      401,
      'post-of-an-order-number-two-members-share-shows-both-chains',
      post({ q: 'ORD-1001' }),
    ),
    step(
      402,
      'post-of-an-order-number-for-a-thailand-admin-leaves-out-the-vietnam-rows',
      post({ q: 'ORD-1001' }),
      { caller: { scope: TH_SCOPE } },
    ),
    step(
      403,
      'post-of-an-order-number-with-limit-1-says-truncated',
      post({ q: 'ORD-1001', limit: 1 }),
    ),
    step(
      404,
      'post-for-an-admin-with-no-countries-reads-nothing',
      post({ q: MEMBER_1 }),
      { caller: { scope: NO_COUNTRY_SCOPE } },
    ),
    step(
      405,
      'post-of-free-text-is-no-kind-of-search',
      post({ q: 'hello world' }),
    ),
    step(
      406,
      'post-of-a-claim-id-shows-the-claim-and-its-member',
      post({ q: CLAIM_1 }),
    ),
    step(
      407,
      'post-of-a-tap-reference-shows-the-tap',
      post({ q: `t_${TAP_1}` }),
    ),
    step(
      408,
      'post-of-a-phone-number-with-spaces-finds-the-member',
      post({ q: '000 100 0001' }),
    ),
    step(
      409,
      'post-with-the-text-padded-with-blanks-searches-the-trimmed-text',
      post({ q: '  ORD-1001  ' }),
    ),
  ];

  it('gives every step its own number', () => {
    const numbers = STEPS.map((one) => one.n);
    expect(new Set(numbers).size).toBe(numbers.length);
  });

  for (const one of STEPS) {
    const name = `${String(one.n).padStart(3, '0')}-${one.slug}`;
    it(name, async () => {
      resetCaller();
      Object.assign(caller, structuredClone(one.caller ?? {}));
      const undo = await one.setup?.();
      try {
        await replayAdminF6HttpStep({
          pool,
          httpServer: app!.getHttpServer(),
          dir: DIR,
          name,
          req: one.request,
          replayed,
          schema: SCHEMA,
          hooks: one.hooks,
          logsEffect: everyLogEffect(),
          normalizeLiveEffects: (effects) => {
            const rows = (effects.admin_activity_events ?? []) as Array<
              Record<string, unknown>
            >;
            effects.activity = rows.map((row) => ({
              ...row,
              expire_at: 'occurred_at + 365 days',
            }));
            delete effects.admin_activity_events;
            const logs = effects.logs as Array<{
              via: string;
              args: unknown[];
            }>;
            for (const entry of logs) {
              if (!Array.isArray(entry.args)) continue;
              entry.args = entry.args.map((arg) =>
                typeof arg === 'string'
                  ? arg
                      .replace(
                        'Error: a statement on the test database failed: P0001 (class P0)',
                        'MongoServerError: Document failed validation',
                      )
                      .replace(
                        'a statement on the test database failed: P0001 (class P0)',
                        'Document failed validation',
                      )
                  : arg,
              );
            }
          },
        });
      } finally {
        if (undo) await undo();
        jest.setSystemTime(NOW);
      }
    });
  }

  it('has no chain that holds a value the search must never return', () => {
    const chains = readdirSync(DIR)
      .filter((file) => file.endsWith('.json'))
      .map((file) => {
        const answer = (
          JSON.parse(readFileSync(path.join(DIR, file), 'utf8')) as {
            response: { body: { chains?: unknown } };
          }
        ).response.body;
        return { file, text: JSON.stringify(answer.chains ?? null) };
      });
    expect(chains.length).toBeGreaterThan(50);
    expect(
      chains
        .filter(({ text }) =>
          NEVER_RETURNED.some((value) => text.includes(value)),
        )
        .map(({ file }) => file),
    ).toEqual([]);
  });
});
