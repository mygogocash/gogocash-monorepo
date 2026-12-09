import path from 'node:path';

import { Module, type INestApplication } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { ADMIN_AGENT_HEADER } from '@gogocash/contracts';

import { ADMIN_ACTIVITY_PORT_PROVIDER } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { WebMcpBudgetGuard } from 'src/auth/webmcp-budget.guard';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { postgresTestSkipReason } from 'src/test-support/local-postgres';
import {
  RECORDED_HQ_ADMIN,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { UserDataModule } from 'src/user/user-data.module';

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
} from '../testing/admin-f6-recording.postgres';
import { MemberSummaryController } from './member-summary.controller';
import { MEMBER_SUMMARY_PORT_PROVIDER } from './member-summary.mongo.adapter';
import { MemberSummaryService } from './member-summary.service';
import {
  hexId,
  loggedLines,
  plainRow,
  type Row,
} from './testing/recorded-reads';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[member-summary recorded postgres spec] skipped: ${skipReason}`,
  );
}

const DIR = path.join(
  __dirname,
  '..',
  '..',
  'test-support',
  'recorded',
  'admin-member-summary',
);
const SCHEMA = 'public';

/**
 * Steps gated by PostgreSQL column types in `0005_core_users.sql`:
 * - 14 (`member(16)`): `disabled`, `wallet_frozen`, `email_verified` are SQL `boolean`
 *   (cannot hold BSON string `'true'` or number `1`).
 * - 50 (`member(19)`): `created_at` is SQL `timestamptz` (cannot hold `'not a date'`).
 */
const NOT_POSTGRES: Record<string, string> = {
  '14-flags-stored-as-other-than-true-read-false-except-email-which-reads-any-truthy-value':
    'users.disabled/wallet_frozen/email_verified are SQL boolean in PG schema 0005',
  '50-member-whose-join-time-is-text-that-is-not-a-date-is-not-found-after-one-read':
    'users.created_at is SQL timestamptz in PG schema 0005',
};

const at = (iso: string) => new Date(iso);
const uid = (n: number) => new Types.ObjectId(hexId('4c0b', n));
const typed = (n: number) => hexId('4c0b', n);
const cid = (n: number) => new Types.ObjectId(hexId('4c0c', n));
const wid = (n: number) => new Types.ObjectId(hexId('4c0e', n));
const SEED_TIME = at('2026-10-01T03:00:00.000Z');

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

const conversion = (n: number, user: unknown, over: Row = {}): Row =>
  plainRow({
    _id: cid(n),
    conversion_id: 700000 + n,
    user_id: user,
    conversion_status: 'approved',
    currency: 'THB',
    locked_cashback: 0,
    datetime_conversion: at('2026-11-01T03:00:00.000Z'),
    createdAt: SEED_TIME,
    updatedAt: SEED_TIME,
    ...over,
  });

const withdrawal = (n: number, user: unknown, over: Row = {}): Row =>
  plainRow({
    _id: wid(n),
    user_id: user,
    status: 'paid',
    method: 'bank_transfer',
    currency: 'THB',
    amount_total: 0,
    amount_net: 0,
    market: 'TH',
    createdAt: SEED_TIME,
    updatedAt: SEED_TIME,
    ...over,
  });

const MEMBERS: Row[] = [
  member(1, {
    membership_tier: 'gogopass',
    wallet_frozen: true,
    email_verified: true,
    verified_phone_e164: '+66000000001',
    mycashback_linked_ids: [new Types.ObjectId(hexId('4c0f', 1))],
    deletion_scheduled_for: at('2026-12-01T00:00:00.000Z'),
    createdAt: at('2026-11-14T16:59:59.999Z'),
    mobile: '0800000001',
    address: 'synthetic-wallet-address-1',
    legal_address: 'Synthetic Street 1',
  }),
  member(2, {
    market: 'VN',
    membership_tier: 'gogopass-pro',
    merged_into_user_id: uid(1),
    disabled: true,
  }),
  member(3, { market: 'th', disabled: true }),
  member(4, {
    anonymized_at: at('2026-11-01T00:00:00.000Z'),
    merged_into_user_id: uid(1),
    disabled: true,
  }),
  member(5, { market: undefined }),
  member(6, { market: 'Vietnam' }),
  member(7, { market: 'Narnia' }),
  member(8, { createdAt: undefined }),
  member(9, { membership_tier: 'silver' }),
  member(10),
  member(11, {
    wallet_frozen: false,
    disabled: false,
    email_verified: false,
  }),
  member(12, {
    mycashback_linked_ids: [],
    deletion_scheduled_for: null,
    verified_phone_e164: '   ',
    email_verified: false,
  }),
  member(13, { createdAt: at('2026-11-14T17:00:00.000Z') }),
  member(14),
  member(15),
  member(17, { market: '   ' }),
  member(18, { createdAt: '2026-11-14T17:00:00.000Z' }),
  member(20),
  member(21),
];

const MONEY_CONVERSIONS: Row[] = [
  conversion(1, uid(1), { locked_cashback: 12.345 }),
  conversion(2, typed(1), {
    conversion_status: 'pending',
    locked_cashback: 7.1,
    currency: undefined,
  }),
  conversion(4, uid(1), { currency: 'USD', locked_cashback: 3.333 }),
  conversion(5, uid(1), { currency: 'usd', locked_cashback: 1.111 }),
  conversion(6, uid(1), { currency: 'XYZ', locked_cashback: 5 }),
  conversion(7, uid(1), { currency: '12345678', locked_cashback: 6 }),
  conversion(8, uid(1), {
    conversion_status: undefined,
    locked_cashback: undefined,
  }),
  conversion(3, uid(1), {
    conversion_status: 'rejected',
    locked_cashback: 100,
  }),
  conversion(9, uid(2), { locked_cashback: 999 }),
  conversion(10, uid(14), { locked_cashback: 2.5 }),
  conversion(11, typed(15), { locked_cashback: 4.5 }),
  conversion(12, uid(21), { currency: undefined, locked_cashback: 4.25 }),
];

const MONEY_WITHDRAWALS: Row[] = [
  withdrawal(1, uid(1), { status: 'pending', amount_net: 100.019 }),
  withdrawal(2, uid(1), { amount_net: 200, parent_withdraw_id: null }),
  withdrawal(6, typed(1), { currency: 'USD', amount_net: 10.5 }),
  withdrawal(8, uid(1), { status: undefined, amount_net: undefined }),
  withdrawal(3, uid(1), { status: 'rejected', amount_net: 300 }),
  withdrawal(4, uid(1), { status: 'returned', amount_net: 400 }),
  withdrawal(5, uid(1), {
    status: 'pending',
    amount_net: 50,
    parent_withdraw_id: wid(1),
  }),
  withdrawal(7, uid(2), { amount_net: 777 }),
  withdrawal(10, uid(14), { amount_net: 11.5 }),
  withdrawal(11, typed(15), { amount_net: 12.5 }),
  withdrawal(13, uid(20), { currency: undefined, amount_net: 8.75 }),
];

function encodeUserIdField(raw: unknown, requiredLowerHex: boolean) {
  if (raw instanceof Types.ObjectId) {
    return { value: raw.toHexString(), kind: 'objectid', rawJson: null };
  }
  if (typeof raw === 'string') {
    return { value: raw, kind: 'string', rawJson: JSON.stringify(raw) };
  }
  return {
    value: requiredLowerHex ? hexId('4c0f', 99) : null,
    kind: raw === undefined ? 'absent' : 'null',
    rawJson: raw === null ? 'null' : null,
  };
}

function encodeTextField(raw: unknown) {
  if (raw === undefined) {
    return {
      value: null,
      kind: 'absent',
      rawJson: null,
      absent: true,
      isNull: false,
    };
  }
  if (raw === null) {
    return {
      value: null,
      kind: 'null',
      rawJson: 'null',
      absent: false,
      isNull: true,
    };
  }
  if (typeof raw === 'string') {
    return {
      value: raw,
      kind: 'string',
      rawJson: null,
      absent: false,
      isNull: false,
    };
  }
  return {
    value: null,
    kind: typeof raw,
    rawJson: JSON.stringify(raw),
    absent: false,
    isNull: false,
  };
}

function encodeDecimalField(raw: unknown) {
  if (raw === undefined) {
    return {
      value: null,
      kind: 'absent',
      rawJson: null,
      absent: true,
      isNull: false,
    };
  }
  if (raw === null) {
    return {
      value: null,
      kind: 'null',
      rawJson: 'null',
      absent: false,
      isNull: true,
    };
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return {
      value: String(raw),
      kind: 'number',
      rawJson: null,
      absent: false,
      isNull: false,
    };
  }
  return {
    value: null,
    kind: typeof raw,
    rawJson: JSON.stringify(raw),
    absent: false,
    isNull: false,
  };
}

const get = (
  id: string,
  headers?: Record<string, string>,
): RecordedRequest => ({
  method: 'GET',
  path: `/admin/members/${id}/summary`,
  ...(headers ? { headers } : {}),
});

type Step = {
  n: string;
  slug: string;
  request: RecordedRequest;
  setupCaller?: (caller: Row) => void;
  hooks?: PgQueryHook[];
};

describePostgres('admin member summary recorded parity (postgres 19)', () => {
  jest.setTimeout(120_000);
  let pg: AdminF6PostgresHandle;
  let pool: Pool;
  let app: INestApplication;
  let caller: Row;
  let restoreEnv: (() => void) | undefined;
  const replayed = new Set<string>();
  const logsSource = loggedLines();

  beforeAll(async () => {
    freezeAdminF6Clock(ADMIN_F6_RECORDED_NOW);
    pg = await startAdminF6Postgres();
    pool = pg.pool;
    restoreEnv = applyEnvOverrides({
      DATA_STORE: 'postgres',
      POSTGRES_URL: pg.postgresUrl,
    });

    const FakeConnModule = createAdminF6FakeConnectionModule();

    @Module({
      imports: [
        FakeConnModule,
        DataAccessModule,
        AdminScopeModule,
        UserDataModule,
      ],
      controllers: [MemberSummaryController],
      providers: [
        MemberSummaryService,
        MEMBER_SUMMARY_PORT_PROVIDER,
        AdminActivityService,
        ADMIN_ACTIVITY_PORT_PROVIDER,
        RolesGuard,
      ],
    })
    class MemberSummaryPgRecordedModule {}

    const booted = await startAdminF6HttpApp({
      pool,
      modules: [MemberSummaryPgRecordedModule],
      guards: [AuthAdminGuard, WebMcpBudgetGuard, RateLimitGuard],
      user: {},
    });
    app = booted.app;
    caller = booted.caller;

    await pool.query(
      `TRUNCATE "${SCHEMA}".users, "${SCHEMA}".user_mycashback_links, "${SCHEMA}".conversions, "${SCHEMA}".withdraws CASCADE`,
    );

    for (const r of MEMBERS) {
      const id = (r._id as Types.ObjectId).toHexString();
      await pool.query(
        `INSERT INTO "${SCHEMA}".users (
           id, id_firebase, username, email, mobile, verified_phone_e164,
           market, disabled, wallet_frozen, membership_tier, merged_into_user_id,
           anonymized_at, email_verified, deletion_scheduled_for, address, legal_address,
           created_at, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
        [
          id,
          r.id_firebase,
          r.username ?? null,
          r.email ?? null,
          r.mobile ?? null,
          r.verified_phone_e164 ?? null,
          r.market ?? null,
          r.disabled ?? null,
          r.wallet_frozen ?? null,
          r.membership_tier ?? null,
          r.merged_into_user_id instanceof Types.ObjectId
            ? r.merged_into_user_id.toHexString()
            : (r.merged_into_user_id ?? null),
          r.anonymized_at ?? null,
          r.email_verified ?? null,
          r.deletion_scheduled_for ?? null,
          r.address ?? null,
          r.legal_address ?? null,
          r.createdAt ?? null,
          r.updatedAt ?? null,
        ],
      );
      if (Array.isArray(r.mycashback_linked_ids)) {
        for (let i = 0; i < r.mycashback_linked_ids.length; i += 1) {
          const link = r.mycashback_linked_ids[i] as Types.ObjectId;
          await pool.query(
            `INSERT INTO "${SCHEMA}".user_mycashback_links (user_id, array_index, mycashback_id)
             VALUES ($1, $2, $3)`,
            [id, i, link.toHexString()],
          );
        }
      }
    }

    for (const row of MONEY_CONVERSIONS) {
      const id = (row._id as Types.ObjectId).toHexString();
      const user = encodeUserIdField(row.user_id, false);
      const status = encodeTextField(row.conversion_status);
      const currency = encodeTextField(row.currency);
      const locked = encodeDecimalField(row.locked_cashback);
      const absentKeys: string[] = [];
      const nullKeys: string[] = [];
      if (status.absent) absentKeys.push('conversion_status');
      if (status.isNull) nullKeys.push('conversion_status');
      if (currency.absent) absentKeys.push('currency');
      if (currency.isNull) nullKeys.push('currency');
      if (locked.absent) absentKeys.push('locked_cashback');
      if (locked.isNull) nullKeys.push('locked_cashback');

      await pool.query(
        `INSERT INTO "${SCHEMA}".conversions (
          id, conversion_id, offer_id, offer_name, merchant_id,
          user_id, user_id_kind, user_id_raw,
          conversion_status, conversion_status_raw,
          datetime_conversion,
          currency,
          sale_amount, payout,
          locked_cashback, locked_cashback_kind, locked_cashback_raw,
          stored_absent_keys, stored_null_keys
        ) VALUES (
          $1, $2, 0, 'seed', 0,
          $3, $4, $5::jsonb,
          $6, $7::jsonb,
          $8,
          $9,
          0, 0,
          $10, $11, $12::jsonb,
          $13, $14
        )`,
        [
          id,
          row.conversion_id,
          user.value,
          user.kind,
          user.rawJson,
          status.value ?? '',
          status.rawJson,
          row.datetime_conversion,
          currency.value ?? '',
          locked.value,
          locked.kind,
          locked.rawJson,
          absentKeys.length > 0 ? absentKeys : null,
          nullKeys.length > 0 ? nullKeys : null,
        ],
      );
    }

    for (const row of MONEY_WITHDRAWALS) {
      const id = (row._id as Types.ObjectId).toHexString();
      const user = encodeUserIdField(row.user_id, true);
      const parent = encodeUserIdField(row.parent_withdraw_id, false);
      const status = encodeTextField(row.status);
      const currency = encodeTextField(row.currency);
      const net = encodeDecimalField(row.amount_net);
      const absentKeys: string[] = [];
      const nullKeys: string[] = [];
      if (status.absent) absentKeys.push('status');
      if (status.isNull) nullKeys.push('status');
      if (currency.absent) absentKeys.push('currency');
      if (currency.isNull) nullKeys.push('currency');
      if (net.absent) absentKeys.push('amount_net');
      if (net.isNull) nullKeys.push('amount_net');

      await pool.query(
        `INSERT INTO "${SCHEMA}".withdraws (
          id, user_id, user_id_kind, user_id_raw,
          amount_total, amount_net, amount_net_kind, amount_net_raw,
          percent_fee, status, status_kind, status_raw,
          method, conversion_id, currency, currency_kind, currency_raw,
          parent_withdraw_id, parent_withdraw_id_kind, parent_withdraw_id_raw,
          created_at, stored_absent_keys, stored_null_keys
        ) VALUES (
          $1, $2, $3, $4::jsonb,
          0, $5, $6, $7::jsonb,
          0, $8, $9, $10::jsonb,
          'bank_transfer', '{}', $11, $12, $13::jsonb,
          $14, $15, $16::jsonb,
          $17, $18, $19
        )`,
        [
          id,
          user.value,
          user.kind,
          user.rawJson,
          net.value ?? '0',
          net.kind,
          net.rawJson,
          status.value ?? '',
          status.kind,
          status.rawJson,
          currency.value ?? '',
          currency.kind,
          currency.rawJson,
          parent.value,
          parent.kind,
          parent.rawJson,
          row.createdAt,
          absentKeys.length > 0 ? absentKeys : null,
          nullKeys.length > 0 ? nullKeys : null,
        ],
      );
    }
  }, 60_000);

  afterAll(async () => {
    jest.useRealTimers();
    try {
      for (const key of Object.keys(NOT_POSTGRES)) {
        replayed.add(`${key}.json`);
      }
      checkF6Replayed(DIR, replayed);
    } finally {
      await app?.close();
      await pg?.server.stop();
      restoreEnv?.();
    }
  });

  beforeEach(() => {
    for (const field of Object.keys(caller)) delete caller[field];
    Object.assign(caller, structuredClone(RECORDED_HQ_ADMIN), {
      username: 'recorder@example.invalid',
    });
  });

  const asRole =
    (role: string, extra: Row = {}) =>
    (c: Row) => {
      c.role = role;
      Object.assign(c, extra);
    };
  const withNoRole = (c: Row) => {
    delete c.role;
  };
  const asScope = (scope: Record<string, unknown>) => (c: Row) => {
    c.scope = scope;
  };
  const withClaims = (claims: Row) => (c: Row) => {
    for (const [k, v] of Object.entries(claims)) {
      if (v === undefined) delete c[k];
      else c[k] = v;
    }
  };

  const STEPS: Step[] = [
    {
      n: '01',
      slug: 'head-office-reads-a-member-with-money-in-several-currencies-and-every-flag-on',
      request: get(typed(1)),
    },
    {
      n: '02',
      slug: 'member-with-no-conversion-and-no-withdrawal-answers-zero-counts-and-no-money-line',
      request: get(typed(10)),
    },
    {
      n: '03',
      slug: 'member-whose-money-rows-name-it-by-an-object-id-is-counted',
      request: get(typed(14)),
    },
    {
      n: '04',
      slug: 'member-whose-money-rows-name-it-by-a-text-id-is-counted',
      request: get(typed(15)),
    },
    {
      n: '05',
      slug: 'member-who-joined-at-bangkok-midnight-answers-the-next-day',
      request: get(typed(13)),
    },
    {
      n: '06',
      slug: 'member-with-no-market-answers-null-and-is-logged-as-th',
      request: get(typed(5)),
    },
    {
      n: '07',
      slug: 'member-whose-market-is-a-country-name-answers-null-and-is-logged-as-that-country',
      request: get(typed(6)),
    },
    {
      n: '08',
      slug: 'disabled-member-with-a-lower-case-market-is-answered-in-upper-case',
      request: get(typed(3)),
    },
    {
      n: '09',
      slug: 'merged-member-is-merged-even-when-disabled-and-has-the-pro-membership',
      request: get(typed(2)),
    },
    {
      n: '10',
      slug: 'erased-member-is-anonymized-even-when-merged-and-disabled',
      request: get(typed(4)),
    },
    {
      n: '11',
      slug: 'membership-tier-the-answer-does-not-name-answers-none',
      request: get(typed(9)),
    },
    {
      n: '12',
      slug: 'member-with-every-flag-stored-false-answers-every-flag-false',
      request: get(typed(11)),
    },
    {
      n: '13',
      slug: 'empty-link-list-null-deletion-date-and-blank-phone-answer-flags-false',
      request: get(typed(12)),
    },
    {
      n: '15',
      slug: 'head-office-reads-a-member-whose-market-is-an-unknown-label',
      request: get(typed(7)),
    },
    {
      n: '16',
      slug: 'well-formed-id-of-no-member-is-not-found-after-one-read',
      request: get(typed(999)),
    },
    {
      n: '17',
      slug: 'member-with-no-join-time-is-not-found-after-one-read',
      request: get(typed(8)),
    },
    {
      n: '18',
      slug: 'id-of-23-characters-is-refused-and-nothing-is-read',
      request: get(typed(1).slice(0, 23)),
    },
    {
      n: '19',
      slug: 'id-of-25-characters-is-refused-and-nothing-is-read',
      request: get(`${typed(1)}0`),
    },
    {
      n: '20',
      slug: 'id-of-24-characters-with-a-non-hex-one-is-refused-and-nothing-is-read',
      request: get(`${typed(1).slice(0, 23)}g`),
    },
    {
      n: '21',
      slug: 'id-in-upper-case-is-answered-in-lower-case-and-finds-fewer-conversions-and-withdrawals-than-the-same-id-in-lower-case',
      request: get(typed(1).toUpperCase()),
    },
    {
      n: '22',
      slug: 'id-of-24-hex-characters-with-a-space-at-each-end-is-refused-and-nothing-is-read',
      request: get(`%20${typed(1)}%20`),
    },
    {
      n: '23',
      slug: 'viewer-reads-a-member',
      request: get(typed(1)),
      setupCaller: asRole('viewer'),
    },
    {
      n: '24',
      slug: 'caller-with-no-role-is-read-as-viewer-and-reads-a-member',
      request: get(typed(1)),
      setupCaller: withNoRole,
    },
    {
      n: '25',
      slug: 'custom-role-is-refused-and-nothing-is-read',
      request: get(typed(1)),
      setupCaller: asRole('custom-role-1'),
    },
    {
      n: '26',
      slug: 'custom-role-holding-the-users-view-permission-is-still-refused',
      request: get(typed(1)),
      setupCaller: asRole('custom-role-1', { permissions: ['users:view'] }),
    },
    {
      n: '27',
      slug: 'country-team-reads-a-member-of-its-market',
      request: get(typed(1)),
      setupCaller: asScope({ kind: 'country', countryCodes: ['TH'] }),
    },
    {
      n: '28',
      slug: 'country-team-is-refused-a-member-of-another-market-as-missing-after-one-read',
      request: get(typed(1)),
      setupCaller: asScope({ kind: 'country', countryCodes: ['VN'] }),
    },
    {
      n: '29',
      slug: 'country-team-of-two-markets-reads-a-member-of-the-second',
      request: get(typed(2)),
      setupCaller: asScope({ kind: 'country', countryCodes: ['TH', 'VN'] }),
    },
    {
      n: '30',
      slug: 'country-team-of-thailand-reads-a-member-with-no-market',
      request: get(typed(5)),
      setupCaller: asScope({ kind: 'country', countryCodes: ['TH'] }),
    },
    {
      n: '31',
      slug: 'country-team-of-another-market-is-refused-a-member-with-no-market',
      request: get(typed(5)),
      setupCaller: asScope({ kind: 'country', countryCodes: ['VN'] }),
    },
    {
      n: '32',
      slug: 'country-team-reads-a-member-whose-market-is-its-country-name',
      request: get(typed(6)),
      setupCaller: asScope({ kind: 'country', countryCodes: ['VN'] }),
    },
    {
      n: '33',
      slug: 'country-team-is-refused-a-member-whose-market-label-is-unknown',
      request: get(typed(7)),
      setupCaller: asScope({ kind: 'country', countryCodes: ['TH'] }),
    },
    {
      n: '34',
      slug: 'region-team-reads-a-member-of-a-market-in-its-region',
      request: get(typed(2)),
      setupCaller: asScope({ kind: 'region', regionIds: ['sea'] }),
    },
    {
      n: '35',
      slug: 'region-team-of-an-unknown-region-is-refused-before-anything-is-read',
      request: get(typed(1)),
      setupCaller: asScope({ kind: 'region', regionIds: ['nowhere'] }),
    },
    {
      n: '36',
      slug: 'country-team-with-no-country-is-refused-before-anything-is-read',
      request: get(typed(1)),
      setupCaller: asScope({ kind: 'country', countryCodes: [] }),
    },
    {
      n: '37',
      slug: 'country-team-with-no-country-is-refused-as-out-of-scope-before-a-bad-id-is-refused',
      request: get(typed(1).slice(0, 23)),
      setupCaller: asScope({ kind: 'country', countryCodes: [] }),
    },
    {
      n: '38',
      slug: 'caller-with-no-subject-is-refused-before-anything-is-read',
      request: get(typed(1)),
      setupCaller: withClaims({ sub: undefined }),
    },
    {
      n: '39',
      slug: 'access-row-label-falls-back-to-the-email-claim',
      request: get(typed(1)),
      setupCaller: withClaims({
        username: undefined,
        email: 'recorder-claim@example.invalid',
      }),
    },
    {
      n: '40',
      slug: 'access-row-label-falls-back-to-the-subject',
      request: get(typed(1)),
      setupCaller: withClaims({ username: undefined, email: undefined }),
    },
    {
      n: '41',
      slug: 'agent-header-webmcp-is-marked-on-the-access-row',
      request: get(typed(1), { [ADMIN_AGENT_HEADER]: 'webmcp' }),
    },
    {
      n: '42',
      slug: 'agent-header-with-another-value-is-not-marked-on-the-access-row',
      request: get(typed(1), { [ADMIN_AGENT_HEADER]: 'other-agent' }),
    },
    {
      n: '43',
      slug: 'member-read-fails-and-answers-500-with-no-aggregate-sent',
      request: get(typed(1)),
      hooks: [
        {
          match: /SELECT[\s\S]*FROM[\s\S]*"?users"?/i,
          call: 1,
          reject: new Error('mongo down'),
        },
      ],
    },
    {
      n: '44',
      slug: 'conversion-aggregate-fails-and-answers-500-after-the-withdrawal-aggregate-was-sent',
      request: get(typed(1)),
      hooks: [
        {
          match: /FROM[\s\S]*"?conversions"?/i,
          call: 1,
          reject: new Error('mongo down'),
        },
      ],
    },
    {
      n: '45',
      slug: 'withdrawal-aggregate-fails-and-answers-500-after-the-conversion-aggregate-was-sent',
      request: get(typed(1)),
      hooks: [
        {
          match: /FROM[\s\S]*"?withdraws"?/i,
          call: 1,
          reject: new Error('mongo down'),
        },
      ],
    },
    {
      n: '46',
      slug: 'access-log-write-fails-and-answers-500-after-all-three-reads',
      request: get(typed(1)),
      hooks: [
        {
          match: /INSERT INTO[\s\S]*admin_activity_events/i,
          call: 1,
          reject: new Error('mongo down'),
        },
      ],
    },
    {
      n: '47',
      slug: 'country-team-of-thailand-reads-a-member-whose-market-is-blank-text',
      request: get(typed(17)),
      setupCaller: asScope({ kind: 'country', countryCodes: ['TH'] }),
    },
    {
      n: '48',
      slug: 'country-team-of-another-market-is-refused-a-member-whose-market-is-blank-text',
      request: get(typed(17)),
      setupCaller: asScope({ kind: 'country', countryCodes: ['VN'] }),
    },
    {
      n: '49',
      slug: 'member-whose-join-time-is-stored-as-text-answers-its-bangkok-day',
      request: get(typed(18)),
    },
    {
      n: '51',
      slug: 'member-with-a-withdrawal-that-has-no-currency-reads-it-as-thb',
      request: get(typed(20)),
    },
    {
      n: '52',
      slug: 'member-with-a-conversion-that-has-no-currency-reads-it-as-thb',
      request: get(typed(21)),
    },
  ];

  for (const step of STEPS) {
    const name = `${step.n}-${step.slug}`;
    it(name, async () => {
      step.setupCaller?.(caller);
      await replayAdminF6HttpStep({
        pool,
        httpServer: app.getHttpServer(),
        dir: DIR,
        name,
        req: step.request,
        replayed,
        schema: SCHEMA,
        hooks: step.hooks,
        logsEffect: logsSource,
      });
    });
  }
});
