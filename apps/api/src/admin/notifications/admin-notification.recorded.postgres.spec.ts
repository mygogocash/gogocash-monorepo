import path from 'node:path';

import { Module } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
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
import { DataAccessModule } from 'src/data-access/data-access.module';
import { postgresTestSkipReason } from 'src/test-support/local-postgres';
import {
  RECORDED_HQ_ADMIN,
  type RecordedRequest,
} from 'src/test-support/recorded-response';

import { AdminNotificationController } from './admin-notification.controller';
import { ADMIN_NOTIFICATION_PORT_PROVIDER } from './admin-notification.mongo.adapter';
import { AdminNotificationService } from './admin-notification.service';
import { loggedLines } from './testing/recorded-commands';

const SCHEMA = 'public';
const DIR = path.resolve(
  __dirname,
  '../../test-support/recorded/admin-notifications',
);

/**
 * Pure-PG19 mirror of `admin-notification.recorded.mongo.spec.ts` (#6424 F6).
 *
 * BSON/Mongo-only behaviors recorded in `NOT_POSTGRES`:
 * - `078`–`085`, `088`: MongoDB legacy single-column unique index
 *   (`uniq_admin_notification_read_item`) drop/rebuild and `bulkWrite` E11000
 *   retry semantics (`0052_admin_activity_roles_scope_and_brand_grouping.sql`
 *   creates `uniq_admin_notification_read_item_admin` on day 1, and
 *   `PostgresAdminNotificationAdapter.markRead` uses `ON CONFLICT DO NOTHING`).
 *   Write error/text/refusal handling is covered by `086`, `087`, and `089`.
 */
const NOT_POSTGRES = new Set<string>([
  '078-read-by-a-second-admin-drops-the-legacy-index-and-marks-the-key.json',
  '079-read-by-a-second-admin-counts-the-key-written-before-the-duplicate-and-the-retry.json',
  '080-read-by-a-second-admin-when-the-retry-meets-the-legacy-index-again-counts-the-first-write-only.json',
  '081-read-by-a-second-admin-when-the-index-ensure-fails-counts-the-first-write-only.json',
  '082-read-by-a-second-admin-when-the-index-ensure-throws-text-counts-the-first-write-only.json',
  '083-read-by-a-second-admin-builds-the-compound-index-when-only-the-legacy-one-exists.json',
  '084-read-by-a-second-admin-with-an-unknown-unique-index-retries-once-and-counts-the-first-write-only.json',
  '085-read-when-the-first-write-fails-with-a-duplicate-code-and-no-result-retries-and-counts-the-retry.json',
  '088-read-by-a-second-admin-when-the-retry-is-refused-by-the-store-answers-500.json',
]);

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePg = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[admin-notification.recorded.postgres.spec] skipped: ${skipReason}`,
  );
}

const FakeConnModule = createAdminF6FakeConnectionModule();

@Module({
  imports: [FakeConnModule, DataAccessModule, AdminScopeModule],
  controllers: [AdminNotificationController],
  providers: [
    AdminNotificationService,
    ADMIN_NOTIFICATION_PORT_PROVIDER,
    RolesGuard,
  ],
})
class AdminNotificationPostgresModule {}

const NOW = Date.parse('2026-11-15T05:00:00.000Z');
const ago = (hours: number) => new Date(NOW - hours * 3_600_000);

const hexId = (prefix: string, n: number) =>
  `${prefix}${String(n).padStart(24 - prefix.length, '0')}`;
const withdrawId = (n: number) => new Types.ObjectId(hexId('6402a1', n));
const offerId = (n: number) => new Types.ObjectId(hexId('6402b2', n));
const conversionId = (n: number) => new Types.ObjectId(hexId('6402c3', n));
const claimId = (n: number) => new Types.ObjectId(hexId('6402d4', n));
const userId = (n: number) => new Types.ObjectId(hexId('6402e5', n));
const reservationId = (n: number) =>
  `${'0'.repeat(61)}${String(n).padStart(3, '0')}`;

const key = (prefix: 'w' | 'o' | 's' | 'c' | 'm', id: unknown) =>
  `${prefix}:${String(id)}`;

const ME = 'recorder-admin';
const OTHER = 'other-admin';
type Row = Record<string, unknown>;

const WITHDRAWALS: Row[] = [
  {
    _id: withdrawId(1),
    user_id: userId(1),
    status: 'pending',
    amount_net: 1234.5678,
    currency: 'THB',
    method: 'bank',
    market: 'TH',
    createdAt: ago(1),
  },
  {
    _id: withdrawId(2),
    user_id: userId(2),
    status: 'pending',
    amount_net: 99.999,
    currency: 'THB',
    method: 'bank',
    market: 'VN',
    createdAt: ago(48),
  },
  {
    _id: withdrawId(3),
    user_id: userId(3),
    status: 'pending',
    currency: 'THB',
    method: 'bank',
    createdAt: ago(30),
  },
  {
    _id: withdrawId(4),
    status: 'pending',
    amount_net: 0.5,
    currency: '',
    method: 'bank',
    market: 'TH',
    createdAt: ago(10),
  },
  {
    _id: withdrawId(5),
    user_id: userId(4),
    status: 'pending',
    amount_net: 250,
    currency: 'THB',
    method: 'bank',
    market: 'TH',
    createdAt: ago(5),
  },
  {
    _id: withdrawId(6),
    user_id: userId(5),
    status: 'pending',
    amount_net: 40.4,
    method: 'bank',
    market: 'TH',
    createdAt: ago(7),
  },
  {
    _id: withdrawId(11),
    user_id: userId(1),
    status: 'paid',
    amount_net: 700,
    currency: 'THB',
    method: 'bank',
    market: 'TH',
    createdAt: ago(0.5),
  },
  {
    _id: withdrawId(12),
    user_id: userId(1),
    status: 'rejected',
    amount_net: 800,
    currency: 'THB',
    method: 'bank',
    market: 'TH',
    createdAt: ago(0.6),
  },
  {
    _id: withdrawId(13),
    user_id: userId(2),
    status: 'awaiting_payout_details',
    amount_net: 900,
    currency: 'THB',
    method: 'bank',
    market: 'VN',
    createdAt: ago(0.7),
  },
];

const OFFERS: Row[] = [
  {
    _id: offerId(1),
    offer_id: 8001,
    source: 'involve',
    status: 'pending_review',
    offer_name_display: 'Synthetic Shop 1',
    offer_name: 'Stored name 1',
    countries_iso: ['TH'],
    createdAt: ago(8),
  },
  {
    _id: offerId(2),
    offer_id: 8002,
    status: 'pending_review',
    offer_name_display: '   ',
    offer_name: 'Synthetic Shop 2',
    countries_iso: ['VN'],
    createdAt: ago(72),
  },
  {
    _id: offerId(3),
    offer_id: 8003,
    source: '  accesstrade  ',
    status: 'pending_review',
    partner_display_name: 'Synthetic Partner 3',
    is_global: true,
    createdAt: ago(20),
  },
  {
    _id: offerId(4),
    offer_id: 8004,
    source: 'involve',
    status: 'pending_review',
    countries_iso: ['GLOBAL'],
    createdAt: ago(15),
  },
  {
    _id: offerId(5),
    offer_id: 8005,
    source: 'involve',
    status: 'pending_review',
    offer_name_display: 'Synthetic Shop 5',
    countries_iso: ['SG'],
    createdAt: ago(90),
  },
  {
    _id: offerId(11),
    offer_id: 8011,
    source: 'involve',
    status: 'live',
    offer_name_display: 'Synthetic Live Shop',
    countries_iso: ['TH'],
    createdAt: ago(0.2),
  },
  {
    _id: offerId(12),
    offer_id: 8012,
    source: 'involve',
    status: 'rejected',
    offer_name_display: 'Synthetic Rejected Shop',
    countries_iso: ['TH'],
    createdAt: ago(0.3),
  },
];

const RESERVATIONS: Row[] = [
  {
    _id: reservationId(1),
    status: 'provider_started',
    offer_id: 5001,
    lease_expires_at: ago(3),
  },
  {
    _id: reservationId(2),
    status: 'provider_started',
    lease_expires_at: ago(120),
  },
  {
    _id: reservationId(3),
    status: 'provider_succeeded',
    offer_id: 5003,
    lease_expires_at: ago(0.1),
  },
];

const CONVERSIONS: Row[] = [
  {
    _id: conversionId(1),
    conversion_id: 700001,
    conversion_status: 'quarantined',
    flag_reason: 'unmatched_attribution',
    offer_name: 'Synthetic Merchant 1',
    datetime_conversion: ago(6),
  },
  {
    _id: conversionId(2),
    conversion_status: 'quarantined',
    flag_reason: 'unmatched_attribution',
    datetime_conversion: ago(36),
  },
  {
    _id: conversionId(6),
    conversion_id: '700006',
    conversion_status: 'quarantined',
    flag_reason: 'unmatched_attribution',
    offer_name: ' Synthetic Merchant 6 ',
  },
  {
    _id: conversionId(11),
    conversion_id: 700011,
    conversion_status: 'quarantined',
    flag_reason: 'duplicate_order',
    offer_name: 'Synthetic Merchant 11',
    datetime_conversion: ago(0.3),
  },
  {
    _id: conversionId(12),
    conversion_id: 700012,
    conversion_status: 'approved',
    flag_reason: 'unmatched_attribution',
    offer_name: 'Synthetic Merchant 12',
    datetime_conversion: ago(0.4),
  },
  {
    _id: conversionId(13),
    conversion_id: 700013,
    conversion_status: 'pending',
    offer_name: 'Synthetic Merchant 13',
    datetime_conversion: ago(0.5),
  },
];

const CLAIMS: Row[] = [
  {
    _id: claimId(1),
    status: 'pending',
    offer_name: 'Synthetic Claim Shop 1',
    createdAt: ago(12),
  },
  {
    _id: claimId(2),
    status: 'under_review',
    offer_name: 'Synthetic Claim Shop 2',
    createdAt: ago(18),
  },
  {
    _id: claimId(3),
    status: 'pending',
    createdAt: ago(60),
  },
  {
    _id: claimId(11),
    status: 'approved',
    offer_name: 'Synthetic Claim Shop 11',
    createdAt: ago(0.7),
  },
  {
    _id: claimId(12),
    status: 'rejected',
    offer_name: 'Synthetic Claim Shop 12',
    createdAt: ago(0.8),
  },
];

const USERS: Row[] = [
  {
    _id: userId(1),
    id_firebase: 'synthetic-firebase-1',
    username: 'synthetic-member-1',
    email: 'synthetic-1@example.invalid',
  },
  {
    _id: userId(2),
    id_firebase: 'synthetic-firebase-2',
    username: '  Synthetic Member 2  ',
    email: 'synthetic-2@example.invalid',
  },
  {
    _id: userId(4),
    id_firebase: 'synthetic-firebase-4',
    username: '   ',
    email: 'synthetic-4@example.invalid',
  },
  {
    _id: userId(5),
    id_firebase: 'synthetic-firebase-5',
    email: 'synthetic-5@example.invalid',
  },
  {
    _id: userId(9),
    id_firebase: 'synthetic-firebase-9',
    username: 'synthetic-member-9',
    email: 'synthetic-9@example.invalid',
  },
];

const readRow = (admin: string, itemKey: string, hoursAgo: number): Row => ({
  _id: new Types.ObjectId(
    `6402f${admin === ME ? 1 : 2}${'woscm'.indexOf(itemKey[0])}${itemKey.slice(-17)}`,
  ),
  item_key: itemKey,
  read_by_admin_id: admin,
  read_at: ago(hoursAgo),
});

const BASE_READS: Row[] = [
  readRow(ME, key('w', withdrawId(1)), 0.9),
  readRow(OTHER, key('o', offerId(1)), 0.8),
  readRow(ME, key('w', withdrawId(11)), 0.7),
];

const BULK = 50;
const extraWithdrawals = (): Row[] =>
  Array.from({ length: BULK }, (_, i) => ({
    _id: withdrawId(100 + i),
    status: 'pending',
    amount_net: 10 + i,
    currency: 'THB',
    method: 'bank',
    market: 'TH',
    createdAt: ago(200 + i),
  }));
const extraOffers = (): Row[] =>
  Array.from({ length: BULK }, (_, i) => ({
    _id: offerId(100 + i),
    offer_id: 9000 + i,
    source: 'involve',
    status: 'pending_review',
    offer_name_display: `Synthetic Bulk Shop ${i}`,
    countries_iso: ['TH'],
    createdAt: ago(200 + i),
  }));
const extraReservations = (): Row[] =>
  Array.from({ length: BULK }, (_, i) => ({
    _id: reservationId(100 + i),
    status: 'provider_started',
    offer_id: 7000 + i,
    lease_expires_at: ago(200 + i),
  }));
const extraConversions = (): Row[] =>
  Array.from({ length: BULK }, (_, i) => ({
    _id: conversionId(100 + i),
    conversion_id: 710000 + i,
    conversion_status: 'quarantined',
    flag_reason: 'unmatched_attribution',
    offer_name: `Synthetic Bulk Merchant ${i}`,
    datetime_conversion: ago(200 + i),
  }));
const extraClaims = (): Row[] =>
  Array.from({ length: BULK }, (_, i) => ({
    _id: claimId(100 + i),
    status: 'pending',
    offer_name: `Synthetic Bulk Claim ${i}`,
    createdAt: ago(200 + i),
  }));

const ROUTE = '/admin/notifications';
const get = (p: string): RecordedRequest => ({ method: 'GET', path: p });
const postRead = (body: unknown): RecordedRequest => ({
  method: 'POST',
  path: `${ROUTE}/read`,
  body,
});
const POST_READ_ALL: RecordedRequest = {
  method: 'POST',
  path: `${ROUTE}/read-all`,
};

const TH_SCOPE = { kind: 'country', countryCodes: ['TH'] };
const VN_SCOPE = { kind: 'country', countryCodes: ['VN'] };
const NO_COUNTRY_SCOPE = { kind: 'country', countryCodes: [] };
const UNKNOWN_REGION_SCOPE = { kind: 'region', regionIds: ['no-such-region'] };

type Undo = () => Promise<void> | void;
type Setup = () => Promise<Undo | void> | Undo | void;
type Step = {
  index: number;
  slug: string;
  request: RecordedRequest;
  setup?: Setup;
  hooks?: PgQueryHook[];
  skip?: boolean;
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

const toHex = (value: unknown): string =>
  value instanceof Types.ObjectId
    ? value.toHexString()
    : String(value).toLowerCase();

const failSql = (
  match: RegExp,
  reason: unknown = new Error('mongo down'),
): PgQueryHook[] => [
  {
    match,
    call: 1,
    instead: async () => {
      throw reason;
    },
  },
];

describePg('admin notification recorded parity (postgres 19)', () => {
  jest.setTimeout(120_000);

  let pg: AdminF6PostgresHandle | undefined;
  let pool: Pool;
  let app: Awaited<ReturnType<typeof startAdminF6HttpApp>>['app'] | undefined;
  let caller: Record<string, unknown>;
  let restoreEnv: (() => void) | undefined;
  const replayed = new Set<string>();
  let seedSeq = 0;

  const resetCaller = () => {
    for (const k of Object.keys(caller)) delete caller[k];
    Object.assign(caller, structuredClone(RECORDED_HQ_ADMIN));
  };

  async function insertWithdraws(rows: Row[]): Promise<void> {
    for (const row of rows) {
      seedSeq += 1;
      const absent: string[] = [];
      const hasUser = row.user_id instanceof Types.ObjectId;
      if (!hasUser) absent.push('user_id');
      if (row.amount_net === undefined) absent.push('amount_net');
      if (row.currency === undefined) absent.push('currency');
      await pool.query(
        `INSERT INTO "${SCHEMA}".withdraws (
           id, user_id, user_id_kind,
           amount_total, amount_net, amount_net_kind,
           percent_fee, status, status_kind,
           method, conversion_id, currency, currency_kind, idempotency_key,
           market, created_at, created_at_kind,
           stored_absent_keys
         ) VALUES (
           $1,$2,$3,
           0,$4,$5,
           0,$6,'string',
           $7,'{}'::bigint[],$8,$9,$10,
           $11,$12::timestamptz,'date',
           $13::text[]
         )`,
        [
          toHex(row._id),
          hasUser
            ? (row.user_id as Types.ObjectId).toHexString()
            : '000000000000000000000000',
          hasUser ? 'objectid' : 'absent',
          typeof row.amount_net === 'number' ? String(row.amount_net) : '0',
          row.amount_net === undefined ? 'absent' : 'number',
          String(row.status),
          String(row.method ?? 'bank'),
          typeof row.currency === 'string' ? row.currency : '',
          row.currency === undefined ? 'absent' : 'string',
          `notif-w-${seedSeq}`,
          typeof row.market === 'string' ? row.market : null,
          (row.createdAt as Date).toISOString(),
          absent.length ? absent : null,
        ],
      );
    }
  }

  async function insertOffers(rows: Row[]): Promise<void> {
    for (const row of rows) {
      await pool.query(
        `INSERT INTO "${SCHEMA}".offers (
           id, offer_id, status, offer_name, offer_name_display,
           partner_display_name, source, is_global, countries_iso,
           created_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::timestamptz)`,
        [
          toHex(row._id),
          Number(row.offer_id),
          String(row.status),
          typeof row.offer_name === 'string' ? row.offer_name : null,
          typeof row.offer_name_display === 'string'
            ? row.offer_name_display
            : null,
          typeof row.partner_display_name === 'string'
            ? row.partner_display_name
            : null,
          typeof row.source === 'string' ? row.source : null,
          typeof row.is_global === 'boolean' ? row.is_global : null,
          Array.isArray(row.countries_iso)
            ? JSON.stringify(row.countries_iso)
            : null,
          (row.createdAt as Date).toISOString(),
        ],
      );
    }
  }

  async function insertReservations(rows: Row[]): Promise<void> {
    for (const row of rows) {
      const hasOffer = typeof row.offer_id === 'number';
      await pool.query(
        `INSERT INTO "${SCHEMA}".affiliate_mint_reservations (
           id, status, offer_id, offer_id_kind, lease_expires_at, lease_expires_at_kind
         ) VALUES ($1,$2,$3,$4,$5::timestamptz,'value')`,
        [
          String(row._id),
          String(row.status),
          hasOffer ? String(row.offer_id) : null,
          hasOffer ? 'value' : null,
          (row.lease_expires_at as Date).toISOString(),
        ],
      );
    }
  }

  async function insertConversions(rows: Row[]): Promise<void> {
    for (const row of rows) {
      seedSeq += 1;
      const absent: string[] = [];
      let convNum = 900_000 + seedSeq;
      let convKind = 'number';
      let convRaw: string | null = null;
      if (row.conversion_id === undefined) {
        absent.push('conversion_id');
        convKind = 'absent';
      } else if (typeof row.conversion_id === 'string') {
        convKind = 'string';
        convRaw = JSON.stringify(row.conversion_id);
        convNum = Number(row.conversion_id) || convNum;
      } else {
        convNum = Number(row.conversion_id);
      }
      if (row.offer_name === undefined) absent.push('offer_name');
      let dtKind = 'date';
      if (row.datetime_conversion === undefined) {
        absent.push('datetime_conversion');
        dtKind = 'absent';
      }
      await pool.query(
        `INSERT INTO "${SCHEMA}".conversions (
           id, conversion_id, conversion_id_kind, conversion_id_raw,
           offer_id, offer_name, merchant_id,
           conversion_status, flag_reason,
           datetime_conversion, datetime_conversion_kind,
           currency, sale_amount, payout,
           stored_absent_keys
         ) VALUES (
           $1,$2,$3,$4::jsonb,
           0,$5,0,
           $6,$7,
           $8::timestamptz,$9,
           'THB',0,0,
           $10::text[]
         )`,
        [
          toHex(row._id),
          convNum,
          convKind,
          convRaw,
          typeof row.offer_name === 'string' ? row.offer_name : '',
          String(row.conversion_status),
          typeof row.flag_reason === 'string' ? row.flag_reason : null,
          row.datetime_conversion instanceof Date
            ? row.datetime_conversion.toISOString()
            : '2026-11-01T00:00:00.000Z',
          dtKind,
          absent.length ? absent : null,
        ],
      );
    }
  }

  async function insertClaims(rows: Row[]): Promise<void> {
    for (const row of rows) {
      await pool.query(
        `INSERT INTO "${SCHEMA}".mission_orders (
           id, offer_name, status, created_at, created_at_kind
         ) VALUES ($1,$2,$3,$4::timestamptz,'date')`,
        [
          toHex(row._id),
          typeof row.offer_name === 'string' ? row.offer_name : null,
          String(row.status),
          (row.createdAt as Date).toISOString(),
        ],
      );
    }
  }

  async function insertUsers(rows: Row[]): Promise<void> {
    for (const row of rows) {
      await pool.query(
        `INSERT INTO "${SCHEMA}".users (
           id, id_firebase, username, email, created_at, updated_at
         ) VALUES ($1,$2,$3,$4,$5::timestamptz,$5::timestamptz)`,
        [
          toHex(row._id),
          String(row.id_firebase),
          typeof row.username === 'string' ? row.username : null,
          String(row.email),
          ago(500).toISOString(),
        ],
      );
    }
  }

  const BUCKET_META = {
    withdrawals: {
      table: 'withdraws',
      seed: WITHDRAWALS,
      insert: insertWithdraws,
    },
    offers: { table: 'offers', seed: OFFERS, insert: insertOffers },
    reservations: {
      table: 'affiliate_mint_reservations',
      seed: RESERVATIONS,
      insert: insertReservations,
    },
    conversions: {
      table: 'conversions',
      seed: CONVERSIONS,
      insert: insertConversions,
    },
    claims: { table: 'mission_orders', seed: CLAIMS, insert: insertClaims },
  } as const;

  type Bucket = keyof typeof BUCKET_META;

  beforeAll(async () => {
    freezeAdminF6Clock(new Date(NOW));
    pg = await startAdminF6Postgres(SCHEMA, 8);
    pool = pg.pool;
    restoreEnv = applyEnvOverrides({
      DATA_STORE: 'postgres',
      POSTGRES_URL: pg.postgresUrl,
    });

    await insertWithdraws(WITHDRAWALS);
    await insertOffers(OFFERS);
    await insertReservations(RESERVATIONS);
    await insertConversions(CONVERSIONS);
    await insertClaims(CLAIMS);
    await insertUsers(USERS);

    const started = await startAdminF6HttpApp({
      pool,
      modules: [AdminNotificationPostgresModule],
      guards: [AuthAdminGuard],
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

  const asRole =
    (role: string): Setup =>
    () => {
      caller.role = role;
    };
  const withNoRole: Setup = () => {
    delete caller.role;
  };
  const withNoSubject: Setup = () => {
    delete caller.sub;
  };
  const asScope =
    (scope: Record<string, unknown>): Setup =>
    () => {
      caller.scope = scope;
    };
  const asAdmin =
    (sub: string): Setup =>
    () => {
      caller.sub = sub;
    };

  const withReads =
    (rows: Row[]): Setup =>
    async () => {
      for (const row of rows) {
        await pool.query(
          `INSERT INTO "${SCHEMA}".admin_notification_reads (
           id, item_key, read_by_admin_id, read_at
         ) VALUES ($1,$2,$3,$4::timestamptz)`,
          [
            toHex(row._id),
            String(row.item_key),
            String(row.read_by_admin_id),
            (row.read_at as Date).toISOString(),
          ],
        );
      }
    };

  const withExtra =
    (bucket: Bucket, buildRows: () => Row[]): Setup =>
    async () => {
      const added = buildRows();
      await BUCKET_META[bucket].insert(added);
      const ids = added.map((r) => toHex(r._id));
      return async () => {
        await pool.query(
          `DELETE FROM "${SCHEMA}".${BUCKET_META[bucket].table} WHERE id = ANY($1::text[])`,
          [ids],
        );
      };
    };

  const onlyBucket =
    (keep: Bucket | null): Setup =>
    async () => {
      const removed: Bucket[] = [];
      for (const bucket of Object.keys(BUCKET_META) as Bucket[]) {
        if (bucket === keep) continue;
        await pool.query(
          `DELETE FROM "${SCHEMA}".${BUCKET_META[bucket].table}`,
        );
        removed.push(bucket);
      }
      return async () => {
        for (const bucket of removed) {
          await BUCKET_META[bucket].insert(BUCKET_META[bucket].seed);
        }
      };
    };

  const writesRefusedFor =
    (admin: string): Setup =>
    async () => {
      await pool.query(
        `DROP TRIGGER IF EXISTS tmp_refuse_notif_read ON "${SCHEMA}".admin_notification_reads`,
      );
      await pool.query(
        `CREATE OR REPLACE FUNCTION "${SCHEMA}".tmp_refuse_notif_read_fn()
       RETURNS trigger AS $$
       BEGIN
         IF NEW.read_by_admin_id = '${admin.replace(/'/g, "''")}' THEN
           RAISE EXCEPTION 'Plan executor error during update :: caused by :: Document failed validation';
         END IF;
         RETURN NEW;
       END;
       $$ LANGUAGE plpgsql`,
      );
      await pool.query(
        `CREATE TRIGGER tmp_refuse_notif_read
       BEFORE INSERT ON "${SCHEMA}".admin_notification_reads
       FOR EACH ROW EXECUTE FUNCTION "${SCHEMA}".tmp_refuse_notif_read_fn()`,
      );
      return async () => {
        await pool.query(
          `DROP TRIGGER IF EXISTS tmp_refuse_notif_read ON "${SCHEMA}".admin_notification_reads`,
        );
      };
    };

  const idOf = (n: number) => key('w', withdrawId(n));
  const KEY_W1 = idOf(1);
  const KEY_W2 = idOf(2);
  const KEY_O1 = key('o', offerId(1));
  const KEY_C1 = key('c', conversionId(1));
  const KEY_S1 = key('s', reservationId(1));
  const KEY_M1 = key('m', claimId(1));
  const MANY_KEYS = (count: number) =>
    Array.from({ length: count }, (_, i) => key('w', withdrawId(1000 + i)));

  const RAW_STEPS: Array<Omit<Step, 'index'>> = [
    {
      slug: 'list-default-shows-all-five-kinds-newest-first',
      request: get(ROUTE),
    },
    {
      slug: 'list-filter-unread-written-out-matches-the-default',
      request: get(`${ROUTE}?filter=unread`),
    },
    {
      slug: 'list-filter-all-keeps-read-items-and-flags-them',
      request: get(`${ROUTE}?filter=all`),
      setup: withReads(BASE_READS),
    },
    {
      slug: 'list-default-hides-the-callers-read-item-and-counts-the-rest',
      request: get(ROUTE),
      setup: withReads(BASE_READS),
    },
    {
      slug: 'list-filter-unknown-value-refused',
      request: get(`${ROUTE}?filter=none`),
    },
    {
      slug: 'list-limit-1-keeps-the-newest-and-says-there-is-more',
      request: get(`${ROUTE}?limit=1`),
    },
    {
      slug: 'list-limit-100-shows-every-item',
      request: get(`${ROUTE}?limit=100`),
    },
    { slug: 'list-limit-0-refused', request: get(`${ROUTE}?limit=0`) },
    { slug: 'list-limit-101-refused', request: get(`${ROUTE}?limit=101`) },
    { slug: 'list-limit-text-refused', request: get(`${ROUTE}?limit=abc`) },
    { slug: 'list-limit-fraction-refused', request: get(`${ROUTE}?limit=1.5`) },
    { slug: 'list-limit-empty-refused', request: get(`${ROUTE}?limit=`) },
    {
      slug: 'list-unknown-query-key-refused',
      request: get(`${ROUTE}?offset=1`),
    },
    {
      slug: 'list-shows-only-pending-withdrawals-when-no-other-bucket-has-rows',
      request: get(ROUTE),
      setup: onlyBucket('withdrawals'),
    },
    {
      slug: 'list-shows-only-pending-review-offers-when-no-other-bucket-has-rows',
      request: get(ROUTE),
      setup: onlyBucket('offers'),
    },
    {
      slug: 'list-shows-only-stuck-reservations-when-no-other-bucket-has-rows',
      request: get(ROUTE),
      setup: onlyBucket('reservations'),
    },
    {
      slug: 'list-shows-only-conversions-on-hold-when-no-other-bucket-has-rows',
      request: get(ROUTE),
      setup: onlyBucket('conversions'),
    },
    {
      slug: 'list-shows-only-open-claims-when-no-other-bucket-has-rows',
      request: get(ROUTE),
      setup: onlyBucket('claims'),
    },
    {
      slug: 'list-with-no-pending-work-answers-empty-and-reads-no-read-state',
      request: get(ROUTE),
      setup: onlyBucket(null),
    },
    {
      slug: 'list-with-withdrawals-at-the-cap-keeps-the-newest-50-and-says-more',
      request: get(`${ROUTE}?limit=100`),
      setup: withExtra('withdrawals', extraWithdrawals),
    },
    {
      slug: 'list-with-offers-at-the-cap-keeps-the-newest-50-and-says-more',
      request: get(`${ROUTE}?limit=100`),
      setup: withExtra('offers', extraOffers),
    },
    {
      slug: 'list-with-stuck-reservations-at-the-cap-keeps-the-oldest-50-and-says-more',
      request: get(`${ROUTE}?limit=100`),
      setup: withExtra('reservations', extraReservations),
    },
    {
      slug: 'list-with-conversions-on-hold-at-the-cap-keeps-the-newest-50-and-says-more',
      request: get(`${ROUTE}?limit=100`),
      setup: withExtra('conversions', extraConversions),
    },
    {
      slug: 'list-with-claims-at-the-cap-keeps-the-newest-50-and-says-more',
      request: get(`${ROUTE}?limit=100`),
      setup: withExtra('claims', extraClaims),
    },
    {
      slug: 'list-default-limit-cuts-a-longer-merge-to-50',
      request: get(ROUTE),
      setup: withExtra('offers', extraOffers),
    },
    {
      slug: 'list-with-withdrawals-at-the-cap-for-a-viewer-hides-them-but-says-more',
      request: get(`${ROUTE}?limit=100`),
      setup: together(
        asRole('viewer'),
        withExtra('withdrawals', extraWithdrawals),
      ),
    },
    {
      slug: 'list-for-a-viewer-hides-withdrawals',
      request: get(ROUTE),
      setup: asRole('viewer'),
    },
    {
      slug: 'list-for-support-hides-withdrawals',
      request: get(ROUTE),
      setup: asRole('support'),
    },
    {
      slug: 'list-for-an-unknown-role-is-refused-by-the-role-guard',
      request: get(ROUTE),
      setup: asRole('intern'),
    },
    {
      slug: 'list-for-a-caller-with-no-role-hides-withdrawals',
      request: get(ROUTE),
      setup: withNoRole,
    },
    {
      slug: 'list-for-an-accountant-shows-withdrawals',
      request: get(ROUTE),
      setup: asRole('accountant'),
    },
    {
      slug: 'unread-count-for-a-superadmin-counts-withdrawals',
      request: get(`${ROUTE}/unread-count`),
      setup: asRole('superadmin'),
    },
    {
      slug: 'unread-count-for-a-super-admin-counts-withdrawals',
      request: get(`${ROUTE}/unread-count`),
      setup: asRole('super_admin'),
    },
    {
      slug: 'unread-count-for-an-approver-counts-withdrawals',
      request: get(`${ROUTE}/unread-count`),
      setup: asRole('approver'),
    },
    {
      slug: 'unread-count-for-an-admin-counts-withdrawals',
      request: get(`${ROUTE}/unread-count`),
      setup: asRole('admin'),
    },
    {
      slug: 'unread-count-for-an-accountant-counts-withdrawals',
      request: get(`${ROUTE}/unread-count`),
      setup: asRole('accountant'),
    },
    {
      slug: 'unread-count-for-a-viewer-leaves-withdrawals-out',
      request: get(`${ROUTE}/unread-count`),
      setup: asRole('viewer'),
    },
    {
      slug: 'unread-count-for-support-leaves-withdrawals-out',
      request: get(`${ROUTE}/unread-count`),
      setup: asRole('support'),
    },
    {
      slug: 'unread-count-for-an-editor-leaves-withdrawals-out',
      request: get(`${ROUTE}/unread-count`),
      setup: asRole('editor'),
    },
    {
      slug: 'unread-count-for-an-unknown-role-is-refused-by-the-role-guard',
      request: get(`${ROUTE}/unread-count`),
      setup: asRole('intern'),
    },
    {
      slug: 'unread-count-for-a-caller-with-no-role-leaves-withdrawals-out',
      request: get(`${ROUTE}/unread-count`),
      setup: withNoRole,
    },
    {
      slug: 'list-for-a-thailand-admin-narrows-withdrawals-and-offers',
      request: get(ROUTE),
      setup: asScope(TH_SCOPE),
    },
    {
      slug: 'list-for-a-vietnam-admin-narrows-withdrawals-and-offers',
      request: get(ROUTE),
      setup: asScope(VN_SCOPE),
    },
    {
      slug: 'list-for-an-admin-with-no-countries-answers-empty-and-reads-nothing',
      request: get(ROUTE),
      setup: asScope(NO_COUNTRY_SCOPE),
    },
    {
      slug: 'list-for-an-admin-whose-region-has-no-countries-answers-empty-and-reads-nothing',
      request: get(ROUTE),
      setup: asScope(UNKNOWN_REGION_SCOPE),
    },
    {
      slug: 'unread-count-for-head-office',
      request: get(`${ROUTE}/unread-count`),
    },
    {
      slug: 'unread-count-for-a-thailand-admin',
      request: get(`${ROUTE}/unread-count`),
      setup: asScope(TH_SCOPE),
    },
    {
      slug: 'unread-count-for-an-admin-with-no-countries',
      request: get(`${ROUTE}/unread-count`),
      setup: asScope(NO_COUNTRY_SCOPE),
    },
    {
      slug: 'unread-count-after-one-item-is-read',
      request: get(`${ROUTE}/unread-count`),
      setup: withReads(BASE_READS),
    },
    {
      slug: 'unread-count-with-a-bucket-at-the-cap-says-there-is-more',
      request: get(`${ROUTE}/unread-count`),
      setup: withExtra('offers', extraOffers),
    },
    {
      slug: 'list-for-another-admin-shows-the-first-admins-read-item-unread',
      request: get(ROUTE),
      setup: together(asAdmin(OTHER), withReads(BASE_READS)),
    },
    {
      slug: 'unread-count-for-another-admin-ignores-the-first-admins-read',
      request: get(`${ROUTE}/unread-count`),
      setup: together(asAdmin(OTHER), withReads(BASE_READS)),
    },
    {
      slug: 'list-keeps-four-buckets-when-the-withdrawal-read-fails',
      request: get(ROUTE),
      hooks: failSql(/FROM\s+"?withdraws"?/i),
    },
    {
      slug: 'list-keeps-four-buckets-when-the-offer-read-fails',
      request: get(ROUTE),
      hooks: failSql(/FROM\s+"?offers"?/i),
    },
    {
      slug: 'list-keeps-four-buckets-when-the-reservation-read-fails',
      request: get(ROUTE),
      hooks: failSql(/FROM\s+"?affiliate_mint_reservations"?/i),
    },
    {
      slug: 'list-keeps-four-buckets-when-the-conversion-read-fails',
      request: get(ROUTE),
      hooks: failSql(/FROM\s+"?conversions"?/i),
    },
    {
      slug: 'list-keeps-four-buckets-when-the-claim-read-fails',
      request: get(ROUTE),
      hooks: failSql(/FROM\s+"?mission_orders"?/i),
    },
    {
      slug: 'list-keeps-four-buckets-when-a-read-fails-with-text-not-an-error',
      request: get(ROUTE),
      hooks: failSql(/FROM\s+"?mission_orders"?/i, 'mongo down as text'),
    },
    {
      slug: 'list-answers-500-when-the-member-name-read-fails',
      request: get(ROUTE),
      hooks: failSql(/FROM\s+"?users"?/i),
    },
    {
      slug: 'list-answers-500-when-the-read-state-read-fails',
      request: get(ROUTE),
      hooks: failSql(/FROM\s+"?admin_notification_reads"?/i),
    },
    {
      slug: 'read-two-new-keys-marks-two',
      request: postRead({ keys: [KEY_W1, KEY_O1] }),
    },
    {
      slug: 'read-the-same-keys-again-marks-none-and-keeps-read-at',
      request: postRead({ keys: [KEY_W1, KEY_O1] }),
      setup: withReads([readRow(ME, KEY_W1, 5), readRow(ME, KEY_O1, 4)]),
    },
    {
      slug: 'read-a-repeated-key-in-one-body-counts-it-once',
      request: postRead({ keys: [KEY_W1, KEY_W1, KEY_W1] }),
    },
    {
      slug: 'read-a-key-another-admin-already-read-marks-it-for-this-admin',
      request: postRead({ keys: [KEY_O1] }),
      setup: withReads([readRow(OTHER, KEY_O1, 4)]),
    },
    {
      slug: 'read-a-stuck-reservation-key-with-a-64-hex-id',
      request: postRead({ keys: [KEY_S1] }),
    },
    {
      slug: 'read-a-withdrawal-prefix-with-a-64-hex-id-is-accepted',
      request: postRead({ keys: [`w:${reservationId(7)}`] }),
    },
    {
      slug: 'read-one-key-of-each-kind-marks-five',
      request: postRead({ keys: [KEY_W1, KEY_O1, KEY_S1, KEY_C1, KEY_M1] }),
    },
    {
      slug: 'read-200-keys-marks-200',
      request: postRead({ keys: MANY_KEYS(200) }),
    },
    {
      slug: 'read-201-keys-refused',
      request: postRead({ keys: MANY_KEYS(201) }),
    },
    { slug: 'read-empty-keys-refused', request: postRead({ keys: [] }) },
    {
      slug: 'read-keys-that-are-not-an-array-refused',
      request: postRead({ keys: KEY_W1 }),
    },
    { slug: 'read-with-no-keys-refused', request: postRead({}) },
    {
      slug: 'read-an-unknown-prefix-refused',
      request: postRead({ keys: [`z:${withdrawId(1)}`] }),
    },
    {
      slug: 'read-upper-case-hex-refused',
      request: postRead({ keys: [`w:${String(withdrawId(1)).toUpperCase()}`] }),
    },
    {
      slug: 'read-a-23-hex-id-refused',
      request: postRead({ keys: [`w:${String(withdrawId(1)).slice(1)}`] }),
    },
    {
      slug: 'read-one-bad-key-among-good-ones-refuses-the-body',
      request: postRead({ keys: [KEY_W1, 'not-a-key'] }),
    },
    {
      slug: 'read-with-an-extra-body-property-refused',
      request: postRead({ keys: [KEY_W1], note: 'x' }),
    },
    // 078..085: Mongo legacy index E11000 drop/retry -> NOT_POSTGRES
    {
      slug: 'read-by-a-second-admin-drops-the-legacy-index-and-marks-the-key',
      request: postRead({ keys: [KEY_W1] }),
      skip: true,
    },
    {
      slug: 'read-by-a-second-admin-counts-the-key-written-before-the-duplicate-and-the-retry',
      request: postRead({ keys: [KEY_W1, KEY_O1] }),
      skip: true,
    },
    {
      slug: 'read-by-a-second-admin-when-the-retry-meets-the-legacy-index-again-counts-the-first-write-only',
      request: postRead({ keys: [KEY_W1, KEY_O1] }),
      skip: true,
    },
    {
      slug: 'read-by-a-second-admin-when-the-index-ensure-fails-counts-the-first-write-only',
      request: postRead({ keys: [KEY_W1, KEY_O1] }),
      skip: true,
    },
    {
      slug: 'read-by-a-second-admin-when-the-index-ensure-throws-text-counts-the-first-write-only',
      request: postRead({ keys: [KEY_W1, KEY_O1] }),
      skip: true,
    },
    {
      slug: 'read-by-a-second-admin-builds-the-compound-index-when-only-the-legacy-one-exists',
      request: postRead({ keys: [KEY_W1] }),
      skip: true,
    },
    {
      slug: 'read-by-a-second-admin-with-an-unknown-unique-index-retries-once-and-counts-the-first-write-only',
      request: postRead({ keys: [KEY_W1, KEY_O1] }),
      skip: true,
    },
    {
      slug: 'read-when-the-first-write-fails-with-a-duplicate-code-and-no-result-retries-and-counts-the-retry',
      request: postRead({ keys: [KEY_W1] }),
      skip: true,
    },
    {
      slug: 'read-when-the-write-fails-with-a-plain-error-answers-500',
      request: postRead({ keys: [KEY_W1] }),
      hooks: failSql(/INSERT INTO[\s\S]*admin_notification_reads/i),
    },
    {
      slug: 'read-when-the-write-throws-text-answers-500',
      request: postRead({ keys: [KEY_W1] }),
      hooks: failSql(
        /INSERT INTO[\s\S]*admin_notification_reads/i,
        'mongo down as text',
      ),
    },
    {
      slug: 'read-by-a-second-admin-when-the-retry-is-refused-by-the-store-answers-500',
      request: postRead({ keys: [KEY_W1] }),
      skip: true,
    },
    {
      slug: 'read-when-the-store-refuses-the-write-answers-500',
      request: postRead({ keys: [KEY_W1] }),
      setup: writesRefusedFor(ME),
    },
    {
      slug: 'read-all-marks-every-unread-item-for-head-office',
      request: POST_READ_ALL,
    },
    {
      slug: 'read-all-for-a-viewer-leaves-withdrawals-unmarked',
      request: POST_READ_ALL,
      setup: asRole('viewer'),
    },
    {
      slug: 'read-all-skips-what-this-admin-already-read',
      request: POST_READ_ALL,
      setup: withReads(BASE_READS),
    },
    {
      slug: 'read-all-by-another-admin-marks-items-the-first-admin-read',
      request: POST_READ_ALL,
      setup: together(asAdmin(OTHER), withReads(BASE_READS)),
    },
    {
      slug: 'read-all-with-nothing-unread-marks-none-and-writes-nothing',
      request: POST_READ_ALL,
      setup: async () => {
        const ids = [
          ...WITHDRAWALS.filter((r) => r.status === 'pending').map((r) =>
            key('w', r._id),
          ),
          ...OFFERS.filter((r) => r.status === 'pending_review').map((r) =>
            key('o', r._id),
          ),
          ...RESERVATIONS.filter((r) => r.status === 'provider_started').map(
            (r) => key('s', r._id),
          ),
          ...CONVERSIONS.filter(
            (r) =>
              r.conversion_status === 'quarantined' &&
              r.flag_reason === 'unmatched_attribution',
          ).map((r) => key('c', r._id)),
          ...CLAIMS.filter((r) =>
            ['pending', 'under_review'].includes(String(r.status)),
          ).map((r) => key('m', r._id)),
        ];
        await withReads(ids.map((id) => readRow(ME, id, 2)))();
      },
    },
    {
      slug: 'read-all-for-an-admin-with-no-countries-marks-none-and-reads-nothing',
      request: POST_READ_ALL,
      setup: asScope(NO_COUNTRY_SCOPE),
    },
    {
      slug: 'read-all-for-a-thailand-admin-marks-only-their-items',
      request: POST_READ_ALL,
      setup: asScope(TH_SCOPE),
    },
    {
      slug: 'read-all-marks-at-most-200-of-250-unread-items',
      request: POST_READ_ALL,
      setup: together(
        withExtra('withdrawals', extraWithdrawals),
        withExtra('offers', extraOffers),
        withExtra('reservations', extraReservations),
        withExtra('conversions', extraConversions),
        withExtra('claims', extraClaims),
      ),
    },
    {
      slug: 'list-without-a-subject-refused',
      request: get(ROUTE),
      setup: withNoSubject,
    },
    {
      slug: 'unread-count-without-a-subject-refused',
      request: get(`${ROUTE}/unread-count`),
      setup: withNoSubject,
    },
    {
      slug: 'read-without-a-subject-refused',
      request: postRead({ keys: [KEY_W1] }),
      setup: withNoSubject,
    },
    {
      slug: 'read-all-without-a-subject-refused',
      request: POST_READ_ALL,
      setup: withNoSubject,
    },
    {
      slug: 'read-a-key-for-another-market-withdrawal-still-marks-it',
      request: postRead({ keys: [KEY_W2] }),
      setup: asScope(TH_SCOPE),
    },
  ];

  const STEPS: Step[] = RAW_STEPS.map((s, idx) => ({
    ...s,
    index: idx,
  })).filter((s) => !s.skip);

  for (const s of STEPS) {
    const name = `${String(s.index + 1).padStart(3, '0')}-${s.slug}`;
    it(name, async () => {
      jest.setSystemTime(new Date(NOW + (s.index + 1) * 60_000));
      resetCaller();
      await pool.query(`DELETE FROM "${SCHEMA}".admin_notification_reads`);
      const undo = await s.setup?.();
      try {
        let beforeReads: Map<string, string> | undefined;
        await replayAdminF6HttpStep({
          pool,
          httpServer: app!.getHttpServer(),
          dir: DIR,
          name,
          req: s.request,
          replayed,
          schema: SCHEMA,
          hooks: s.hooks,
          logsEffect: loggedLines(['error', 'warn']),
          beforeStep: async () => {
            const { rows } = await pool.query<{
              id: string;
              item_key: string;
              read_by_admin_id: string;
              read_at: Date;
            }>(
              `SELECT id, item_key, read_by_admin_id, read_at
               FROM "${SCHEMA}".admin_notification_reads`,
            );
            beforeReads = new Map(
              rows.map((r) => [
                `${r.read_by_admin_id}::${r.item_key}`,
                new Date(r.read_at).toISOString(),
              ]),
            );
          },
          afterStep: async () => {
            const { rows } = await pool.query<{
              item_key: string;
              read_by_admin_id: string;
              read_at: Date;
            }>(
              `SELECT item_key, read_by_admin_id, read_at
               FROM "${SCHEMA}".admin_notification_reads
               ORDER BY item_key COLLATE "C" ASC, read_by_admin_id COLLATE "C" ASC`,
            );
            const inserted = rows
              .filter(
                (r) =>
                  !beforeReads?.has(`${r.read_by_admin_id}::${r.item_key}`),
              )
              .map((r) => ({
                op: 'inserted',
                row: {
                  item_key: r.item_key,
                  read_by_admin_id: r.read_by_admin_id,
                  read_at: { $date: new Date(r.read_at).toISOString() },
                },
              }));
            return { reads: inserted };
          },
          normalizeLiveEffects: (effects) => {
            const logs = (effects.logs ?? []) as Array<{
              level: string;
              message: string;
            }>;
            for (const entry of logs) {
              if (typeof entry.message === 'string') {
                entry.message = entry.message.replace(
                  'a statement on the test database failed: P0001 (class P0)',
                  'Plan executor error during update :: caused by :: Document failed validation',
                );
              }
            }
          },
          normalizeRecorded: (rec) => {
            const eff = (rec.effects ?? {}) as Record<string, unknown>;
            if (Array.isArray(eff.reads)) {
              eff.reads = (
                eff.reads as Array<{
                  op: string;
                  row: Record<string, unknown>;
                }>
              )
                .filter((entry) => entry.op === 'inserted')
                .map((entry) => ({
                  op: 'inserted',
                  row: {
                    item_key: entry.row.item_key,
                    read_by_admin_id: entry.row.read_by_admin_id,
                    read_at: entry.row.read_at,
                  },
                }));
            }
            if ('admin_activity_events' in eff && !eff.admin_activity_events) {
              delete eff.admin_activity_events;
            }
          },
        });
      } finally {
        if (typeof undo === 'function') await undo();
      }
    });
  }
});
