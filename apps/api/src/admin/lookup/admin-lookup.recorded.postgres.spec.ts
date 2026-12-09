import path from 'node:path';

import { Module } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { ADMIN_AGENT_HEADER } from '@gogocash/contracts';

import { ADMIN_ACTIVITY_PORT_PROVIDER } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import {
  ADMIN_F6_RECORDED_NOW,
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
import { postgresTestSkipReason } from 'src/test-support/local-postgres';
import {
  RECORDED_HQ_ADMIN,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { UserDataModule } from 'src/user/user-data.module';

import {
  hexId,
  loggedLines,
  plainRow,
  type Row,
  type Setup,
} from '../member-summary/testing/recorded-reads';
import { AdminLookupController } from './admin-lookup.controller';
import { ADMIN_LOOKUP_PORT_PROVIDER } from './admin-lookup.mongo.adapter';
import { AdminLookupService } from './admin-lookup.service';

const SCHEMA = 'public';
const DIR = path.resolve(__dirname, '../../test-support/recorded/admin-lookup');

/**
 * Pure-PG19 mirror of `admin-lookup.recorded.mongo.spec.ts` (#6424 F6):
 * real `AdminLookupController`, `AdminLookupService`, `AdminScopeModule`,
 * `UserDataModule`, `RolesGuard`, `PostgresAdminLookupAdapter`,
 * `PostgresAdminActivityAdapter`, and `PostgresUserReadAdapter` against real
 * PostgreSQL 19 (`DATA_STORE=postgres`).
 *
 * BSON/Mongo-only behaviors recorded in `NOT_POSTGRES`:
 * - `221`, `223`, `226`, `227`, `228`: PostgreSQL `email_1` unique index
 *   (`0005_core_users.sql`) forbids multiple `users` rows sharing
 *   `email = 'lemur.one@example.invalid'` (`member(41)`, `45`, `46`, `47`).
 * - `503`: PostgreSQL `conversion_id_1` unique index (`0006_core_conversions.sql`)
 *   forbids two `conversions` rows sharing `conversion_id = 700004`
 *   (mirrors `supportsDuplicateConversionId: false` in the PG port contract).
 * - `801`: Mongo `.hint(CONVERSION_ORDER_NUMBER_KEYS_INDEX)` missing-index error;
 *   PG does not use an explicit index hint on `order_number_keys` (SQL failure
 *   handling is covered by `802` and `803`).
 */
const NOT_POSTGRES = new Set<string>([
  '221-email-finds-every-live-member-who-holds-it-and-not-the-erased-one.json',
  '223-email-in-capitals-finds-the-lower-case-email-by-its-lower-case-form.json',
  '226-email-prefix-with-a-dot-does-not-find-the-address-that-differs-at-the-dot.json',
  '227-email-without-the-at-sign-is-read-as-a-name-and-finds-the-emails-that-start-with-it.json',
  '228-email-start-typed-in-capitals-without-an-at-sign-finds-the-lower-case-emails.json',
  '503-record-id-held-by-two-rows-lists-the-newer-row-once.json',
  '801-order-number-read-fails-for-a-missing-index-and-the-answer-says-order-numbers-are-unavailable.json',
]);

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePg = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[admin-lookup.recorded.postgres.spec] skipped: ${skipReason}`);
}

const at = (iso: string) => new Date(iso);
const uid = (n: number) => new Types.ObjectId(hexId('4c0b', n));
const typed = (n: number) => hexId('4c0b', n);
const cid = (n: number) => new Types.ObjectId(hexId('4c0c', n));
const wid = (n: number) => new Types.ObjectId(hexId('4c0a', n));
const kid = (n: number) => new Types.ObjectId(hexId('4c0d', n));
const SHARED = hexId('4c0d', 41);

const SEED_TIME = at('2026-10-01T03:00:00.000Z');
const ERASED = at('2026-11-01T00:00:00.000Z');

const member = (n: number, over: Row = {}): Row =>
  plainRow({
    _id: uid(n),
    id_firebase: `synthetic-firebase-uid-${n}`,
    username: `Synthetic Member ${n}`,
    email: `member-${n}@example.invalid`,
    market: 'TH',
    createdAt: SEED_TIME,
    updatedAt: SEED_TIME,
    ...over,
  });

const MEMBERS: Row[] = [
  member(1, {
    username: 'Quokka Alpha',
    email: 'quokka.alpha@example.invalid',
    mobile: '0800000101',
    verified_phone_e164: '+66800000101',
  }),
  member(2, { username: 'quokka beta', email: 'Beta.Quokka@example.invalid' }),
  member(3, {
    username: 'Zebra Quokka',
    email: 'zebra@example.invalid',
    market: 'VN',
    disabled: true,
  }),
  member(4, { username: 'Okapi', email: 'quokka.okapi@example.invalid' }),
  member(5, { username: 'Aardvark', email: 'aardvark@example.invalid' }),
  member(6, { username: 'Capybara', email: 'cap.quokka@example.invalid' }),
  member(7, {
    username: 'Quokka Erased',
    email: 'erased.quokka@example.invalid',
    anonymized_at: ERASED,
  }),
  member(8, {
    username: 'Quokka NoMarket',
    email: 'nomarket@example.invalid',
    market: undefined,
  }),
  member(9, {
    username: 'quokka.mask',
    email: 'quokka.mask@example.invalid',
  }),
  member(10, {
    username: '0800000111',
    email: 'phonename@example.invalid',
    mobile: '0800000999',
  }),
  member(11, { username: 'has@sign', email: 'hassign@example.invalid' }),
  member(12, { username: undefined, email: 'nameless@example.invalid' }),
  member(13, { username: 'Quokka NoAt', email: 'no-at-sign' }),
  member(14, { username: 'Quokka NoMail', email: undefined }),
  member(15, { username: 'The Quokka Club', email: 'club@example.invalid' }),
  member(21, {
    username: 'Phone One',
    email: 'phone.one@example.invalid',
    mobile: '0800000201',
    verified_phone_e164: '+66800000201',
  }),
  member(22, { username: 'Phone Two', mobile: '+66800000202' }),
  member(23, { username: 'Phone Three', verified_phone_e164: '+66800000203' }),
  member(24, { username: 'Phone Four', mobile: '0800000204' }),
  member(25, { username: 'Phone Five', mobile: '0911111111' }),
  member(26, {
    username: 'Phone Six',
    mobile: '0800000206',
    anonymized_at: ERASED,
  }),
  member(27, { username: 'Phone Seven', mobile: '0800000207', disabled: true }),
  member(28, { username: 'Phone Eight', mobile: '0800000208', market: 'VN' }),
  member(29, { username: 'Phone Nine', verified_phone_e164: '0800000299' }),
  member(30, {
    username: 'Phone Ten',
    mobile: '   ',
    verified_phone_e164: '+66800000230',
  }),
  member(31, {
    username: 'Phone Eleven',
    mobile: '0800000211',
    market: undefined,
  }),
  member(32, { username: 'Code +08 Club' }),
  member(41, { username: 'Email One', email: 'lemur.one@example.invalid' }),
  member(42, { username: 'Email Two', email: 'Lemur.Two@example.invalid' }),
  member(43, { username: 'Email Three', email: 'lemurXone@example.invalid' }),
  member(44, { username: 'Email Four', email: 'xlemur.one@example.invalid' }),
  member(160, {
    _id: new Types.ObjectId(SHARED),
    username: 'Shared Id Member',
    email: 'shared@example.invalid',
  }),
  ...Array.from({ length: 12 }, (_, i) =>
    member(101 + i, {
      username: `Pangolin ${String(i + 1).padStart(2, '0')}`,
      email: `pangolin-${i + 1}@example.invalid`,
    }),
  ),
  ...Array.from({ length: 11 }, (_, i) =>
    member(121 + i, {
      username: `Ocelot ${String(i + 1).padStart(2, '0')}`,
      email: `ocelot-${i + 1}@example.invalid`,
    }),
  ),
  ...Array.from({ length: 10 }, (_, i) =>
    member(141 + i, {
      username: `Narwhal ${String(i + 1).padStart(2, '0')}`,
      email: `narwhal-${i + 1}@example.invalid`,
    }),
  ),
];

const record = (n: number, over: Row = {}): Row =>
  plainRow({
    _id: cid(n),
    conversion_id: 700000 + n,
    user_id: uid(1),
    conversion_status: 'approved',
    currency: 'THB',
    market: 'TH',
    offer_name: 'Synthetic Shop',
    merchant_id: 8001,
    datetime_conversion: at('2026-11-05T03:00:00.000Z'),
    createdAt: SEED_TIME,
    updatedAt: SEED_TIME,
    ...over,
  });

const capRow = (n: number, key: string, base: number): Row =>
  record(base + n, {
    conversion_id: 800000 + base + n,
    adv_sub2: key,
    order_number_keys: [key],
    datetime_conversion: at(
      `2026-11-05T03:${String(10 + n).padStart(2, '0')}:00.000Z`,
    ),
  });

// NOTE: record(4) shares conversion_id 700004 with record(5) in Mongo, which
// PG's unique `conversion_id_1` index rejects; seed record(5) (the newer row).
const RECORDS: Row[] = [
  record(1, {
    conversion_id: 700001,
    offer_name: 'Synthetic Shop One',
    adv_sub2: 'SYN-ORDER-0001',
    order_number_keys: ['SYN-ORDER-0001'],
    datetime_conversion: at('2026-11-10T03:00:00.000Z'),
  }),
  record(2, {
    conversion_id: 700002,
    user_id: uid(3),
    market: 'VN',
    conversion_status: 'Pending ',
    offer_name: 'Synthetic Shop Two',
  }),
  record(3, {
    conversion_id: 700003,
    user_id: typed(1).toUpperCase(),
    market: undefined,
    conversion_status: 'paid',
    offer_name: 'Synthetic Shop Three',
  }),
  record(5, {
    conversion_id: 700004,
    offer_name: 'Synthetic Shop New',
    datetime_conversion: at('2026-11-12T03:00:00.000Z'),
  }),
  record(6, { conversion_id: 9007199254740991 }),
  record(7, { conversion_id: 9007199254740992 }),
  record(8, {
    conversion_id: 700008,
    user_id: undefined,
    merchant_id: undefined,
    offer_name: '   ',
    datetime_conversion: undefined,
    conversion_status: undefined,
    market: 'VN',
  }),
  record(12, { conversion_id: '700012', offer_name: 'Synthetic Shop Twelve' }),
  record(13, { conversion_id: 700013, user_id: 'not-an-id' }),
  record(14, {
    conversion_id: 700014,
    datetime_conversion: '2026-11-03T03:00:00.000Z',
  }),
  record(15, { conversion_id: 700015, datetime_conversion: 'not a date' }),
  record(16, {
    conversion_id: undefined,
    adv_sub2: 'SYN-ORD-2016',
    order_number_keys: ['SYN-ORD-2016'],
  }),
  record(10, {
    conversion_id: 700010,
    adv_sub2: 'SYN-ORDER-0010',
    order_number_keys: ['700010'],
  }),
  record(11, {
    conversion_id: 799001,
    offer_name: 'Synthetic Shop Eleven',
    adv_sub2: 'SYN-ORDER-0011',
    order_number_keys: ['700001'],
    datetime_conversion: at('2026-11-11T03:00:00.000Z'),
  }),
  record(21, {
    conversion_id: 702021,
    adv_sub2: 'SYN-ORD-2001',
    order_number_keys: ['SYN-ORD-2001'],
    datetime_conversion: at('2026-11-09T03:00:00.000Z'),
  }),
  record(22, {
    conversion_id: 702022,
    market: 'VN',
    adv_sub2: 'SYN-ORD-2001',
    order_number_keys: ['SYN-ORD-2001'],
    datetime_conversion: at('2026-11-11T03:00:00.000Z'),
  }),
  record(23, {
    conversion_id: 702023,
    market: undefined,
    adv_sub2: 'SYN-ORD-2001',
    order_number_keys: ['SYN-ORD-2001'],
    datetime_conversion: at('2026-11-10T03:00:00.000Z'),
  }),
  record(24, {
    conversion_id: 702024,
    adv_sub2: 'SYN-ORD-2001',
    order_number_keys: ['SYN-ORD-9999'],
    datetime_conversion: at('2026-11-12T03:00:00.000Z'),
  }),
  record(25, {
    conversion_id: 702025,
    adv_sub2: 'SYN-ORD-2001',
    order_number_keys: ['SYN-ORD-2001', 'OTHER-KEY-2002'],
    datetime_conversion: at('2026-11-08T03:00:00.000Z'),
  }),
  record(26, {
    conversion_id: 702026,
    adv_sub2: 'SYN.ORD_2003/A-1',
    order_number_keys: ['SYN.ORD_2003/A-1'],
  }),
  ...Array.from({ length: 12 }, (_, i) => capRow(i + 1, 'SYN-CAP-3001', 30)),
  ...Array.from({ length: 11 }, (_, i) => capRow(i + 1, 'SYN-CAP-3002', 50)),
  ...Array.from({ length: 10 }, (_, i) => capRow(i + 1, 'SYN-CAP-3003', 70)),
  record(90, { conversion_id: 700090, offer_name: 'Synthetic Shop Ninety' }),
  ...Array.from({ length: 10 }, (_, i) => capRow(i + 1, '700090', 90)),
];

const PAYOUTS: Row[] = [
  plainRow({
    _id: wid(1),
    user_id: uid(1),
    status: 'pending',
    market: 'TH',
    createdAt: at('2026-11-10T04:00:00.000Z'),
    updatedAt: SEED_TIME,
  }),
  plainRow({
    _id: wid(2),
    user_id: uid(3),
    status: 'paid',
    market: 'VN',
    createdAt: at('2026-11-10T05:00:00.000Z'),
    updatedAt: SEED_TIME,
  }),
  plainRow({
    _id: wid(3),
    user_id: uid(1),
    status: 'approved',
    createdAt: at('2026-11-10T06:00:00.000Z'),
    updatedAt: SEED_TIME,
  }),
  plainRow({
    _id: wid(4),
    market: 'TH',
    createdAt: at('2026-11-10T07:00:00.000Z'),
    updatedAt: SEED_TIME,
  }),
  plainRow({
    _id: new Types.ObjectId(SHARED),
    user_id: uid(1),
    status: 'pending',
    market: 'TH',
    createdAt: at('2026-11-10T08:00:00.000Z'),
    updatedAt: SEED_TIME,
  }),
];

const claim = (n: number, over: Row = {}): Row =>
  plainRow({
    _id: kid(n),
    offer_id: new Types.ObjectId(hexId('4c0f', n)),
    user_id: uid(1),
    order_id: `SYN-CLAIM-${String(n).padStart(4, '0')}`,
    status: 'pending',
    offer_snapshot: { name: 'Synthetic Claim Shop' },
    createdAt: at('2026-11-10T09:00:00.000Z'),
    updatedAt: SEED_TIME,
    ...over,
  });

const CLAIM_ROWS: Row[] = [
  claim(1),
  claim(2, { user_id: uid(3) }),
  claim(3, { user_id: undefined }),
  claim(4, { user_id: uid(9999) }),
  claim(5, { order_id: undefined, orderId: 'SYN-CLAIM-ALT-0005' }),
  claim(6, { user_id: uid(8) }),
  claim(41, { _id: new Types.ObjectId(SHARED) }),
];

const lookup = (
  q: unknown,
  headers?: Record<string, string>,
): RecordedRequest => ({
  method: 'POST',
  path: '/admin/lookup',
  body: { q },
  ...(headers ? { headers } : {}),
});

type Step = {
  n: string;
  slug: string;
  request: RecordedRequest;
  setup?: Setup;
  hooks?: PgQueryHook[];
};

const FakeConnModule = createAdminF6FakeConnectionModule();

@Module({
  imports: [FakeConnModule, DataAccessModule, AdminScopeModule, UserDataModule],
  controllers: [AdminLookupController],
  providers: [
    AdminLookupService,
    ADMIN_LOOKUP_PORT_PROVIDER,
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
    RolesGuard,
  ],
})
class AdminLookupPostgresModule {}

const toHex = (v: unknown): string =>
  v instanceof Types.ObjectId ? v.toHexString() : String(v).toLowerCase();

const failSql = (
  match: RegExp | ((sql: string, params: unknown[]) => boolean),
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

describePg('admin lookup recorded parity (postgres 19)', () => {
  jest.setTimeout(120_000);

  let pg: AdminF6PostgresHandle | undefined;
  let pool: Pool;
  let app: Awaited<ReturnType<typeof startAdminF6HttpApp>>['app'] | undefined;
  let caller: Record<string, unknown>;
  const replayed = new Set<string>();
  let restoreEnv: (() => void) | undefined;
  let seedSeq = 0;

  const resetCaller = () => {
    for (const k of Object.keys(caller)) delete caller[k];
    Object.assign(caller, structuredClone(RECORDED_HQ_ADMIN), {
      username: 'recorder@example.invalid',
    });
  };

  async function seedAll(): Promise<void> {
    seedSeq = 0;
    for (const row of MEMBERS) {
      await pool.query(
        `INSERT INTO "${SCHEMA}".users (
           id, id_firebase, username, email, mobile, verified_phone_e164,
           market, disabled, anonymized_at, created_at, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::timestamptz,$10::timestamptz,$11::timestamptz)`,
        [
          toHex(row._id),
          String(row.id_firebase),
          typeof row.username === 'string' ? row.username : null,
          typeof row.email === 'string' ? row.email : null,
          typeof row.mobile === 'string' ? row.mobile : null,
          typeof row.verified_phone_e164 === 'string'
            ? row.verified_phone_e164
            : null,
          typeof row.market === 'string' ? row.market : null,
          Boolean(row.disabled ?? false),
          row.anonymized_at instanceof Date
            ? row.anonymized_at.toISOString()
            : null,
          SEED_TIME.toISOString(),
          SEED_TIME.toISOString(),
        ],
      );
    }

    for (const row of RECORDS) {
      seedSeq += 1;
      const nullKeys: string[] = [];
      const absentKeys: string[] = [];
      for (const k of [
        'merchant_id',
        'offer_name',
        'adv_sub1',
        'adv_sub2',
        'adv_sub3',
        'adv_sub4',
        'adv_sub5',
        'conversion_id',
        'provider_conversion_id',
        'quest_synthetic_reward',
        'reward_idempotency_key',
        'quest_payout_key',
        'conversion_status',
        'datetime_conversion',
        'user_id',
        'market',
      ]) {
        if (!(k in row) || row[k] === undefined) absentKeys.push(k);
        else if (row[k] === null) nullKeys.push(k);
      }

      const convIsStr = typeof row.conversion_id === 'string';
      const convId =
        typeof row.conversion_id === 'number' ? row.conversion_id : -seedSeq;
      const convKind = convIsStr ? 'string' : null;
      const convRaw = convIsStr ? JSON.stringify(row.conversion_id) : null;

      const userIsObj = row.user_id instanceof Types.ObjectId;
      const userIdHex = userIsObj
        ? (row.user_id as Types.ObjectId).toHexString()
        : null;
      const userKind = userIsObj
        ? null
        : typeof row.user_id === 'string'
          ? 'string'
          : row.user_id === null
            ? 'null'
            : null;
      const userRaw =
        typeof row.user_id === 'string' ? JSON.stringify(row.user_id) : null;

      const dtIsStr = typeof row.datetime_conversion === 'string';
      const dtIso =
        row.datetime_conversion instanceof Date
          ? row.datetime_conversion.toISOString()
          : new Date(0).toISOString();
      const dtKind = dtIsStr ? 'string' : null;
      const dtRaw = dtIsStr ? JSON.stringify(row.datetime_conversion) : null;

      await pool.query(
        `INSERT INTO "${SCHEMA}".conversions (
           id, conversion_id, conversion_id_kind, conversion_id_raw,
           offer_id, offer_name, market, merchant_id,
           adv_sub2, order_number_keys,
           user_id, user_id_kind, user_id_raw,
           conversion_status, datetime_conversion, datetime_conversion_kind, datetime_conversion_raw,
           currency, sale_amount, payout,
           stored_null_keys, stored_absent_keys, created_at, updated_at
         ) VALUES (
           $1,$2,$3,$4::jsonb,
           1,$5,$6,$7,
           $8,$9,
           $10,$11,$12::jsonb,
           $13,$14::timestamptz,$15,$16::jsonb,
           'THB',0,0,
           $17::text[],$18::text[],$19::timestamptz,$19::timestamptz
         )`,
        [
          toHex(row._id),
          convId,
          convKind,
          convRaw,
          typeof row.offer_name === 'string'
            ? row.offer_name
            : 'Synthetic Shop',
          typeof row.market === 'string' ? row.market : null,
          typeof row.merchant_id === 'number' ? row.merchant_id : 1,
          typeof row.adv_sub2 === 'string' ? row.adv_sub2 : null,
          Array.isArray(row.order_number_keys)
            ? (row.order_number_keys as string[])
            : null,
          userIdHex,
          userKind,
          userRaw,
          typeof row.conversion_status === 'string'
            ? row.conversion_status
            : 'pending',
          dtIso,
          dtKind,
          dtRaw,
          nullKeys.length ? nullKeys : null,
          absentKeys.length ? absentKeys : null,
          SEED_TIME.toISOString(),
        ],
      );
    }

    for (const row of PAYOUTS) {
      seedSeq += 1;
      const nullKeys: string[] = [];
      const absentKeys: string[] = [];
      for (const k of ['user_id', 'status', 'market', 'createdAt']) {
        if (!(k in row) || row[k] === undefined) absentKeys.push(k);
        else if (row[k] === null) nullKeys.push(k);
      }
      const userIsObj = row.user_id instanceof Types.ObjectId;
      await pool.query(
        `INSERT INTO "${SCHEMA}".withdraws (
           id, amount_total, amount_net, percent_fee, status, method,
           user_id, user_id_kind, conversion_id, currency, idempotency_key,
           market, created_at, updated_at, stored_null_keys, stored_absent_keys
         ) VALUES (
           $1,100,97,3,$2,'bank',
           $3,$4,'{}'::bigint[],'THB',$5,
           $6,$7::timestamptz,$8::timestamptz,$9::text[],$10::text[]
         )`,
        [
          toHex(row._id),
          typeof row.status === 'string' ? row.status : 'pending',
          userIsObj
            ? (row.user_id as Types.ObjectId).toHexString()
            : '000000000000000000000000',
          userIsObj ? null : 'null',
          `w-idem-${seedSeq}`,
          typeof row.market === 'string' ? row.market : null,
          row.createdAt instanceof Date ? row.createdAt.toISOString() : null,
          SEED_TIME.toISOString(),
          nullKeys.length ? nullKeys : null,
          absentKeys.length ? absentKeys : null,
        ],
      );
    }

    for (const row of CLAIM_ROWS) {
      const userIsObj = row.user_id instanceof Types.ObjectId;
      await pool.query(
        `INSERT INTO "${SCHEMA}".mission_orders (
           id, user_id, user_id_kind, offer_id, offer_id_kind,
           order_id, order_id_legacy, status, offer_snapshot,
           created_at, created_at_kind, updated_at
         ) VALUES (
           $1,$2,$3,$4,'objectid',
           $5,$6,$7,$8::jsonb,
           $9::timestamptz,'date',$10::timestamptz
         )`,
        [
          toHex(row._id),
          userIsObj ? (row.user_id as Types.ObjectId).toHexString() : null,
          userIsObj ? 'objectid' : null,
          toHex(row.offer_id),
          typeof row.order_id === 'string' ? row.order_id : null,
          typeof row.orderId === 'string' ? row.orderId : null,
          typeof row.status === 'string' ? row.status : null,
          row.offer_snapshot ? JSON.stringify(row.offer_snapshot) : null,
          row.createdAt instanceof Date ? row.createdAt.toISOString() : null,
          SEED_TIME.toISOString(),
        ],
      );
    }
  }

  beforeAll(async () => {
    freezeAdminF6Clock(ADMIN_F6_RECORDED_NOW);
    pg = await startAdminF6Postgres(SCHEMA, 8);
    pool = pg.pool;
    restoreEnv = applyEnvOverrides({
      DATA_STORE: 'postgres',
      POSTGRES_URL: pg.postgresUrl,
    });
    await seedAll();

    const started = await startAdminF6HttpApp({
      pool,
      modules: [AdminLookupPostgresModule],
      guards: [AuthAdminGuard, RateLimitGuard],
    });
    app = started.app;
    caller = started.caller;
    resetCaller();
  });

  beforeEach(resetCaller);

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
    (role: string, extra: Row = {}): Setup =>
    () => {
      caller.role = role;
      Object.assign(caller, extra);
    };
  const withNoRole: Setup = () => {
    delete caller.role;
  };
  const asScope =
    (scope: Record<string, unknown>): Setup =>
    () => {
      caller.scope = scope;
    };
  const withClaims =
    (claims: Row): Setup =>
    () => {
      for (const [key, value] of Object.entries(claims)) {
        if (value === undefined) delete caller[key];
        else caller[key] = value;
      }
    };

  const TH = { kind: 'country', countryCodes: ['TH'] };
  const VN = { kind: 'country', countryCodes: ['VN'] };
  const FOUR_PERMISSIONS = [
    'conversion:view',
    'users:view',
    'withdraw:view',
    'brands:view',
  ];

  const STEPS: Step[] = [
    {
      n: '101',
      slug: 'q-missing-is-refused-with-the-lookup-words-and-nothing-is-read',
      request: { method: 'POST', path: '/admin/lookup', body: {} },
    },
    {
      n: '102',
      slug: 'q-of-spaces-only-is-refused-and-nothing-is-read',
      request: lookup('   '),
    },
    {
      n: '103',
      slug: 'q-of-2-characters-is-refused-and-nothing-is-read',
      request: lookup('ab'),
    },
    {
      n: '104',
      slug: 'q-of-3-characters-is-read-and-finds-nobody',
      request: lookup('zzz'),
    },
    {
      n: '105',
      slug: 'q-of-120-characters-is-read',
      request: lookup('x'.repeat(120)),
    },
    {
      n: '106',
      slug: 'q-of-121-characters-is-refused-and-nothing-is-read',
      request: lookup('x'.repeat(121)),
    },
    {
      n: '107',
      slug: 'q-with-spaces-around-it-is-trimmed-before-it-is-read-and-logged',
      request: lookup('  quokka  '),
    },
    {
      n: '108',
      slug: 'q-that-is-a-number-is-refused-and-nothing-is-read',
      request: lookup(123456),
    },
    {
      n: '109',
      slug: 'q-that-is-a-list-is-refused-and-nothing-is-read',
      request: lookup(['quokka']),
    },
    {
      n: '110',
      slug: 'another-key-in-the-body-is-refused-and-nothing-is-read',
      request: {
        method: 'POST',
        path: '/admin/lookup',
        body: { q: 'quokka', extra: 1 },
      },
    },
    {
      n: '111',
      slug: 'q-with-the-last-control-character-below-the-space-is-refused',
      request: lookup('quo\u001fkka'),
    },
    {
      n: '112',
      slug: 'q-with-a-space-inside-is-read',
      request: lookup('quo kka'),
    },
    {
      n: '113',
      slug: 'q-with-a-tilde-inside-is-read',
      request: lookup('quo~kka'),
    },
    {
      n: '114',
      slug: 'q-with-the-delete-character-is-refused',
      request: lookup('quo\u007fkka'),
    },
    {
      n: '115',
      slug: 'q-with-the-first-c1-control-character-is-refused',
      request: lookup('quo\u0080kka'),
    },
    {
      n: '116',
      slug: 'q-with-the-last-c1-control-character-is-refused',
      request: lookup('quo\u009fkka'),
    },
    {
      n: '117',
      slug: 'q-with-a-no-break-space-inside-is-read',
      request: lookup('quo\u00a0kka'),
    },
    {
      n: '118',
      slug: 'q-with-a-tab-inside-is-refused',
      request: lookup('quo\tkka'),
    },
    {
      n: '119',
      slug: 'q-with-a-line-feed-inside-is-refused',
      request: lookup('quo\nkka'),
    },
    {
      n: '120',
      slug: 'q-of-2-characters-with-spaces-around-it-is-refused-after-the-trim',
      request: lookup(' ab '),
    },
    {
      n: '201',
      slug: 'member-id-finds-that-member-and-logs-an-objectid-search',
      request: lookup(typed(1)),
    },
    {
      n: '202',
      slug: 'member-id-in-upper-case-finds-the-member',
      request: lookup(typed(1).toUpperCase()),
    },
    {
      n: '203',
      slug: 'id-of-an-erased-member-finds-nobody',
      request: lookup(typed(7)),
    },
    {
      n: '204',
      slug: 'id-of-no-member-finds-nobody',
      request: lookup(typed(999)),
    },
    {
      n: '205',
      slug: 'id-that-a-member-a-payout-and-a-claim-share-finds-all-three',
      request: lookup(SHARED),
    },
    {
      n: '206',
      slug: 'country-team-of-vietnam-does-not-find-a-thai-member-by-id',
      request: lookup(typed(1)),
      setup: asScope(VN),
    },
    {
      n: '207',
      slug: 'country-team-of-thailand-does-not-find-a-member-with-no-market-by-id',
      request: lookup(typed(8)),
      setup: asScope(TH),
    },
    {
      n: '208',
      slug: 'head-office-finds-a-member-with-no-market-by-id',
      request: lookup(typed(8)),
    },
    {
      n: '222',
      slug: 'country-team-of-thailand-finds-only-the-member-of-its-market-by-email',
      request: lookup('lemur.one@example.invalid'),
      setup: asScope(TH),
    },
    {
      n: '224',
      slug: 'email-typed-with-the-stored-capital-finds-the-capital-email',
      request: lookup('Lemur.Two@'),
    },
    {
      n: '225',
      slug: 'email-typed-in-lower-case-does-not-find-the-capital-email',
      request: lookup('lemur.two@'),
    },
    {
      n: '229',
      slug: 'email-start-typed-with-the-stored-capital-without-an-at-sign-finds-the-capital-email',
      request: lookup('Lemur.T'),
    },
    {
      n: '301',
      slug: 'phone-with-a-zero-finds-the-mobile-numbers-and-the-plus-66-forms',
      request: lookup('08000002'),
    },
    {
      n: '302',
      slug: 'phone-in-the-plus-66-form-finds-the-plus-forms-and-the-zero-forms',
      request: lookup('+6680000020'),
    },
    {
      n: '303',
      slug: 'phone-with-spaces-dashes-and-brackets-is-read-without-them',
      request: lookup('(080) 000-02'),
    },
    {
      n: '304',
      slug: 'phone-with-no-zero-and-no-plus-reads-the-mobile-column-only',
      request: lookup('800000203'),
    },
    {
      n: '305',
      slug: 'phone-of-3-digits-is-a-phone',
      request: lookup('091'),
    },
    {
      n: '306',
      slug: 'plus-and-2-digits-is-read-as-a-name-and-finds-the-username-that-holds-it',
      request: lookup('+08'),
    },
    {
      n: '307',
      slug: 'phone-with-a-zero-finds-a-member-who-has-only-a-verified-number',
      request: lookup('0800000203'),
    },
    {
      n: '308',
      slug: 'verified-column-is-not-read-for-a-number-that-starts-with-a-zero',
      request: lookup('0800000299'),
    },
    {
      n: '309',
      slug: 'blank-mobile-shows-the-verified-number-in-the-mask',
      request: lookup('+66800000230'),
    },
    {
      n: '310',
      slug: 'phone-of-7-digits-is-logged-as-text',
      request: lookup('0800000'),
    },
    {
      n: '311',
      slug: 'country-team-of-thailand-finds-only-the-phones-of-its-market',
      request: lookup('08000002'),
      setup: asScope(TH),
    },
    {
      n: '312',
      slug: 'country-team-of-vietnam-finds-only-the-phones-of-its-market',
      request: lookup('08000002'),
      setup: asScope(VN),
    },
    {
      n: '313',
      slug: 'phone-that-is-the-username-of-a-member-is-not-read-from-the-username',
      request: lookup('0800000111'),
    },
    {
      n: '401',
      slug: 'name-finds-usernames-that-hold-it-and-emails-that-start-with-it-newest-first',
      request: lookup('quokka'),
    },
    {
      n: '402',
      slug: 'name-in-capitals-finds-the-same-members',
      request: lookup('QUOKKA'),
    },
    {
      n: '403',
      slug: 'name-with-a-dot-reads-the-dot-as-a-dot',
      request: lookup('quokka.'),
    },
    {
      n: '404',
      slug: 'country-team-of-thailand-finds-only-the-members-of-its-market-by-name',
      request: lookup('quokka'),
      setup: asScope(TH),
    },
    {
      n: '405',
      slug: 'country-team-of-vietnam-finds-only-the-members-of-its-market-by-name',
      request: lookup('quokka'),
      setup: asScope(VN),
    },
    {
      n: '406',
      slug: 'country-team-of-two-markets-does-not-find-a-member-with-no-market',
      request: lookup('quokka'),
      setup: asScope({ kind: 'country', countryCodes: ['TH', 'VN'] }),
    },
    {
      n: '407',
      slug: 'region-team-finds-the-members-of-the-markets-in-its-region',
      request: lookup('quokka'),
      setup: asScope({ kind: 'region', regionIds: ['sea'] }),
    },
    {
      n: '408',
      slug: 'member-with-no-username-is-found-by-its-email-and-has-no-name',
      request: lookup('nameless'),
    },
    {
      n: '409',
      slug: 'username-that-is-a-phone-number-is-masked',
      request: lookup('phonename'),
    },
    {
      n: '410',
      slug: 'username-with-an-at-sign-is-masked',
      request: lookup('has'),
    },
    {
      n: '411',
      slug: 'username-that-is-the-local-part-of-the-email-is-masked',
      request: lookup('mask'),
    },
    {
      n: '412',
      slug: 'name-held-by-12-members-lists-the-newest-10-and-says-there-are-more',
      request: lookup('pangolin'),
    },
    {
      n: '413',
      slug: 'name-held-by-11-members-lists-the-newest-10-and-says-there-are-more',
      request: lookup('ocelot'),
    },
    {
      n: '414',
      slug: 'name-held-by-10-members-lists-all-10-and-says-no-more',
      request: lookup('narwhal'),
    },
    {
      n: '501',
      slug: 'record-id-finds-the-record-stored-with-a-number-id-and-then-the-record-that-holds-it-as-an-order-number',
      request: lookup('700001'),
    },
    {
      n: '502',
      slug: 'record-id-finds-a-record-of-another-market-and-trims-and-lower-cases-its-status',
      request: lookup('700002'),
    },
    {
      n: '504',
      slug: 'record-id-of-16-digits-that-is-a-safe-integer-is-read',
      request: lookup('9007199254740991'),
    },
    {
      n: '505',
      slug: 'record-id-of-16-digits-that-is-not-a-safe-integer-is-not-read',
      request: lookup('9007199254740992'),
    },
    {
      n: '506',
      slug: 'record-id-with-a-leading-zero-is-not-a-record-id',
      request: lookup('0700001'),
    },
    {
      n: '507',
      slug: 'record-id-of-17-digits-is-not-a-record-id',
      request: lookup('12345678901234567'),
    },
    {
      n: '508',
      slug: 'record-with-no-member-no-merchant-no-name-no-time-and-no-status-answers-nulls',
      request: lookup('700008'),
    },
    {
      n: '509',
      slug: 'record-with-a-member-id-in-capitals-answers-it-in-lower-case-and-folds-paid',
      request: lookup('700003'),
    },
    {
      n: '510',
      slug: 'record-found-by-its-id-and-by-its-order-number-is-listed-once',
      request: lookup('700010'),
    },
    {
      n: '511',
      slug: 'country-team-of-thailand-finds-a-record-with-no-market',
      request: lookup('700003'),
      setup: asScope(TH),
    },
    {
      n: '512',
      slug: 'country-team-of-thailand-does-not-find-a-record-of-vietnam',
      request: lookup('700002'),
      setup: asScope(TH),
    },
    {
      n: '513',
      slug: 'country-team-of-vietnam-does-not-find-a-record-with-no-market',
      request: lookup('700003'),
      setup: asScope(VN),
    },
    {
      n: '514',
      slug: 'country-team-of-vietnam-finds-a-record-of-vietnam',
      request: lookup('700002'),
      setup: asScope(VN),
    },
    {
      n: '515',
      slug: 'record-stored-with-a-text-id-is-not-found-by-its-id',
      request: lookup('700012'),
    },
    {
      n: '516',
      slug: 'record-with-a-member-id-that-is-not-hex-answers-no-member',
      request: lookup('700013'),
    },
    {
      n: '517',
      slug: 'record-time-stored-as-text-is-answered-as-an-iso-time',
      request: lookup('700014'),
    },
    {
      n: '518',
      slug: 'record-time-stored-as-text-that-is-not-a-date-answers-null',
      request: lookup('700015'),
    },
    {
      n: '601',
      slug: 'payout-id-finds-the-payout',
      request: lookup(hexId('4c0a', 1)),
    },
    {
      n: '602',
      slug: 'payout-with-no-member-and-no-status-answers-nulls',
      request: lookup(hexId('4c0a', 4)),
    },
    {
      n: '603',
      slug: 'head-office-finds-a-payout-with-no-market',
      request: lookup(hexId('4c0a', 3)),
    },
    {
      n: '604',
      slug: 'country-team-of-thailand-finds-a-payout-with-no-market',
      request: lookup(hexId('4c0a', 3)),
      setup: asScope(TH),
    },
    {
      n: '605',
      slug: 'country-team-of-vietnam-does-not-find-a-payout-with-no-market',
      request: lookup(hexId('4c0a', 3)),
      setup: asScope(VN),
    },
    {
      n: '606',
      slug: 'country-team-of-thailand-does-not-find-a-payout-of-vietnam',
      request: lookup(hexId('4c0a', 2)),
      setup: asScope(TH),
    },
    {
      n: '607',
      slug: 'claim-id-finds-the-claim-and-reads-the-market-of-its-owner',
      request: lookup(hexId('4c0d', 1)),
    },
    {
      n: '608',
      slug: 'claim-with-its-order-number-in-the-other-field-answers-it',
      request: lookup(hexId('4c0d', 5)),
    },
    {
      n: '609',
      slug: 'head-office-finds-a-claim-whose-owner-is-gone-with-no-market',
      request: lookup(hexId('4c0d', 4)),
    },
    {
      n: '610',
      slug: 'head-office-finds-a-claim-with-no-owner-and-reads-no-owner',
      request: lookup(hexId('4c0d', 3)),
    },
    {
      n: '611',
      slug: 'head-office-finds-a-claim-whose-owner-has-no-market',
      request: lookup(hexId('4c0d', 6)),
    },
    {
      n: '612',
      slug: 'country-team-of-thailand-finds-the-claim-of-a-thai-member',
      request: lookup(hexId('4c0d', 1)),
      setup: asScope(TH),
    },
    {
      n: '613',
      slug: 'country-team-of-thailand-does-not-find-the-claim-of-a-vietnamese-member',
      request: lookup(hexId('4c0d', 2)),
      setup: asScope(TH),
    },
    {
      n: '614',
      slug: 'country-team-of-thailand-does-not-find-a-claim-whose-owner-is-gone',
      request: lookup(hexId('4c0d', 4)),
      setup: asScope(TH),
    },
    {
      n: '615',
      slug: 'country-team-of-thailand-does-not-find-a-claim-whose-owner-has-no-market',
      request: lookup(hexId('4c0d', 6)),
      setup: asScope(TH),
    },
    {
      n: '616',
      slug: 'country-team-of-thailand-finds-the-member-the-payout-and-the-claim-that-share-an-id',
      request: lookup(SHARED),
      setup: asScope(TH),
    },
    {
      n: '617',
      slug: 'country-team-of-thailand-does-not-find-a-claim-with-no-owner',
      request: lookup(hexId('4c0d', 3)),
      setup: asScope(TH),
    },
    {
      n: '701',
      slug: 'order-number-finds-the-records-that-hold-it-in-their-keys-newest-first-and-not-the-stale-one',
      request: lookup('SYN-ORD-2001'),
    },
    {
      n: '702',
      slug: 'order-number-in-lower-case-is-read-in-upper-case',
      request: lookup('syn-ord-2001'),
    },
    {
      n: '703',
      slug: 'order-number-in-full-width-letters-is-folded-before-it-is-read',
      request: lookup(
        '\uFF33\uFF39\uFF2E-\uFF2F\uFF32\uFF24-\uFF12\uFF10\uFF10\uFF11',
      ),
    },
    {
      n: '704',
      slug: 'order-number-with-dot-underscore-slash-and-dash-is-read',
      request: lookup('SYN.ORD_2003/A-1'),
    },
    {
      n: '705',
      slug: 'order-number-found-through-its-second-key',
      request: lookup('OTHER-KEY-2002'),
    },
    {
      n: '706',
      slug: 'text-of-3-characters-is-not-read-as-an-order-number',
      request: lookup('a-1'),
    },
    {
      n: '707',
      slug: 'text-of-4-characters-with-a-digit-is-read-as-an-order-number',
      request: lookup('a-12'),
    },
    {
      n: '708',
      slug: 'order-number-of-64-characters-is-read',
      request: lookup(`${'Z'.repeat(63)}1`),
    },
    {
      n: '709',
      slug: 'text-of-65-characters-is-not-read-as-an-order-number',
      request: lookup(`${'Z'.repeat(64)}1`),
    },
    {
      n: '710',
      slug: 'text-with-a-space-is-not-read-as-an-order-number',
      request: lookup('syn ord 2001'),
    },
    {
      n: '711',
      slug: 'text-with-no-digit-is-not-read-as-an-order-number',
      request: lookup('abcdef'),
    },
    {
      n: '712',
      slug: 'date-is-not-read-as-an-order-number',
      request: lookup('2026-11-15'),
    },
    {
      n: '713',
      slug: 'order-number-held-by-12-records-lists-the-newest-10-and-says-there-are-more',
      request: lookup('SYN-CAP-3001'),
    },
    {
      n: '714',
      slug: 'order-number-held-by-11-records-lists-the-newest-10-and-says-there-are-more',
      request: lookup('SYN-CAP-3002'),
    },
    {
      n: '715',
      slug: 'order-number-held-by-10-records-lists-all-10-and-says-no-more',
      request: lookup('SYN-CAP-3003'),
    },
    {
      n: '716',
      slug: 'country-team-of-thailand-finds-the-order-records-of-its-market-and-with-no-market',
      request: lookup('SYN-ORD-2001'),
      setup: asScope(TH),
    },
    {
      n: '717',
      slug: 'country-team-of-vietnam-finds-the-order-records-of-its-market-only',
      request: lookup('SYN-ORD-2001'),
      setup: asScope(VN),
    },
    {
      n: '718',
      slug: 'order-record-with-no-record-id-answers-an-empty-id',
      request: lookup('SYN-ORD-2016'),
    },
    {
      n: '719',
      slug: 'record-id-that-is-also-the-order-number-of-10-other-records-lists-the-id-record-and-the-newest-9-and-says-there-are-more',
      request: lookup('700090'),
    },
    {
      n: '802',
      slug: 'order-number-read-fails-with-an-error-and-the-answer-says-order-numbers-are-unavailable',
      request: lookup('700001'),
      hooks: failSql(/ANY\(order_number_keys\)/i),
    },
    {
      n: '803',
      slug: 'order-number-read-fails-with-a-value-that-is-not-an-error-and-the-warning-says-unknown',
      request: lookup('700001'),
      hooks: failSql(/ANY\(order_number_keys\)/i, 'plain text'),
    },
    {
      n: '901',
      slug: 'viewer-looks-up-a-member',
      request: lookup('quokka'),
      setup: asRole('viewer'),
    },
    {
      n: '902',
      slug: 'caller-with-no-role-is-read-as-viewer-and-looks-up-a-member',
      request: lookup('quokka'),
      setup: withNoRole,
    },
    {
      n: '903',
      slug: 'custom-role-with-no-permission-is-refused-and-nothing-is-read',
      request: lookup('quokka'),
      setup: asRole('custom-role-1'),
    },
    {
      n: '904',
      slug: 'custom-role-with-the-four-view-permissions-is-let-in',
      request: lookup('quokka'),
      setup: asRole('custom-role-1', { permissions: FOUR_PERMISSIONS }),
    },
    ...FOUR_PERMISSIONS.map((missing, i) => ({
      n: `${905 + i}`,
      slug: `custom-role-without-${missing.replace(':', '-')}-is-refused`,
      request: lookup('quokka'),
      setup: asRole('custom-role-1', {
        permissions: FOUR_PERMISSIONS.filter((one) => one !== missing),
      }),
    })),
    {
      n: '910',
      slug: 'country-team-with-no-country-finds-nothing-and-reads-nothing',
      request: lookup('quokka'),
      setup: asScope({ kind: 'country', countryCodes: [] }),
    },
    {
      n: '911',
      slug: 'region-team-of-an-unknown-region-finds-nothing-and-reads-nothing',
      request: lookup('quokka'),
      setup: asScope({ kind: 'region', regionIds: ['nowhere'] }),
    },
    {
      n: '920',
      slug: 'caller-with-no-subject-is-refused-only-after-the-reads',
      request: lookup('quokka'),
      setup: withClaims({ sub: undefined }),
    },
    {
      n: '921',
      slug: 'access-row-label-falls-back-to-the-email-claim',
      request: lookup('quokka'),
      setup: withClaims({
        username: undefined,
        email: 'recorder-claim@example.invalid',
      }),
    },
    {
      n: '922',
      slug: 'access-row-label-falls-back-to-the-subject',
      request: lookup('quokka'),
      setup: withClaims({ username: undefined, email: undefined }),
    },
    {
      n: '923',
      slug: 'agent-header-webmcp-is-marked-on-the-access-row',
      request: lookup('quokka', { [ADMIN_AGENT_HEADER]: 'webmcp' }),
    },
    {
      n: '924',
      slug: 'agent-header-with-another-value-is-not-marked-on-the-access-row',
      request: lookup('quokka', { [ADMIN_AGENT_HEADER]: 'other-agent' }),
    },
    {
      n: '930',
      slug: 'member-read-fails-and-answers-500-after-the-record-reads-were-sent',
      request: lookup('700001'),
      hooks: failSql(/FROM\s+"?users"?/i),
    },
    {
      n: '931',
      slug: 'record-id-read-fails-and-answers-500-after-the-other-reads-were-sent',
      request: lookup('700001'),
      hooks: failSql(/conversion_id\s*=/i),
    },
    {
      n: '932',
      slug: 'payout-read-fails-and-answers-500-after-the-other-reads-were-sent',
      request: lookup(hexId('4c0a', 1)),
      hooks: failSql(/FROM\s+"?withdraws"?/i),
    },
    {
      n: '933',
      slug: 'claim-read-fails-and-answers-500-after-the-other-reads-were-sent',
      request: lookup(hexId('4c0d', 1)),
      hooks: failSql(/FROM\s+"?mission_orders"?/i),
    },
    {
      n: '934',
      slug: 'claim-owner-read-fails-and-answers-500-after-the-claim-was-read',
      request: lookup(hexId('4c0d', 1)),
      hooks: failSql(
        (sql, params) =>
          /FROM\s+"?users"?/i.test(sql) &&
          JSON.stringify(params).includes('4c0b00000000000000000001'),
      ),
    },
    {
      n: '935',
      slug: 'access-log-write-fails-and-answers-500-after-the-reads',
      request: lookup('quokka'),
      hooks: failSql(/INSERT INTO[\s\S]*admin_activity_events/i),
    },
  ];

  it('uses each step number once and a unique name', () => {
    expect(new Set(STEPS.map((step) => step.n)).size).toBe(STEPS.length);
    expect(new Set(STEPS.map((step) => step.slug)).size).toBe(STEPS.length);
  });

  for (const s of STEPS) {
    const name = `${s.n}-${s.slug}`;
    it(name, async () => {
      resetCaller();
      const undo = s.setup ? await s.setup() : undefined;
      try {
        await replayAdminF6HttpStep({
          pool,
          httpServer: app!.getHttpServer(),
          dir: DIR,
          name,
          req: s.request,
          replayed,
          schema: SCHEMA,
          hooks: s.hooks,
          logsEffect: loggedLines(),
          normalizeRecorded: (rec) => ({
            ...rec,
            effects: {
              admin_activity_events:
                (rec.effects as Record<string, unknown>)
                  ?.admin_activity_events ?? [],
              logs: (rec.effects as Record<string, unknown>)?.logs ?? [],
            },
          }),
        });
      } finally {
        if (typeof undo === 'function') await undo();
      }
    });
  }
});
