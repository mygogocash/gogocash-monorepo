import path from 'node:path';

import { Module, type INestApplication } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { ADMIN_ACTIVITY_PORT_PROVIDER } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { postgresTestSkipReason } from 'src/test-support/local-postgres';
import { type RecordedRequest } from 'src/test-support/recorded-response';
import { WithdrawService } from 'src/withdraw/withdraw.service';

import { RECORDING_ADMIN } from '../brand-grouping/testing/recorded-effects';
import {
  asCaller,
  setStepClock,
} from '../brand-grouping/testing/recording-kit';
import { withEnv } from '../gogopass/testing/recorded-reads';
import {
  STEP_CLOCK,
  type Row,
} from '../money-operations/testing/recording-effects';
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
} from '../testing/admin-f6-recording.postgres';
import { MemberMergeController } from './member-merge.controller';
import { MemberMergePreviewService } from './member-merge-preview.service';
import { MEMBER_MERGE_PORT_PROVIDER } from './member-merge.mongo.adapter';
import {
  ADMINS,
  CONVERSIONS,
  MEMBERSHIPS,
  PAYOUT_METHODS,
  POINTS,
  TIERS,
  USERS,
  WITHDRAWALS,
  balanceGateStandIn,
  gateBreaks,
  gateRefuses,
  hex,
  member,
} from './testing/recorded-merge-rows';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[member-merge recorded postgres spec] skipped: ${skipReason}`);
}

const DIR = path.join(
  __dirname,
  '..',
  '..',
  'test-support',
  'recorded',
  'admin-member-merge',
);
const SCHEMA = 'public';

/**
 * Steps gated by PostgreSQL DDL constraints (non-BSON types/CHECKs):
 * - 46 (`user(9)`): `users.merged_into_user_id` CHECK requires `^[0-9a-f]{24}$` (disallows `'not-an-id'`).
 * - 72 (`memberships(13)`): PG stores normalized 24-hex `memberships.user_id` (`supportsBsonMixedMembershipIds: false`).
 * - 76 (`points(10)`): `points.point` is `double precision NOT NULL` (disallows `'x'`).
 * - 78 (`user(21)`): `users.credit_score` is `exact_decimal` (disallows `'high'`).
 */
const NOT_POSTGRES: Record<string, string> = {
  '46-pointer-that-is-not-an-id-still-reads-as-closed':
    'users.merged_into_user_id CHECK requires 24-hex ObjectId in PG schema 0005',
  '72-membership-stored-under-the-string-form-of-the-id-is-not-read':
    'memberships.user_id does not store mixed BSON string vs ObjectId in PG (supportsBsonMixedMembershipIds: false)',
  '76-points-that-are-not-whole-are-cut-and-one-that-is-not-a-number-is-skipped':
    'points.point is SQL double precision NOT NULL in PG schema 0003',
  '78-member-with-odd-stored-values-is-shown-by-rule':
    'users.credit_score is SQL exact_decimal in PG schema 0005',
};

const PREVIEW = '/admin/member-merges/preview';
const get = (route: string): RecordedRequest => ({
  method: 'GET',
  path: route,
});
const preview = (userId: string, otherUserId: string) =>
  get(`${PREVIEW}?userId=${userId}&otherUserId=${otherUserId}`);
const compare = (a: number, b: number) => preview(hex(a), hex(b));
const post = (body?: unknown): RecordedRequest => ({
  method: 'POST',
  path: '/admin/member-merges',
  ...(body === undefined ? {} : { body }),
});

const COUNTRY = (...codes: string[]): Row => ({
  scope: { kind: 'country', countryCodes: codes },
});
const REGION = (...ids: string[]): Row => ({
  scope: { kind: 'region', regionIds: ids },
});
const SWITCH = 'MEMBER_MERGE_ENABLED';
const OFF = { [SWITCH]: undefined };

type Opts = {
  as?: Row;
  env?: Record<string, string | undefined>;
  extra?: (now: Date) => { users?: Row[]; memberships?: Row[] };
  gate?: Record<string, () => never>;
  hooks?: PgQueryHook[];
};
type Step = [name: string, req: RecordedRequest, opts?: Opts];

const FOUND_STEPS: Step[] = [
  ['01-two-members-are-compared-with-every-fact', compare(1, 2)],
  ['02-the-same-two-the-other-way-round-swap-member-and-other', compare(2, 1)],
  [
    '03-switch-off-is-the-block-and-the-facts-are-still-read',
    compare(1, 2),
    { env: OFF },
  ],
  [
    '04-switch-set-to-true-reads-as-off',
    compare(1, 2),
    { env: { [SWITCH]: 'true' } },
  ],
  [
    '05-switch-set-to-1-with-a-space-reads-as-off',
    compare(1, 2),
    { env: { [SWITCH]: '1 ' } },
  ],
  [
    '06-member-ids-in-capitals-are-read-in-lower-case',
    preview(hex(1).toUpperCase(), hex(2).toUpperCase()),
  ],
];

const ID_STEPS: Step[] = [
  ['10-no-member-id-is-refused', get(`${PREVIEW}?otherUserId=${hex(2)}`)],
  ['11-no-other-member-id-is-refused', get(`${PREVIEW}?userId=${hex(1)}`)],
  ['12-no-query-at-all-is-refused', get(PREVIEW)],
  ['13-member-id-that-is-not-24-hex-is-refused', preview('not-an-id', hex(2))],
  [
    '14-other-member-id-of-23-characters-is-refused',
    preview(hex(1), hex(2).slice(1)),
  ],
  ['15-the-same-member-twice-is-refused', compare(1, 1)],
  [
    '16-the-same-member-in-two-cases-is-refused',
    preview(hex(1), hex(1).toUpperCase()),
  ],
  [
    '17-member-id-sent-twice-is-refused',
    get(`${PREVIEW}?userId=${hex(1)}&userId=${hex(3)}&otherUserId=${hex(2)}`),
  ],
  [
    '18-another-query-key-is-refused',
    get(`${PREVIEW}?userId=${hex(1)}&otherUserId=${hex(2)}&market=TH`),
  ],
];

const MISSING_STEPS: Step[] = [
  ['20-member-that-no-account-holds-is-not-found', compare(98, 2)],
  ['21-other-member-that-no-account-holds-is-not-found', compare(1, 98)],
  ['22-two-members-that-no-account-holds-are-not-found', compare(97, 98)],
];

const SCOPE_STEPS: Step[] = [
  [
    '30-country-team-compares-two-members-of-its-market',
    compare(1, 2),
    { as: COUNTRY('TH') },
  ],
  [
    '31-country-team-is-refused-a-member-of-another-market',
    compare(3, 1),
    { as: COUNTRY('TH') },
  ],
  [
    '32-country-team-is-refused-when-the-other-member-is-of-another-market',
    compare(1, 3),
    { as: COUNTRY('TH') },
  ],
  ['33-head-office-compares-a-member-with-no-market', compare(4, 2)],
  [
    '34-country-team-is-refused-a-member-with-no-market',
    compare(4, 2),
    { as: COUNTRY('TH') },
  ],
  [
    '35-region-team-compares-members-of-two-markets-of-its-region',
    compare(1, 3),
    { as: REGION('sea') },
  ],
  [
    '36-country-team-with-no-country-is-refused',
    compare(1, 2),
    { as: COUNTRY() },
  ],
  [
    '37-country-team-of-two-markets-compares-a-member-of-each',
    compare(3, 1),
    { as: COUNTRY('VN', 'TH') },
  ],
  ['38-region-team-of-no-region-is-refused', compare(1, 2), { as: REGION() }],
];

const BLOCK_STEPS: Step[] = [
  ['40-erased-member-is-the-block-and-shows-the-deleted-name', compare(1, 5)],
  ['41-member-who-asked-for-deletion-is-the-block', compare(6, 1)],
  ['42-member-with-a-deletion-scheduled-is-the-block', compare(1, 16)],
  ['43-account-closed-into-another-names-it-and-is-the-block', compare(7, 2)],
  [
    '44-head-office-sees-the-name-of-a-kept-account-of-another-market',
    compare(8, 2),
  ],
  [
    '45-country-team-sees-only-the-id-of-a-kept-account-outside-its-market',
    compare(8, 2),
    { as: COUNTRY('TH') },
  ],
  ['47-pointer-to-an-account-that-is-gone-shows-its-id', compare(10, 2)],
  ['48-disabled-account-is-the-block', compare(2, 14)],
  [
    '49-frozen-wallet-is-the-block-and-names-the-admin-who-froze-it',
    compare(11, 2),
  ],
  [
    '50-frozen-wallet-shows-a-label-that-is-not-an-id-as-stored',
    compare(2, 12),
  ],
  ['51-frozen-wallet-shows-the-id-of-an-admin-who-is-gone', compare(13, 2)],
  ['52-frozen-wallet-with-a-blank-admin-shows-none', compare(17, 2)],
  [
    '53-frozen-wallet-shows-the-id-of-an-admin-with-a-blank-username',
    compare(33, 2),
  ],
  ['54-two-renewing-passes-are-the-block', compare(15, 18)],
  ['55-member-of-another-market-is-the-block-for-head-office', compare(1, 3)],
  [
    '56-other-member-of-another-market-is-named-before-the-member',
    compare(3, 96),
    { extra: () => ({ users: [abroad(96)] }) },
  ],
  ['57-a-withdrawal-in-progress-on-both-is-the-block', compare(1, 20)],
  ['58-erased-comes-before-every-other-block', compare(5, 14)],
];

function abroad(n: number): Row {
  return {
    _id: member(n),
    username: `Synthetic Abroad ${n}`,
    id_firebase: `synthetic-firebase-uid-${n}`,
    market: 'VN',
    createdAt: new Date(Date.UTC(2099, 1, n, 5)),
    updatedAt: new Date(Date.UTC(2099, 1, n, 5)),
  };
}

function plain(n: number): Row {
  return {
    _id: member(n),
    username: `Synthetic Extra ${n}`,
    id_firebase: `synthetic-firebase-uid-${n}`,
    market: 'TH',
    createdAt: new Date(Date.UTC(2099, 1, n, 5)),
    updatedAt: new Date(Date.UTC(2099, 1, n, 5)),
  };
}

function passFor(n: number, extra: Row): Row {
  return {
    _id: member(n + 1000),
    user_id: member(n),
    source: 'revenuecat',
    status: 'active',
    provider_entitlement_id: 'gogopass',
    provider_environment: 'production',
    provider_product_id: `synthetic-product-extra-${n}`,
    provider_app_user_id: `synthetic-rc-user-extra-${n}`,
    provider_status: 'active',
    provider_store: 'play_store',
    will_renew: true,
    ...extra,
  };
}

function tierFor(n: number, extra: Row): Row {
  return {
    _id: member(n + 1000),
    user_id: member(n),
    source: 'admin',
    status: 'active',
    tier_id: TIERS[0]._id,
    ...extra,
  };
}

const FACT_STEPS: Step[] = [
  ['60-renewing-pass-is-shown-beside-a-member-with-none', compare(15, 2)],
  ['61-pass-bought-on-the-web-that-will-not-renew-is-shown', compare(19, 2)],
  ['62-pass-whose-period-ended-is-no-pass', compare(23, 2)],
  [
    '63-pass-that-ends-at-this-very-moment-is-no-pass',
    compare(96, 2),
    {
      extra: (now) => ({
        users: [plain(96)],
        memberships: [passFor(96, { end_date: now })],
      }),
    },
  ],
  [
    '64-pass-that-ends-a-millisecond-from-now-is-a-pass',
    compare(96, 2),
    {
      extra: (now) => ({
        users: [plain(96)],
        memberships: [passFor(96, { end_date: new Date(now.getTime() + 1) })],
      }),
    },
  ],
  ['65-pass-of-the-other-environment-is-no-pass', compare(24, 2)],
  [
    '66-sandbox-environment-honours-the-sandbox-pass-and-not-the-production-one',
    compare(24, 15),
    { env: { REVENUECAT_ACCEPTED_ENVIRONMENT: 'sandbox' } },
  ],
  ['67-pass-revenuecat-calls-expired-is-no-pass', compare(25, 2)],
  ['68-revenuecat-row-that-is-not-the-pass-is-no-membership', compare(32, 2)],
  ['69-cancelled-tier-membership-is-none', compare(26, 2)],
  ['70-ended-tier-membership-is-none', compare(27, 2)],
  ['71-tier-membership-whose-tier-is-gone-is-none', compare(28, 2)],
  ['73-tier-with-a-blank-name-is-none', compare(30, 2)],
  [
    '74-tier-membership-that-ends-at-this-very-moment-is-none',
    compare(96, 2),
    {
      extra: (now) => ({
        users: [plain(96)],
        memberships: [tierFor(96, { end_date: now })],
      }),
    },
  ],
  ['75-points-on-the-two-edges-of-the-month-are-counted', compare(31, 2)],
  ['77-more-points-taken-back-than-added-is-zero', compare(35, 2)],
  [
    '79-apple-phone-and-google-are-listed-in-the-contract-order',
    compare(22, 2),
  ],
  ['80-two-members-with-the-same-facts-list-them-as-same', compare(26, 27)],
  [
    '81-unfrozen-wallet-shows-no-freeze-and-reads-no-admin-although-both-are-stored',
    compare(36, 2),
  ],
  [
    '82-pass-from-a-store-the-code-does-not-list-shows-no-store',
    compare(37, 2),
  ],
];

const GATE_STEPS: Step[] = [
  [
    '85-balance-gate-refuses-with-503-and-a-code-and-the-answer-is-the-one-503',
    compare(1, 2),
    {
      gate: { [hex(1)]: gateRefuses(503, 'MANUAL_CASHBACK_POLICY_UNRESOLVED') },
    },
  ],
  [
    '86-balance-gate-refuses-with-400-and-no-code-and-the-answer-is-the-one-503',
    compare(1, 2),
    { gate: { [hex(2)]: gateRefuses(400) } },
  ],
  [
    '87-balance-gate-refuses-with-a-code-in-lower-case-and-the-log-says-none',
    compare(1, 2),
    { gate: { [hex(1)]: gateRefuses(503, 'not_an_app_code') } },
  ],
  [
    '88-balance-gate-refuses-with-404-and-it-passes-through',
    compare(1, 2),
    { gate: { [hex(1)]: gateRefuses(404) } },
  ],
  [
    '89-balance-gate-breaks-and-the-answer-is-500',
    compare(1, 2),
    { gate: { [hex(2)]: gateBreaks } },
  ],
];

const failSql = (pattern: RegExp, call = 1): Opts => ({
  hooks: [{ match: pattern, call, reject: new Error('mongo down') }],
});

const FAILURE_STEPS: Step[] = [
  [
    '90-market-read-of-the-member-fails',
    compare(1, 2),
    failSql(
      /SELECT\s+id,\s*market,\s*stored_null_keys[\s\S]*FROM[\s\S]*users/i,
      1,
    ),
  ],
  [
    '91-market-read-of-the-other-member-fails',
    compare(1, 2),
    failSql(
      /SELECT\s+id,\s*market,\s*stored_null_keys[\s\S]*FROM[\s\S]*users/i,
      2,
    ),
  ],
  [
    '92-account-read-of-the-member-fails',
    compare(1, 2),
    failSql(/SELECT[\s\S]*wallet_frozen_by[\s\S]*FROM[\s\S]*users/i, 1),
  ],
  [
    '93-account-read-of-the-other-member-fails',
    compare(1, 2),
    failSql(/SELECT[\s\S]*wallet_frozen_by[\s\S]*FROM[\s\S]*users/i, 2),
  ],
  [
    '94-conversion-count-fails',
    compare(1, 2),
    failSql(/FROM[\s\S]*conversions/i, 1),
  ],
  [
    '95-friends-count-fails',
    compare(1, 2),
    failSql(/SELECT\s+COUNT\(\*\)::int[\s\S]*FROM[\s\S]*users/i, 1),
  ],
  [
    '96-withdrawal-read-fails',
    compare(1, 2),
    failSql(/FROM[\s\S]*withdraws/i, 1),
  ],
  [
    '97-payout-method-count-fails',
    compare(1, 2),
    failSql(/FROM[\s\S]*withdraw_methods/i, 1),
  ],
  ['98-points-read-fails', compare(1, 2), failSql(/FROM[\s\S]*points/i, 1)],
  [
    '99-membership-read-fails',
    compare(1, 2),
    failSql(/FROM[\s\S]*memberships/i, 1),
  ],
  [
    '100-tier-read-fails',
    compare(1, 2),
    failSql(/FROM[\s\S]*membership_tiers/i, 1),
  ],
  [
    '101-kept-account-read-fails',
    compare(7, 2),
    failSql(
      /SELECT[\s\S]*anonymized_at[\s\S]*market[\s\S]*FROM[\s\S]*users/i,
      1,
    ),
  ],
  [
    '102-read-of-the-admin-who-froze-the-wallet-fails',
    compare(11, 2),
    failSql(/FROM[\s\S]*user_admins/i, 1),
  ],
  [
    '103-access-log-write-fails-and-nothing-is-answered-but-500',
    compare(1, 2),
    failSql(/INSERT INTO[\s\S]*admin_activity_events/i, 1),
  ],
];

const ROLE_STEPS: Step[] = [
  ['110-approver-is-refused', compare(1, 2), { as: { role: 'approver' } }],
  ['111-accountant-is-refused', compare(1, 2), { as: { role: 'accountant' } }],
  ['112-support-is-refused', compare(1, 2), { as: { role: 'support' } }],
  [
    '113-custom-role-is-refused-whatever-permissions-it-holds',
    compare(1, 2),
    {
      as: {
        role: 'custom-role-recorded',
        permissions: ['users:manage', 'conversion:manage'],
      },
    },
  ],
  [
    '114-admin-with-no-identity-reads-and-is-refused-by-the-access-log',
    compare(1, 2),
    { as: { sub: undefined } },
  ],
];

const WRITE_STEPS: Step[] = [
  ['120-merge-with-the-switch-off-is-refused', post(), { env: OFF }],
  ['121-merge-with-the-switch-on-is-not-ready', post()],
  [
    '122-merge-with-the-switch-set-to-true-is-refused',
    post(),
    { env: { [SWITCH]: 'true' } },
  ],
  [
    '123-merge-with-the-switch-off-is-refused-before-its-body-is-read',
    post({ userId: 'not-an-id', unknown: true }),
    { env: OFF },
  ],
  [
    '124-merge-with-the-switch-on-and-a-body-is-not-ready',
    post({ userId: hex(1), otherUserId: hex(2) }),
  ],
  [
    '125-approver-is-refused-the-merge-by-role-before-the-switch-is-read',
    post(),
    { as: { role: 'approver' }, env: OFF },
  ],
  [
    '126-approver-is-refused-the-merge-with-the-switch-on',
    post(),
    { as: { role: 'approver' } },
  ],
];

const STEPS: Step[] = [
  ...FOUND_STEPS,
  ...ID_STEPS,
  ...MISSING_STEPS,
  ...SCOPE_STEPS,
  ...BLOCK_STEPS,
  ...FACT_STEPS,
  ...GATE_STEPS,
  ...FAILURE_STEPS,
  ...ROLE_STEPS,
  ...WRITE_STEPS,
];

function refKind(value: unknown): {
  hex: string | null;
  kind: 'objectid' | 'string' | 'null';
  raw: string | null;
} {
  if (value === null || value === undefined) {
    return { hex: null, kind: 'null', raw: null };
  }
  if (value instanceof Types.ObjectId) {
    const h = value.toHexString().toLowerCase();
    return { hex: h, kind: 'objectid', raw: JSON.stringify(h) };
  }
  const str = String(value);
  return { hex: str.toLowerCase(), kind: 'string', raw: JSON.stringify(str) };
}

describePostgres('admin member merge recorded parity (postgres 19)', () => {
  jest.setTimeout(120_000);
  const balanceGate = balanceGateStandIn();
  let pg: AdminF6PostgresHandle;
  let pool: Pool;
  let app: INestApplication;
  let caller: Row;
  let restoreEnv: (() => void) | undefined;
  const replayed = new Set<string>();
  let seqCounter = 0;

  async function insertUsers(rows: Row[]): Promise<void> {
    for (const row of rows) {
      seqCounter += 1;
      const idHex = refKind(row._id).hex!;
      // Skip PG-DDL-blocked rows (user 9 merged_into_user_id='not-an-id', user 21 credit_score='high')
      if (idHex === hex(9) || idHex === hex(21)) continue;

      const has = (k: string) => Object.prototype.hasOwnProperty.call(row, k);
      let referredBy: string | null = null;
      let referredByKind: string | null = null;
      let referredByRaw: string | null = null;
      if (has('referred_by') && row.referred_by !== undefined) {
        referredBy = String(row.referred_by);
        referredByKind = 'string';
        referredByRaw = JSON.stringify(referredBy);
      }

      await pool.query(
        `INSERT INTO "${SCHEMA}".users (
           id, id_firebase, username, email, mobile, verified_phone_e164,
           provider, id_password, id_google, id_line, credit_score,
           wallet_frozen, wallet_frozen_at, wallet_frozen_by, disabled, market,
           anonymized_at, deletion_requested_at, deletion_scheduled_for,
           merged_into_user_id, referred_by, referred_by_kind, referred_by_raw,
           created_at, created_at_kind, updated_at
         ) VALUES (
           $1,$2,$3,$4,$5,$6,
           $7,$8,$9,$10,$11,
           $12,$13::timestamptz,$14,$15,$16,
           $17::timestamptz,$18::timestamptz,$19::timestamptz,
           $20,$21,$22,$23::jsonb,
           $24::timestamptz,$25,$26::timestamptz
         )`,
        [
          idHex,
          String(row.id_firebase ?? `fb-${idHex}-${seqCounter}`),
          row.username ?? null,
          row.email ?? null,
          row.mobile ?? null,
          row.verified_phone_e164 ?? null,
          row.provider ?? null,
          row.id_password ?? null,
          row.id_google ?? null,
          row.id_line ?? null,
          typeof row.credit_score === 'number' ? row.credit_score : null,
          row.wallet_frozen ?? null,
          row.wallet_frozen_at instanceof Date
            ? row.wallet_frozen_at.toISOString()
            : null,
          row.wallet_frozen_by ?? null,
          row.disabled ?? null,
          row.market ?? null,
          row.anonymized_at instanceof Date
            ? row.anonymized_at.toISOString()
            : null,
          row.deletion_requested_at instanceof Date
            ? row.deletion_requested_at.toISOString()
            : null,
          row.deletion_scheduled_for instanceof Date
            ? row.deletion_scheduled_for.toISOString()
            : null,
          row.merged_into_user_id ? refKind(row.merged_into_user_id).hex : null,
          referredBy,
          referredByKind,
          referredByRaw,
          row.createdAt instanceof Date ? row.createdAt.toISOString() : null,
          row.createdAt instanceof Date ? 'date' : null,
          row.updatedAt instanceof Date ? row.updatedAt.toISOString() : null,
        ],
      );
    }
  }

  async function insertMemberships(rows: Row[]): Promise<void> {
    for (const row of rows) {
      const uid = refKind(row.user_id);
      // Skip PG-DDL-blocked mixed-id membership row 13 (user_id stored as string hex(29))
      if (uid.kind === 'string') continue;
      await pool.query(
        `INSERT INTO "${SCHEMA}".memberships (
           id, user_id, source, status, end_date, tier_id,
           provider_entitlement_id, provider_environment,
           provider_status, provider_store, will_renew,
           provider_app_user_id, created_at
         ) VALUES (
           $1,$2,$3,$4,$5::timestamptz,$6,
           $7,$8,$9,$10,$11,$12,$13::timestamptz
         )`,
        [
          refKind(row._id).hex!,
          uid.hex!,
          row.source ?? null,
          row.status ?? null,
          row.end_date instanceof Date ? row.end_date.toISOString() : null,
          row.tier_id ? refKind(row.tier_id).hex! : null,
          row.provider_entitlement_id ?? null,
          row.provider_environment ?? null,
          row.provider_status ?? null,
          row.provider_store ?? null,
          row.will_renew ?? null,
          row.provider_app_user_id ?? null,
          row.createdAt instanceof Date ? row.createdAt.toISOString() : null,
        ],
      );
    }
  }

  beforeAll(async () => {
    freezeAdminF6Clock(STEP_CLOCK);
    pg = await startAdminF6Postgres();
    pool = pg.pool;
    restoreEnv = applyEnvOverrides({
      DATA_STORE: 'postgres',
      POSTGRES_URL: pg.postgresUrl,
      [SWITCH]: '1',
      REVENUECAT_ACCEPTED_ENVIRONMENT: undefined,
    });

    const FakeConnModule = createAdminF6FakeConnectionModule();

    @Module({
      imports: [FakeConnModule, DataAccessModule, AdminScopeModule],
      controllers: [MemberMergeController],
      providers: [
        MemberMergePreviewService,
        MEMBER_MERGE_PORT_PROVIDER,
        AdminActivityService,
        ADMIN_ACTIVITY_PORT_PROVIDER,
        RolesGuard,
        { provide: WithdrawService, useValue: balanceGate.standIn },
      ],
    })
    class MemberMergePgRecordedModule {}

    const booted = await startAdminF6HttpApp({
      pool,
      modules: [MemberMergePgRecordedModule],
      guards: [AuthAdminGuard],
      user: structuredClone(RECORDING_ADMIN),
    });
    app = booted.app;
    caller = booted.caller;

    await pool.query(
      `TRUNCATE "${SCHEMA}".user_admins, "${SCHEMA}".membership_tiers, "${SCHEMA}".memberships, "${SCHEMA}".points, "${SCHEMA}".withdraw_methods, "${SCHEMA}".withdraws, "${SCHEMA}".conversions, "${SCHEMA}".users RESTART IDENTITY CASCADE`,
    );

    await insertUsers(USERS);
    for (const row of ADMINS) {
      await pool.query(
        `INSERT INTO "${SCHEMA}".user_admins (id, username, email, role) VALUES ($1,$2,$3,$4)`,
        [
          refKind(row._id).hex!,
          row.username ?? null,
          row.email ?? null,
          row.role ?? null,
        ],
      );
    }
    for (const row of TIERS) {
      await pool.query(
        `INSERT INTO "${SCHEMA}".membership_tiers (id, name) VALUES ($1,$2)`,
        [refKind(row._id).hex!, row.name ?? null],
      );
    }
    for (const row of CONVERSIONS) {
      seqCounter += 1;
      const has = (k: string) => Object.prototype.hasOwnProperty.call(row, k);
      const uid = refKind(row.user_id);
      await pool.query(
        `INSERT INTO "${SCHEMA}".conversions (
           id, conversion_id, offer_id, offer_name, merchant_id,
           user_id, user_id_kind, user_id_raw, aff_sub1,
           conversion_status, datetime_conversion, currency, sale_amount, payout
         ) VALUES (
           $1, $2, 1, 'Synthetic', 1,
           $3, $4, $5::jsonb, $6,
           $7, now(), $8, 0, $9
         )`,
        [
          refKind(row._id).hex!,
          row.conversion_id ?? seqCounter,
          uid.hex,
          has('user_id') ? uid.kind : null,
          uid.raw,
          row.aff_sub1 ?? null,
          row.conversion_status ?? 'approved',
          row.currency ?? 'THB',
          row.payout ?? 0,
        ],
      );
    }
    for (const row of WITHDRAWALS) {
      const uid = refKind(row.user_id);
      await pool.query(
        `INSERT INTO "${SCHEMA}".withdraws (
           id, amount_total, amount_net, percent_fee, status, status_kind,
           method, user_id, user_id_kind, user_id_raw, conversion_id, currency,
           created_at, updated_at
         ) VALUES (
           $1, $2, $2, 0, $3, 'string',
           'bank_transfer', $4, $5, $6::jsonb, ARRAY[1]::bigint[], $7,
           $8::timestamptz, $9::timestamptz
         )`,
        [
          refKind(row._id).hex!,
          Number(row.amount_total ?? 100),
          row.status,
          uid.hex,
          uid.kind,
          uid.raw,
          row.currency ?? 'THB',
          (row.createdAt as Date).toISOString(),
          (row.updatedAt as Date).toISOString(),
        ],
      );
    }
    for (const row of PAYOUT_METHODS) {
      await pool.query(
        `INSERT INTO "${SCHEMA}".withdraw_methods (
           id, account_no, account_name, bank_name, bank_code, user_id
         ) VALUES ($1, $2, 'Synthetic', 'Bank', 'BBL', $3)`,
        [refKind(row._id).hex!, row.account_no, refKind(row.user_id).hex!],
      );
    }
    for (const row of POINTS) {
      if (typeof row.point !== 'number') continue;
      const uid = refKind(row.user_id);
      await pool.query(
        `INSERT INTO "${SCHEMA}".points (
           id, user_id, user_id_kind, point, type, action, created_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz)`,
        [
          refKind(row._id).hex!,
          uid.hex,
          uid.kind,
          row.point,
          row.type,
          row.action ?? 'purchase',
          (row.createdAt as Date).toISOString(),
        ],
      );
    }
    await insertMemberships(MEMBERSHIPS);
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

  it('uses each step number once', () => {
    const numbers = STEPS.map(([name]) => /^\d+[a-z]?/.exec(name)?.[0]);
    expect(numbers.every(Boolean)).toBe(true);
    expect(new Set(numbers).size).toBe(numbers.length);
  });

  it.each(STEPS)('%s', async (name, req, opts = {}) => {
    setStepClock(name, STEP_CLOCK);
    const extra = opts.extra?.(new Date()) ?? {};
    if (extra.users) await insertUsers(extra.users);
    if (extra.memberships) await insertMemberships(extra.memberships);

    balanceGate.reset(opts.gate);
    try {
      await withEnv(opts.env ?? {}, () =>
        asCaller(caller, opts.as ?? {}, () =>
          replayAdminF6HttpStep({
            pool,
            httpServer: app.getHttpServer(),
            dir: DIR,
            name,
            req,
            replayed,
            schema: SCHEMA,
            hooks: opts.hooks,
            beforeStep: () => {
              balanceGate.calls.begin();
              return Promise.resolve();
            },
            afterStep: async () => ({
              balanceGate: await balanceGate.calls.end(),
            }),
          }),
        ),
      );
    } finally {
      if (extra.memberships) {
        await pool.query(`DELETE FROM "${SCHEMA}".memberships WHERE id = $1`, [
          hex(1096),
        ]);
      }
      if (extra.users) {
        await pool.query(`DELETE FROM "${SCHEMA}".users WHERE id = $1`, [
          hex(96),
        ]);
      }
    }
  });
});
