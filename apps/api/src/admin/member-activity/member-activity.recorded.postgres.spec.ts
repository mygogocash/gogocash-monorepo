import { readFileSync, readdirSync } from 'node:fs';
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
import { GoGoPassBillingLedgerDataModule } from 'src/customer-billing/gogopass-billing-ledger-data.module';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { MemberSignInModule } from 'src/member-sign-in/member-sign-in.module';
import { postgresTestSkipReason } from 'src/test-support/local-postgres';
import type { RecordedRequest } from 'src/test-support/recorded-response';
import { UserDataModule } from 'src/user/user-data.module';

import {
  applyEnvOverrides,
  checkF6Replayed,
  createAdminF6FakeConnectionModule,
  freezeAdminF6Clock,
  readNewAdminActivityRows,
  replayAdminF6HttpStep,
  startAdminF6HttpApp,
  startAdminF6Postgres,
  type AdminF6PostgresHandle,
  type PgQueryHook,
} from '../testing/admin-f6-recording.postgres';
import { MemberActivityController } from './member-activity.controller';
import { MEMBER_ACTIVITY_PORT_PROVIDER } from './member-activity.mongo.adapter';
import { MemberActivityService } from './member-activity.service';
import { MEMBER_ACTIVITY_TYPES } from './member-activity.types';
import { MEMBER_MESSAGES_PORT_PROVIDER } from './member-messages.mongo.adapter';
import { MemberMessagesService } from './member-messages.service';
import {
  ADJUSTMENTS,
  BILLING,
  BILLING_LATER_TRIAL,
  BILLING_TYPE_STEP_ROWS,
  CONVERSIONS,
  CONVERSION_AT_A_SHOP_WITH_NO_NETWORK,
  CONVERSION_ON_ANOTHER_NETWORK,
  CONVERSION_WITH_A_TEXT_PAYOUT,
  CONVERSION_WITH_NO_OFFER,
  DELIVERIES,
  FEE_RATES,
  FRIENDS,
  MEMBERS,
  MY_CASHBACK,
  NEVER_RETURNED,
  OFFERS,
  POINTS,
  SIGN_INS,
  SIGN_IN_WITH_THE_PREFIX_INSIDE,
  THAILAND_FRIENDS_OF_MEMBER_3,
  WITHDRAWS,
  adjustmentRow,
  at,
  conversionRow,
  deliveryRow,
  hexId,
  KIND,
  objectId,
  pointRow,
  userHex,
} from './testing/member-activity-rows';
import type { Row } from './testing/recorded-effects';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[member-activity recorded postgres spec] skipped: ${skipReason}`,
  );
}

const DIR = path.join(
  __dirname,
  '..',
  '..',
  'test-support',
  'recorded',
  'admin-member-activity',
);
const SCHEMA = 'public';
const YEAR_MS = 365 * 24 * 60 * 60 * 1000;

/**
 * Steps gated by PostgreSQL DDL / BSON-type invariants:
 * - 108/148/188/228: `user_mycashback_links.mycashback_id` enforces `^[0-9a-f]{24}$`
 *   with no BSON string-vs-ObjectId type marker (`supportsTextUserId: false`).
 * - 425: `conversions.payout` is `exact_decimal NOT NULL` (`0006`) and `PostgresMemberActivityAdapter`
 *   does not reproduce Mongo's `$multiply` BSON string failure.
 * - 431: `offers` enforces uniqueness on `(source, offer_id)` (`supportsDuplicateOfferIdentity: false`).
 */
const NOT_POSTGRES: Record<string, string> = {
  '108-timeline-of-a-mycashback-id-named-only-as-text-by-a-member-is-an-empty-page':
    'user_mycashback_links has no BSON string-vs-ObjectId type column (supportsTextUserId: false)',
  '148-billing-of-a-mycashback-id-named-only-as-text-by-a-member-is-an-empty-page':
    'user_mycashback_links has no BSON string-vs-ObjectId type column (supportsTextUserId: false)',
  '188-sign-ins-of-a-mycashback-id-named-only-as-text-by-a-member-is-an-empty-page':
    'user_mycashback_links has no BSON string-vs-ObjectId type column (supportsTextUserId: false)',
  '228-messages-of-a-mycashback-id-named-only-as-text-by-a-member-is-an-empty-page':
    'user_mycashback_links has no BSON string-vs-ObjectId type column (supportsTextUserId: false)',
  '425-timeline-with-a-purchase-whose-payout-is-text-fails':
    'conversions.payout is SQL exact_decimal NOT NULL in PG schema 0006 (no Mongo $multiply type error)',
  '431-timeline-purchase-at-a-shop-stored-twice-is-listed-once-with-the-cap-of-the-first-stored-row':
    'offers unique index forbids duplicate (source, offer_id) rows (supportsDuplicateOfferIdentity: false)',
};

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

const get = (route: string): RecordedRequest => ({
  method: 'GET',
  path: route,
});
const MEMBER_1 = userHex(1);
const activity = (query = '', member = MEMBER_1) =>
  get(`/admin/members/${member}/activity${query}`);
const billing = (query = '', member = MEMBER_1) =>
  get(`/admin/members/${member}/billing${query}`);
const signIns = (query = '', member = MEMBER_1) =>
  get(`/admin/members/${member}/sign-ins${query}`);
const messages = (query = '', member = MEMBER_1) =>
  get(`/admin/members/${member}/messages${query}`);

type Undo = () => Promise<void> | void;
type Setup = () => Promise<Undo | void> | Undo | void;
type Step = {
  n: number;
  slug: string;
  request: RecordedRequest;
  caller?: Row;
  setup?: Setup;
  hooks?: PgQueryHook[];
  constraintFailure?: boolean;
};

const together =
  (...setups: Setup[]): Setup =>
  async () => {
    const undos: Undo[] = [];
    const undoAll = async () => {
      for (const undo of undos.reverse()) await undo();
    };
    try {
      for (const s of setups) {
        const u = await s();
        if (u) undos.push(u);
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

const EVENT_TYPES = [
  'withdrawal_requested',
  'withdrawal_approved',
  'withdrawal_paid',
  'withdrawal_rejected',
  'withdrawal_returned',
  'cashback_tracked',
  'cashback_approved',
  'reward',
  'invite_reward',
  'wallet_credit',
  'wallet_debit',
  'points_earned',
  'points_removed',
  'invite_joined',
  'gogopass_initial',
  'gogopass_renewal',
  'gogopass_product_change',
  'gogopass_cancel',
  'gogopass_uncancel',
  'gogopass_billing_issue',
  'gogopass_expiration',
  'gogopass_refund',
  'gogopass_refund_reversed',
  'gogopass_transfer',
] as const;

/**
 * The step of each type alone: 300 to 313, then 390 onwards, since 320
 * onwards were taken when the GoGoPass billing types came (#8992, #9126).
 */
const typeStepNumber = (index: number): number =>
  index < 14 ? 300 + index : 390 + index - 14;

const TYPE_SLUGS: Record<(typeof EVENT_TYPES)[number], string> = {
  withdrawal_requested:
    'timeline-requested-withdrawals-alone-are-dated-by-their-creation-and-show-the-net-amount-or-the-total',
  withdrawal_approved:
    'timeline-approved-withdrawals-alone-leave-out-an-approval-time-that-is-text',
  withdrawal_paid: 'timeline-paid-withdrawals-alone-show-the-dollar-amount',
  withdrawal_rejected:
    'timeline-rejected-withdrawals-alone-leave-out-a-last-update-that-is-text',
  withdrawal_returned: 'timeline-returned-withdrawals-alone',
  cashback_tracked:
    'timeline-tracked-cashback-alone-shows-purchases-at-the-net-amount-through-both-links',
  cashback_approved:
    'timeline-approved-cashback-alone-reads-a-status-spelled-with-spaces-and-capitals',
  reward:
    'timeline-rewards-alone-take-quest-prizes-and-flagged-admin-rewards-and-not-invite-rewards',
  invite_reward:
    'timeline-invite-rewards-alone-title-the-ones-taken-back-and-not-the-unpaid',
  wallet_credit:
    'timeline-admin-credits-alone-title-the-give-back-line-and-keep-an-unknown-kind-as-a-credit',
  wallet_debit:
    'timeline-admin-debits-alone-title-the-take-back-line-and-keep-a-partner-take-back-as-a-debit',
  points_earned: 'timeline-points-earned-alone',
  points_removed: 'timeline-points-removed-alone',
  invite_joined:
    'timeline-friends-who-joined-alone-are-the-thailand-friends-this-member-invited',
  gogopass_initial: 'timeline-gogopass-first-purchases-alone',
  gogopass_renewal: 'timeline-gogopass-renewals-alone',
  gogopass_product_change: 'timeline-gogopass-plan-changes-alone',
  gogopass_cancel: 'timeline-gogopass-cancellations-alone',
  gogopass_uncancel: 'timeline-gogopass-reactivations-alone',
  gogopass_billing_issue: 'timeline-gogopass-billing-issues-alone',
  gogopass_expiration: 'timeline-gogopass-expirations-alone',
  gogopass_refund: 'timeline-gogopass-refunds-alone',
  gogopass_refund_reversed: 'timeline-gogopass-reversed-refunds-alone',
  gogopass_transfer: 'timeline-gogopass-transfers-alone',
};

/** One type more than the timeline has: the list is capped at that number. */
const TOO_MANY_TYPES = `?${Array.from({ length: EVENT_TYPES.length + 1 }, () => 'type=reward').join('&')}`;

function toHexId(val: unknown): string {
  if (val instanceof Types.ObjectId) return val.toHexString();
  return String(val).toLowerCase();
}

function toIso(val: unknown): string {
  if (val instanceof Date) return val.toISOString();
  return new Date(String(val)).toISOString();
}

describePostgres('admin member activity recorded parity (postgres 19)', () => {
  jest.setTimeout(120_000);
  let pg: AdminF6PostgresHandle;
  let pool: Pool;
  let app: INestApplication;
  let caller: Row;
  let restoreEnv: (() => void) | undefined;
  const replayed = new Set<string>();
  let seedCounter = 1;

  async function insertUsers(rows: Row[]): Promise<void> {
    for (const row of rows) {
      seedCounter += 1;
      const id = toHexId(row._id);
      const hasCreated = Object.prototype.hasOwnProperty.call(row, 'createdAt');
      const createdIsText = typeof row.createdAt === 'string';
      const refVal = row.referred_by;
      const refKind =
        refVal instanceof Types.ObjectId
          ? 'objectid'
          : typeof refVal === 'string'
            ? 'string'
            : null;
      const refText =
        refVal instanceof Types.ObjectId
          ? refVal.toHexString()
          : typeof refVal === 'string'
            ? refVal
            : null;
      await pool.query(
        `INSERT INTO "${SCHEMA}".users (
           id, id_firebase, email, username, referred_by, referred_by_kind, market,
           revenuecat_app_user_id, anonymized_at,
           created_at, created_at_kind, created_at_raw
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::timestamptz,$10::timestamptz,$11,$12::jsonb)`,
        [
          id,
          String(row.id_firebase ?? `fb-${seedCounter}`),
          typeof row.email === 'string' ? row.email : null,
          typeof row.username === 'string' ? row.username : null,
          refText,
          refKind,
          typeof row.market === 'string' ? row.market : null,
          typeof row.revenuecat_app_user_id === 'string'
            ? row.revenuecat_app_user_id
            : null,
          row.anonymized_at instanceof Date
            ? row.anonymized_at.toISOString()
            : null,
          hasCreated && !createdIsText ? toIso(row.createdAt) : null,
          createdIsText ? 'string' : hasCreated ? 'date' : null,
          createdIsText ? JSON.stringify(row.createdAt) : null,
        ],
      );
      if (Array.isArray(row.mycashback_linked_ids)) {
        for (let i = 0; i < row.mycashback_linked_ids.length; i += 1) {
          const item = row.mycashback_linked_ids[i];
          if (item instanceof Types.ObjectId) {
            await pool.query(
              `INSERT INTO "${SCHEMA}".user_mycashback_links (user_id, array_index, mycashback_id)
               VALUES ($1, $2, $3)`,
              [id, i, item.toHexString()],
            );
          }
        }
      }
    }
  }

  async function insertFeeRates(rows: Row[]): Promise<void> {
    for (const row of rows) {
      const id = toHexId(row._id);
      const hasSys = Object.prototype.hasOwnProperty.call(row, 'system');
      const sysNum = typeof row.system === 'number' ? row.system : null;
      const hasCap = Object.prototype.hasOwnProperty.call(row, 'max_cap');
      const capNum = typeof row.max_cap === 'number' ? row.max_cap : null;
      await pool.query(
        `INSERT INTO "${SCHEMA}".fee_rates (
           id, system, system_stored, system_kind, max_cap, max_cap_stored, max_cap_kind, created_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::timestamptz)`,
        [
          id,
          sysNum,
          hasSys ? true : null,
          sysNum !== null ? 'number' : null,
          capNum,
          hasCap ? true : null,
          capNum !== null ? 'number' : null,
          row.createdAt instanceof Date ? row.createdAt.toISOString() : null,
        ],
      );
    }
  }

  async function insertWithdraws(rows: Row[]): Promise<void> {
    for (const row of rows) {
      seedCounter += 1;
      const id = toHexId(row._id);
      const absentKeys: string[] = [];
      const nullKeys: string[] = [];
      const kinds: Record<string, string> = {};
      const has = (k: string) => Object.prototype.hasOwnProperty.call(row, k);
      const readDateCol = (field: string, colName: string) => {
        if (!has(field) || row[field] === undefined) {
          absentKeys.push(colName);
          return null;
        }
        const v = row[field];
        if (v === null) {
          nullKeys.push(colName);
          return null;
        }
        if (typeof v === 'string') {
          kinds[field] = 'string';
          return new Date('2026-01-01T00:00:00.000Z').toISOString();
        }
        return (v as Date).toISOString();
      };
      const createdIsText = typeof row.createdAt === 'string';
      if (!has('createdAt') || row.createdAt === undefined) {
        absentKeys.push('created_at');
      } else if (row.createdAt === null) {
        nullKeys.push('created_at');
      }
      const updatedIso = readDateCol('updatedAt', 'updated_at');
      const approvedIso = readDateCol('approved_at', 'approved_at');
      const paidIso = readDateCol('paid_at', 'paid_at');
      const returnedIso = readDateCol('returned_at', 'returned_at');

      if (!has('status') || row.status === undefined) absentKeys.push('status');
      if (!has('amount_total') || row.amount_total === undefined) {
        absentKeys.push('amount_total');
      }
      if (!has('amount_net') || row.amount_net === undefined) {
        absentKeys.push('amount_net');
      }
      if (!has('currency') || row.currency === undefined) {
        absentKeys.push('currency');
      }
      const netKind =
        row.amount_net === undefined
          ? null
          : typeof row.amount_net === 'number'
            ? 'number'
            : typeof row.amount_net === 'string'
              ? 'string'
              : null;
      const netNum = typeof row.amount_net === 'number' ? row.amount_net : 0;
      const netRaw =
        typeof row.amount_net === 'string'
          ? JSON.stringify(row.amount_net)
          : null;
      const extra = Object.keys(kinds).length > 0 ? { __kinds: kinds } : null;

      await pool.query(
        `INSERT INTO "${SCHEMA}".withdraws (
           id, user_id, user_id_kind, status, method, conversion_id,
           amount_total, amount_net, amount_net_kind, amount_net_raw,
           percent_fee, currency,
           account_number, idempotency_key,
           created_at, created_at_kind, created_at_raw,
           updated_at, approved_at, paid_at, returned_at,
           stored_absent_keys, stored_null_keys, extra
         ) VALUES (
           $1,$2,$3,$4,'bank','{}'::bigint[],
           $5,$6,$7,$8::jsonb,
           0,$9,
           $10,$11,
           $12::timestamptz,$13,$14::jsonb,
           $15::timestamptz,$16::timestamptz,$17::timestamptz,$18::timestamptz,
           $19::text[],$20::text[],$21::jsonb
         )`,
        [
          id,
          toHexId(row.user_id),
          row.user_id instanceof Types.ObjectId ? 'objectid' : 'string',
          typeof row.status === 'string' ? row.status : '',
          typeof row.amount_total === 'number' ? row.amount_total : 0,
          netNum,
          netKind,
          netRaw,
          typeof row.currency === 'string' ? row.currency : '',
          typeof row.account_number === 'string' ? row.account_number : null,
          typeof row.idempotency_key === 'string'
            ? row.idempotency_key
            : `w-idem-${seedCounter}`,
          row.createdAt instanceof Date ? row.createdAt.toISOString() : null,
          createdIsText
            ? 'string'
            : row.createdAt instanceof Date
              ? 'date'
              : null,
          createdIsText ? JSON.stringify(row.createdAt) : null,
          updatedIso,
          approvedIso,
          paidIso,
          returnedIso,
          absentKeys.length ? absentKeys : null,
          nullKeys.length ? nullKeys : null,
          extra ? JSON.stringify(extra) : null,
        ],
      );
    }
  }

  async function insertConversions(rows: Row[]): Promise<void> {
    for (const row of rows) {
      seedCounter += 1;
      const id = toHexId(row._id);
      const absentKeys: string[] = [];
      const nullKeys: string[] = [];
      const kinds: Record<string, string> = {};
      const has = (k: string) => Object.prototype.hasOwnProperty.call(row, k);
      const hasDt =
        has('datetime_conversion') && row.datetime_conversion !== undefined;
      const dtIsText = typeof row.datetime_conversion === 'string';
      if (!hasDt) absentKeys.push('datetime_conversion');
      else if (row.datetime_conversion === null)
        nullKeys.push('datetime_conversion');

      const readOptDate = (field: string) => {
        if (!has(field) || row[field] === undefined) {
          absentKeys.push(field);
          return null;
        }
        const v = row[field];
        if (v === null) {
          nullKeys.push(field);
          return null;
        }
        if (typeof v === 'string') {
          kinds[field] = 'string';
          return new Date('2026-01-01T00:00:00.000Z').toISOString();
        }
        return (v as Date).toISOString();
      };
      const lcIso = readOptDate('lifecycle_occurred_at');
      const rboIso = readOptDate('referral_bonus_reversal_open_at');
      const rbfIso = readOptDate('referral_bonus_reversal_final_at');

      const hasUserId = has('user_id') && row.user_id !== undefined;
      if (!hasUserId) absentKeys.push('user_id');
      else if (row.user_id === null) nullKeys.push('user_id');

      const hasQsr =
        has('quest_synthetic_reward') &&
        row.quest_synthetic_reward !== undefined;
      if (!hasQsr) absentKeys.push('quest_synthetic_reward');

      if (!has('currency') || row.currency === undefined) {
        absentKeys.push('currency');
      }
      if (!has('conversion_status') || row.conversion_status === undefined) {
        absentKeys.push('conversion_status');
      }

      const payoutIsStr = typeof row.payout === 'string';
      const extra = Object.keys(kinds).length > 0 ? { __kinds: kinds } : null;

      await pool.query(
        `INSERT INTO "${SCHEMA}".conversions (
           id, conversion_id, offer_id, source, offer_name, merchant_id,
           user_id, user_id_kind, aff_sub1, market, conversion_status, currency,
           sale_amount, payout, payout_kind, payout_raw,
           terms_fee_percent, terms_max_cap, quest_synthetic_reward,
           datetime_conversion, datetime_conversion_kind, datetime_conversion_raw,
           lifecycle_occurred_at, referral_bonus_reversal_open_at, referral_bonus_reversal_final_at,
           stored_absent_keys, stored_null_keys, extra
         ) VALUES (
           $1,$2,$3,$4,$5,$6,
           $7,$8,$9,$10,$11,$12,
           $13,$14,$15,$16::jsonb,
           $17,$18,$19,
           $20::timestamptz,$21,$22::jsonb,
           $23::timestamptz,$24::timestamptz,$25::timestamptz,
           $26::text[],$27::text[],$28::jsonb
         )`,
        [
          id,
          Number(row.conversion_id ?? 800_000 + seedCounter),
          Number(row.offer_id ?? 701),
          typeof row.source === 'string' ? row.source : null,
          String(row.offer_name ?? 'Synthetic Shop'),
          Number(row.merchant_id ?? 1),
          hasUserId && row.user_id !== null ? toHexId(row.user_id) : null,
          row.user_id instanceof Types.ObjectId
            ? 'objectid'
            : typeof row.user_id === 'string'
              ? 'string'
              : null,
          typeof row.aff_sub1 === 'string' ? row.aff_sub1 : null,
          typeof row.market === 'string' ? row.market : null,
          typeof row.conversion_status === 'string'
            ? row.conversion_status
            : '',
          typeof row.currency === 'string' ? row.currency : '',
          Number(row.sale_amount ?? 0),
          typeof row.payout === 'number' ? row.payout : 0,
          payoutIsStr ? 'string' : 'number',
          payoutIsStr ? JSON.stringify(row.payout) : null,
          typeof row.terms_fee_percent === 'number'
            ? row.terms_fee_percent
            : null,
          typeof row.terms_max_cap === 'number' ? row.terms_max_cap : null,
          hasQsr && typeof row.quest_synthetic_reward === 'boolean'
            ? row.quest_synthetic_reward
            : null,
          hasDt && !dtIsText && row.datetime_conversion !== null
            ? toIso(row.datetime_conversion)
            : new Date('2026-01-01T00:00:00.000Z').toISOString(),
          dtIsText
            ? 'string'
            : hasDt && row.datetime_conversion instanceof Date
              ? 'date'
              : null,
          dtIsText ? JSON.stringify(row.datetime_conversion) : null,
          lcIso,
          rboIso,
          rbfIso,
          absentKeys.length ? absentKeys : null,
          nullKeys.length ? nullKeys : null,
          extra ? JSON.stringify(extra) : null,
        ],
      );
    }
  }

  async function insertAdjustments(rows: Row[]): Promise<void> {
    for (const row of rows) {
      seedCounter += 1;
      const id = toHexId(row._id);
      const has = (k: string) => Object.prototype.hasOwnProperty.call(row, k);
      const hasCreated = has('createdAt') && row.createdAt !== undefined;
      const createdIsText = typeof row.createdAt === 'string';
      const absentKeys: string[] = [];
      const nullKeys: string[] = [];
      if (!hasCreated) absentKeys.push('createdAt');
      else if (row.createdAt === null) nullKeys.push('createdAt');
      if (!has('amount') || row.amount === undefined) {
        absentKeys.push('amount');
      } else if (row.amount === null) {
        nullKeys.push('amount');
      }
      if (!has('currency') || row.currency === undefined) {
        absentKeys.push('currency');
      } else if (row.currency === null) {
        nullKeys.push('currency');
      }
      if (!has('reason') || row.reason === undefined) {
        absentKeys.push('reason');
      } else if (row.reason === null) {
        nullKeys.push('reason');
      }
      const pr = row.partner_reversal as Record<string, unknown> | undefined;
      const prKind = typeof pr?.kind === 'string' ? pr.kind : null;
      await pool.query(
        `INSERT INTO "${SCHEMA}".wallet_adjustments (
           id, user_id, type, amount, currency, reason,
           admin_id, admin_name, idempotency_key, idempotency_effect_hash,
           partner_reversal_kind, partner_reversal_subject,
           partner_reversal_conversion_object_id, partner_reversal_conversion_id,
           partner_reversal_source, partner_reversal_episode,
           partner_reversal_partner_status, partner_reversal_brand,
           created_at, created_at_kind, created_at_raw,
           stored_absent_keys, stored_null_keys
         ) VALUES (
           $1,$2,$3,$4,$5,$6,
           'admin-1','Admin',$7,$8,
           $9,$10,
           $11,$12,$13,$14,$15,$16,
           $17::timestamptz,$18,$19::jsonb,
           $20::text[],$21::text[]
         )`,
        [
          id,
          toHexId(row.user_id),
          String(row.type ?? 'credit'),
          typeof row.amount === 'number' ? row.amount : 0,
          typeof row.currency === 'string' ? row.currency : null,
          typeof row.reason === 'string' ? row.reason : '',
          typeof row.idempotency_key === 'string'
            ? row.idempotency_key
            : `adj-idem-${seedCounter}`,
          `hash-${seedCounter}`,
          prKind,
          typeof pr?.subject === 'string' ? pr.subject : null,
          prKind ? id : null,
          prKind ? `conv-${seedCounter}` : null,
          prKind ? 'involve' : null,
          prKind ? 1 : null,
          prKind ? 'rejected' : null,
          prKind ? 'Brand' : null,
          hasCreated && !createdIsText ? toIso(row.createdAt) : null,
          createdIsText ? 'string' : hasCreated ? 'date' : null,
          createdIsText ? JSON.stringify(row.createdAt) : null,
          absentKeys.length ? absentKeys : null,
          nullKeys.length ? nullKeys : null,
        ],
      );
    }
  }

  async function insertPoints(rows: Row[]): Promise<void> {
    for (const row of rows) {
      seedCounter += 1;
      const id = toHexId(row._id);
      const hasCreated = Object.prototype.hasOwnProperty.call(row, 'createdAt');
      const createdIsText = typeof row.createdAt === 'string';
      const ptIsStr = typeof row.point === 'string';
      const hasAction =
        Object.prototype.hasOwnProperty.call(row, 'action') &&
        row.action !== undefined;
      const actionIsNull = hasAction && row.action === null;
      const absentKeys: string[] = [];
      const nullKeys: string[] = [];
      if (!hasAction) absentKeys.push('action');
      if (actionIsNull) nullKeys.push('action');
      await pool.query(
        `INSERT INTO "${SCHEMA}".points (
           id, user_id, user_id_kind, point, point_kind, point_raw,
           type, action, idempotency_key,
           created_at, created_at_kind, created_at_raw,
           stored_null_keys, stored_absent_keys
         ) VALUES (
           $1,$2,$3,$4,$5,$6::jsonb,
           $7,$8,$9,
           $10::timestamptz,$11,$12::jsonb,
           $13::text[],$14::text[]
         )`,
        [
          id,
          toHexId(row.user_id),
          row.user_id instanceof Types.ObjectId ? 'objectid' : 'string',
          typeof row.point === 'number' ? row.point : 0,
          ptIsStr ? 'string' : 'number',
          ptIsStr ? JSON.stringify(row.point) : null,
          String(row.type ?? 'add'),
          typeof row.action === 'string' && row.action.length > 0
            ? row.action
            : 'Synthetic quest',
          typeof row.idempotency_key === 'string'
            ? row.idempotency_key
            : `pt-idem-${seedCounter}`,
          hasCreated && !createdIsText ? toIso(row.createdAt) : null,
          createdIsText ? 'string' : hasCreated ? 'date' : null,
          createdIsText ? JSON.stringify(row.createdAt) : null,
          nullKeys.length ? nullKeys : null,
          absentKeys.length ? absentKeys : null,
        ],
      );
    }
  }

  const ALLOWED_DELIVERY_STATUSES = new Set([
    'claimed',
    'sent',
    'failed',
    'skipped',
  ]);

  async function insertDeliveries(rows: Row[]): Promise<void> {
    for (const row of rows) {
      seedCounter += 1;
      const id = toHexId(row._id);
      await pool.query(
        `INSERT INTO "${SCHEMA}".notification_deliveries (
           id, user_id, event_key, channel, idempotency_key, status,
           provider_message_id, sent_at, provider_error_kind, vars,
           provider_outcome, created_at, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::timestamptz,$9,$10::jsonb,$11::jsonb,$12::timestamptz,now())`,
        [
          id,
          row.user_id !== undefined && row.user_id !== null
            ? toHexId(row.user_id)
            : null,
          typeof row.event_key === 'string' ? row.event_key : null,
          String(row.channel ?? 'email'),
          typeof row.idempotency_key === 'string'
            ? row.idempotency_key
            : `del-${seedCounter}`,
          typeof row.status === 'string' &&
          ALLOWED_DELIVERY_STATUSES.has(row.status)
            ? row.status
            : null,
          typeof row.provider_message_id === 'string'
            ? row.provider_message_id
            : null,
          row.sent_at instanceof Date ? row.sent_at.toISOString() : null,
          typeof row.provider_error_kind === 'string'
            ? row.provider_error_kind
            : null,
          row.vars !== undefined ? JSON.stringify(row.vars) : null,
          row.provider_outcome !== undefined
            ? JSON.stringify(row.provider_outcome)
            : null,
          row.createdAt instanceof Date ? row.createdAt.toISOString() : null,
        ],
      );
    }
  }

  async function insertBilling(rows: Row[]): Promise<void> {
    for (const row of rows) {
      const id = toHexId(row._id);
      await pool.query(
        `INSERT INTO "${SCHEMA}".gogopass_billing_events (
           id, provider, verification, event_id, provider_event_type, event_type,
           store, store_transaction_id, product_id, new_product_id, period_type,
           environment, price_minor, currency, reason, is_family_share,
           purchased_at, expires_at, observed_at, received_at, created_at,
           app_user_id, user_id
         ) VALUES (
           $1,$2,$3,$4,$5,$6,
           $7,$8,$9,$10,$11,
           $12,$13,$14,$15,$16,
           $17::timestamptz,$18::timestamptz,$19::timestamptz,$20::timestamptz,$21::timestamptz,
           $22,$23
         )`,
        [
          id,
          row.provider ?? 'revenuecat',
          row.verification ?? 'reported',
          row.event_id,
          row.provider_event_type ?? null,
          row.event_type ?? null,
          row.store ?? null,
          row.store_transaction_id ?? null,
          row.product_id ?? null,
          row.new_product_id ?? null,
          row.period_type ?? null,
          row.environment ?? null,
          row.price_minor ?? null,
          row.currency ?? null,
          row.reason ?? null,
          row.is_family_share ?? null,
          row.purchased_at instanceof Date
            ? row.purchased_at.toISOString()
            : null,
          row.expires_at instanceof Date ? row.expires_at.toISOString() : null,
          row.observed_at instanceof Date
            ? row.observed_at.toISOString()
            : null,
          row.received_at instanceof Date
            ? row.received_at.toISOString()
            : null,
          row.createdAt instanceof Date ? row.createdAt.toISOString() : null,
          row.app_user_id ?? null,
          row.user_id !== undefined && row.user_id !== null
            ? toHexId(row.user_id)
            : null,
        ],
      );
    }
  }

  async function insertSignIns(rows: Row[]): Promise<void> {
    for (const row of rows) {
      await pool.query(
        `INSERT INTO "${SCHEMA}".member_sign_in_events (
           id, user_id, at, action, auth_method, ip, ip_trusted,
           platform, app_version, user_agent, expires_at
         ) VALUES ($1,$2,$3::timestamptz,$4,$5,$6,$7,$8,$9,$10,$11::timestamptz)`,
        [
          toHexId(row._id),
          toHexId(row.user_id),
          toIso(row.at),
          row.action,
          row.auth_method,
          row.ip,
          row.ip_trusted,
          row.platform ?? null,
          row.app_version ?? null,
          row.user_agent ?? null,
          toIso(row.expires_at),
        ],
      );
    }
  }

  beforeAll(async () => {
    freezeAdminF6Clock(NOW);
    pg = await startAdminF6Postgres();
    pool = pg.pool;
    restoreEnv = applyEnvOverrides({
      DATA_STORE: 'postgres',
      POSTGRES_URL: pg.postgresUrl,
      MAX_CAP_ENFORCE_FROM: undefined,
      UPSIZE_MAX_CAP_ENFORCE_FROM: undefined,
      CASHBACK_LOCK_ENABLED: undefined,
      GOGOPASS_BILLING_LEDGER_ENABLED: undefined,
      MEMBER_SIGN_IN_LOG_ENABLED: undefined,
    });

    const FakeConnModule = createAdminF6FakeConnectionModule();

    @Module({
      imports: [
        FakeConnModule,
        DataAccessModule,
        AdminScopeModule,
        UserDataModule,
        GoGoPassBillingLedgerDataModule,
        MemberSignInModule,
      ],
      controllers: [MemberActivityController],
      providers: [
        MemberActivityService,
        MemberMessagesService,
        MEMBER_ACTIVITY_PORT_PROVIDER,
        MEMBER_MESSAGES_PORT_PROVIDER,
        AdminActivityService,
        ADMIN_ACTIVITY_PORT_PROVIDER,
        RolesGuard,
      ],
    })
    class MemberActivityPgRecordedModule {}

    const booted = await startAdminF6HttpApp({
      pool,
      modules: [MemberActivityPgRecordedModule],
      guards: [AuthAdminGuard],
      user: structuredClone(RECORDING_ADMIN),
    });
    app = booted.app;
    caller = booted.caller;

    await pool.query(
      `TRUNCATE "${SCHEMA}".gogopass_billing_events, "${SCHEMA}".member_sign_in_events, "${SCHEMA}".notification_deliveries, "${SCHEMA}".user_mycashbacks, "${SCHEMA}".fee_rates, "${SCHEMA}".withdraws, "${SCHEMA}".conversions, "${SCHEMA}".offers, "${SCHEMA}".wallet_adjustments, "${SCHEMA}".points, "${SCHEMA}".user_mycashback_links, "${SCHEMA}".users RESTART IDENTITY CASCADE`,
    );

    await insertUsers([...MEMBERS, ...FRIENDS]);
    for (const row of MY_CASHBACK) {
      await pool.query(
        `INSERT INTO "${SCHEMA}".user_mycashbacks (id, buyer_id, buyer_token, balance_stored, banned_stored)
         VALUES ($1,$2,$3,FALSE,FALSE)`,
        [toHexId(row._id), row.buyerId, row.buyerToken],
      );
    }
    await insertFeeRates(FEE_RATES);
    await insertWithdraws(WITHDRAWS);
    await insertConversions(CONVERSIONS);
    await insertAdjustments(ADJUSTMENTS);
    await insertPoints(POINTS);
    await insertDeliveries(DELIVERIES);
    await insertSignIns(SIGN_INS);
    await insertBilling(BILLING);

    // Seed offers (skipping row 4 which duplicates involve/101, blocked by PG unique index)
    let seq = 1;
    for (const row of OFFERS) {
      if (toHexId(row._id) === hexId(KIND.offer, 4)) continue;
      await pool.query(
        `INSERT INTO "${SCHEMA}".offers (
           id, offer_id, source, offer_name, max_cap, max_cap_kind, seq
         ) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [
          toHexId(row._id),
          row.offer_id,
          row.source ?? null,
          row.offer_name,
          typeof row.max_cap === 'number' ? row.max_cap : null,
          typeof row.max_cap === 'number' ? 'number' : null,
          seq++,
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

  const resetCaller = () => {
    for (const field of Object.keys(caller)) delete caller[field];
    Object.assign(caller, structuredClone(RECORDING_ADMIN));
  };

  const withExtraRows =
    (
      table: string,
      inserter: (rows: Row[]) => Promise<void>,
      rows: () => Row[],
    ): Setup =>
    async () => {
      const added = rows();
      await inserter(added);
      return async () => {
        const ids = added.map((r) => toHexId(r._id));
        await pool.query(
          `DELETE FROM "${SCHEMA}"."${table}" WHERE id = ANY($1::text[])`,
          [ids],
        );
      };
    };

  const withoutBillingRows =
    (ids: string[]): Setup =>
    async () => {
      const removed = BILLING.filter((r) => ids.includes(toHexId(r._id)));
      await pool.query(
        `DELETE FROM "${SCHEMA}".gogopass_billing_events WHERE id = ANY($1::text[])`,
        [ids],
      );
      return async () => {
        await insertBilling(removed);
      };
    };

  const feeRatesAre =
    (rows: Row[]): Setup =>
    async () => {
      await pool.query(`DELETE FROM "${SCHEMA}".fee_rates`);
      if (rows.length > 0) await insertFeeRates(rows);
      return async () => {
        await pool.query(`DELETE FROM "${SCHEMA}".fee_rates`);
        await insertFeeRates(FEE_RATES);
      };
    };

  const withEnv =
    (key: string, value: string): Setup =>
    () => {
      const was = process.env[key];
      process.env[key] = value;
      return () => {
        if (was === undefined) delete process.env[key];
        else process.env[key] = was;
      };
    };

  const refuseAccessLog =
    (action: string): Setup =>
    async () => {
      await pool.query(
        `DROP TRIGGER IF EXISTS tmp_refuse_action ON "${SCHEMA}".admin_activity_events`,
      );
      await pool.query(
        `CREATE OR REPLACE FUNCTION "${SCHEMA}".tmp_refuse_action_fn()
         RETURNS trigger AS $$
         BEGIN
           IF NEW.action = '${action.replace(/'/g, "''")}' THEN
             RAISE EXCEPTION 'refused access log insert for %', NEW.action;
           END IF;
           RETURN NEW;
         END;
         $$ LANGUAGE plpgsql`,
      );
      await pool.query(
        `CREATE TRIGGER tmp_refuse_action
         BEFORE INSERT ON "${SCHEMA}".admin_activity_events
         FOR EACH ROW EXECUTE FUNCTION "${SCHEMA}".tmp_refuse_action_fn()`,
      );
      return async () => {
        await pool.query(
          `DROP TRIGGER IF EXISTS tmp_refuse_action ON "${SCHEMA}".admin_activity_events`,
        );
      };
    };

  const UNKNOWN_MEMBER = hexId(KIND.user, 999);
  const MY_CASHBACK_LINKED = hexId(KIND.myCashback, 1);
  const MY_CASHBACK_UNLINKED = hexId(KIND.myCashback, 2);
  const MY_CASHBACK_VN_LINKED = hexId(KIND.myCashback, 4);

  type RouteOf = (query?: string, member?: string) => RecordedRequest;
  const ROUTES: Array<{ name: string; base: number; route: RouteOf }> = [
    { name: 'timeline', base: 100, route: activity },
    { name: 'billing', base: 140, route: billing },
    { name: 'sign-ins', base: 180, route: signIns },
    { name: 'messages', base: 220, route: messages },
  ];

  const lookupSteps = ({ name, base, route }: (typeof ROUTES)[number]) => {
    const steps: Step[] = [
      {
        n: base,
        slug: `${name}-of-a-thailand-member-for-head-office`,
        request: route(),
      },
      {
        n: base + 1,
        slug: `${name}-with-an-id-that-is-not-24-hex-characters-is-refused-as-no-user`,
        request: route('', 'not-a-member-id'),
      },
      {
        n: base + 2,
        slug: `${name}-with-a-23-character-id-is-refused-as-no-user`,
        request: route('', MEMBER_1.slice(0, 23)),
      },
      {
        n: base + 3,
        slug: `${name}-with-an-upper-case-id-reads-the-same-member`,
        request: route('', MEMBER_1.toUpperCase()),
      },
      {
        n: base + 4,
        slug: `${name}-of-an-id-no-member-and-no-mycashback-account-has-is-not-found`,
        request: route('', UNKNOWN_MEMBER),
      },
      {
        n: base + 5,
        slug: `${name}-of-a-linked-mycashback-id-reads-the-member-who-holds-the-link`,
        request: route('', MY_CASHBACK_LINKED),
      },
      {
        n: base + 6,
        slug: `${name}-of-an-unlinked-mycashback-id-is-an-empty-page-for-head-office`,
        request: route('', MY_CASHBACK_UNLINKED),
      },
      {
        n: base + 7,
        slug: `${name}-of-an-unlinked-mycashback-id-is-refused-to-a-thailand-admin`,
        request: route('', MY_CASHBACK_UNLINKED),
        caller: { scope: TH_SCOPE },
      },
      {
        n: base + 9,
        slug: `${name}-of-a-thailand-member-for-a-thailand-admin`,
        request: route(),
        caller: { scope: TH_SCOPE },
      },
      {
        n: base + 10,
        slug: `${name}-of-a-vietnam-member-is-refused-to-a-thailand-admin`,
        request: route('', userHex(3)),
        caller: { scope: TH_SCOPE },
      },
      {
        n: base + 11,
        slug: `${name}-of-a-member-with-no-market-is-refused-to-a-thailand-admin`,
        request: route('', userHex(4)),
        caller: { scope: TH_SCOPE },
      },
      {
        n: base + 12,
        slug: `${name}-of-a-thailand-member-is-refused-to-a-vietnam-admin`,
        request: route(),
        caller: { scope: VN_SCOPE },
      },
      {
        n: base + 13,
        slug: `${name}-is-refused-to-an-admin-with-no-countries`,
        request: route(),
        caller: { scope: NO_COUNTRY_SCOPE },
      },
      {
        n: base + 14,
        slug: `${name}-of-a-thailand-member-for-a-region-admin`,
        request: route(),
        caller: { scope: SEA_REGION_SCOPE },
      },
      {
        n: base + 15,
        slug: `${name}-is-refused-to-an-admin-whose-region-has-no-countries`,
        request: route(),
        caller: { scope: UNKNOWN_REGION_SCOPE },
      },
      {
        n: base + 16,
        slug: `${name}-of-a-vietnam-member-for-head-office-shows-their-own-rows`,
        request: route('', userHex(3)),
      },
      {
        n: base + 17,
        slug: `${name}-of-a-member-with-no-market-for-head-office-is-an-empty-page`,
        request: route('', userHex(4)),
      },
      {
        n: base + 18,
        slug: `${name}-of-a-linked-mycashback-id-for-a-thailand-admin-reads-the-member-who-holds-it`,
        request: route('', MY_CASHBACK_LINKED),
        caller: { scope: TH_SCOPE },
      },
      {
        n: base + 19,
        slug: `${name}-of-a-mycashback-id-linked-to-a-vietnam-member-is-refused-to-a-thailand-admin`,
        request: route('', MY_CASHBACK_VN_LINKED),
        caller: { scope: TH_SCOPE },
      },
    ];
    return steps;
  };

  const failSql = (match: RegExp, call = 1, reject?: Error): PgQueryHook[] => [
    { match, call, reject: reject ?? new Error('mongo down') },
  ];

  const STEPS: Step[] = [
    {
      n: 1,
      slug: 'timeline-for-a-viewer-is-allowed',
      request: activity(),
      caller: { role: 'viewer' },
    },
    {
      n: 2,
      slug: 'timeline-with-no-role-claim-reads-as-the-least-privileged-and-is-allowed',
      request: activity(),
      setup: () => {
        delete caller.role;
      },
    },
    {
      n: 3,
      slug: 'timeline-for-an-unknown-role-is-refused-by-the-role-guard',
      request: activity(),
      caller: { role: 'intern' },
    },
    {
      n: 4,
      slug: 'timeline-for-a-custom-role-is-refused-by-the-role-guard',
      request: activity(),
      caller: { role: 'finance-team' },
    },
    {
      n: 5,
      slug: 'billing-for-a-viewer-is-allowed',
      request: billing(),
      caller: { role: 'viewer' },
    },
    {
      n: 6,
      slug: 'billing-for-an-unknown-role-is-refused-by-the-role-guard',
      request: billing(),
      caller: { role: 'intern' },
    },
    {
      n: 7,
      slug: 'sign-ins-for-a-viewer-is-allowed',
      request: signIns(),
      caller: { role: 'viewer' },
    },
    {
      n: 8,
      slug: 'sign-ins-for-an-unknown-role-is-refused-by-the-role-guard',
      request: signIns(),
      caller: { role: 'intern' },
    },
    {
      n: 9,
      slug: 'messages-for-a-super-admin-is-allowed',
      request: messages(),
    },
    {
      n: 10,
      slug: 'messages-for-the-super-admin-role-spelled-super-underscore-admin-is-allowed',
      request: messages(),
      caller: { role: 'super_admin' },
    },
    {
      n: 11,
      slug: 'messages-for-an-admin-is-refused-by-the-role-guard',
      request: messages(),
      caller: { role: 'admin' },
    },
    {
      n: 12,
      slug: 'messages-for-a-support-user-is-refused-by-the-role-guard',
      request: messages(),
      caller: { role: 'support' },
    },
    {
      n: 13,
      slug: 'messages-for-a-viewer-is-refused-by-the-role-guard',
      request: messages(),
      caller: { role: 'viewer' },
    },
    {
      n: 14,
      slug: 'messages-for-a-custom-role-is-refused-by-the-role-guard',
      request: messages(),
      caller: { role: 'finance-team' },
    },
    {
      n: 23,
      slug: 'timeline-read-by-the-in-page-agent-is-logged-with-its-origin',
      request: { ...activity(), headers: { [ADMIN_AGENT_HEADER]: 'webmcp' } },
    },
    {
      n: 24,
      slug: 'timeline-with-another-agent-header-value-is-logged-with-no-origin',
      request: { ...activity(), headers: { [ADMIN_AGENT_HEADER]: 'other' } },
    },
    ...(
      [
        ['timeline', 'member.activity_viewed', activity],
        ['billing', 'member.billing_viewed', billing],
        ['sign-ins', 'member.sign_ins_viewed', signIns],
        ['messages', 'member.messages_viewed', messages],
      ] as Array<[string, string, RouteOf]>
    ).flatMap(([name, action, route], index): Step[] => [
      {
        n: 15 + index * 2,
        slug: `${name}-of-an-admin-with-no-identity-is-read-and-then-refused-by-the-access-log`,
        request: route(),
        setup: () => {
          delete caller.sub;
        },
      },
      {
        n: 16 + index * 2,
        slug: `${name}-when-the-store-refuses-the-access-log-row-fails-after-the-reads-ran`,
        request: route(),
        setup: refuseAccessLog(action),
        constraintFailure: true,
      },
    ]),
    ...ROUTES.flatMap(lookupSteps),
    step(
      120,
      'timeline-of-a-vietnam-member-with-thailand-friends-for-head-office-lists-the-friends',
      activity('', userHex(3)),
      {
        setup: withExtraRows(
          'users',
          insertUsers,
          () => THAILAND_FRIENDS_OF_MEMBER_3,
        ),
      },
    ),
    step(
      121,
      'timeline-of-a-vietnam-member-for-a-vietnam-admin-lists-their-rows-and-none-of-their-thailand-friends',
      activity('', userHex(3)),
      {
        caller: { scope: VN_SCOPE },
        setup: withExtraRows(
          'users',
          insertUsers,
          () => THAILAND_FRIENDS_OF_MEMBER_3,
        ),
      },
    ),
    ...EVENT_TYPES.map((type, index): Step => {
      const extra = BILLING_TYPE_STEP_ROWS[type];
      return step(
        typeStepNumber(index),
        TYPE_SLUGS[type],
        activity(`?type=${type}`),
        extra
          ? {
              setup: withExtraRows(
                'gogopass_billing_events',
                insertBilling,
                () => [extra],
              ),
            }
          : {},
      );
    }),
    step(
      320,
      'timeline-type-key-repeated-lists-both-types',
      activity('?type=reward&type=invite_reward'),
    ),
    step(
      321,
      'timeline-type-separated-by-a-comma-lists-both-types',
      activity('?type=reward,invite_reward'),
    ),
    step(
      322,
      'timeline-type-list-with-spaces-is-trimmed',
      activity('?type=%20reward%20,%20wallet_credit'),
    ),
    step(
      323,
      'timeline-with-an-empty-type-lists-every-type',
      activity('?type='),
    ),
    step(
      324,
      'timeline-with-a-type-made-only-of-commas-lists-every-type',
      activity('?type=,,'),
    ),
    step(
      325,
      'timeline-with-a-type-that-is-not-an-event-type-is-refused',
      activity('?type=refund'),
    ),
    step(
      326,
      'timeline-with-one-type-more-than-there-are-event-types-is-refused',
      activity(TOO_MANY_TYPES),
    ),
    step(
      328,
      'timeline-with-a-bracketed-type-key-is-refused-as-an-unknown-property',
      activity('?type%5Ba%5D=b'),
    ),
    step(
      327,
      'timeline-with-the-same-type-twice-lists-it-once',
      activity('?type=reward&type=reward'),
    ),
    step(330, 'timeline-limit-5-page-1', activity('?limit=5')),
    step(331, 'timeline-limit-5-page-2', activity('?limit=5&page=2')),
    step(332, 'timeline-limit-1-page-3', activity('?limit=1&page=3')),
    step(333, 'timeline-default-limit-page-3', activity('?page=3')),
    step(334, 'timeline-page-past-the-end-is-empty', activity('?page=4')),
    step(
      335,
      'timeline-limit-100-lists-all-fifty-nine',
      activity('?limit=100'),
    ),
    step(336, 'timeline-limit-101-is-refused', activity('?limit=101')),
    step(337, 'timeline-limit-0-is-refused', activity('?limit=0')),
    step(338, 'timeline-limit-below-zero-is-refused', activity('?limit=-5')),
    step(339, 'timeline-page-0-is-refused', activity('?page=0')),
    step(340, 'timeline-page-1001-is-refused', activity('?page=1001')),
    step(
      341,
      'timeline-page-1000-is-the-last-page-allowed-and-is-empty',
      activity('?page=1000&limit=1'),
    ),
    step(342, 'timeline-page-that-is-text-is-refused', activity('?page=abc')),
    step(
      343,
      'timeline-limit-that-is-not-a-whole-number-is-refused',
      activity('?limit=2.5'),
    ),
    step(344, 'timeline-with-an-unknown-key-is-refused', activity('?foo=1')),
    step(
      345,
      'timeline-points-limit-2-page-3-asks-every-type-for-page-times-limit-rows',
      activity('?type=points_earned&limit=2&page=3'),
    ),
    step(
      346,
      'timeline-points-limit-2-page-5-is-the-one-row-left',
      activity('?type=points_earned&limit=2&page=5'),
    ),
    step(
      347,
      'timeline-page-1000-with-limit-100-asks-each-type-for-a-hundred-thousand-rows',
      activity('?page=1000&limit=100'),
    ),
    step(
      350,
      'timeline-events-of-two-kinds-at-one-instant-come-higher-id-first',
      activity('?limit=4'),
      {
        setup: together(
          withExtraRows('wallet_adjustments', insertAdjustments, () => [
            adjustmentRow(91, 1, {
              type: 'debit',
              createdAt: at('2026-11-14T10:00:00.000Z'),
            }),
          ]),
          withExtraRows('points', insertPoints, () => [
            pointRow(91, 1, { createdAt: at('2026-11-14T10:00:00.000Z') }),
            pointRow(92, 1, { createdAt: at('2026-11-14T10:00:00.000Z') }),
          ]),
        ),
      },
    ),
    step(
      351,
      'timeline-points-at-one-instant-come-higher-id-first',
      activity('?type=points_earned&from=2026-11-06&to=2026-11-06'),
    ),
    step(
      352,
      'timeline-points-at-one-instant-with-limit-1-keep-the-higher-id',
      activity('?type=points_earned&from=2026-11-06&to=2026-11-06&limit=1'),
    ),
    step(
      360,
      'timeline-day-range-takes-the-first-and-last-instant-of-the-day-and-no-more',
      activity('?type=points_earned&from=2026-11-10&to=2026-11-10'),
    ),
    step(
      361,
      'timeline-from-day-only-leaves-the-end-open',
      activity('?type=points_earned&from=2026-11-10'),
    ),
    step(
      362,
      'timeline-to-day-only-leaves-the-start-open',
      activity('?type=points_earned&to=2026-11-10'),
    ),
    step(
      363,
      'timeline-range-that-ends-before-it-starts-is-refused',
      activity('?from=2026-11-10&to=2026-11-09'),
    ),
    step(
      364,
      'timeline-day-that-does-not-exist-is-refused',
      activity('?from=2026-02-30'),
    ),
    step(
      365,
      'timeline-day-with-the-wrong-shape-is-refused',
      activity('?from=2026-1-1'),
    ),
    step(
      366,
      'timeline-end-day-that-is-not-a-day-is-refused',
      activity('?to=not-a-day'),
    ),
    step(
      367,
      'timeline-of-one-day-lists-the-events-of-that-bangkok-day',
      activity('?from=2026-11-10&to=2026-11-10'),
    ),
    step(
      368,
      'timeline-day-check-comes-before-the-member-lookup',
      activity('?from=2026-02-30', UNKNOWN_MEMBER),
    ),
    step(
      369,
      'timeline-good-days-for-an-unknown-member-are-not-found',
      activity('?from=2026-11-10', UNKNOWN_MEMBER),
    ),
    step(
      370,
      'timeline-range-across-a-month-end-takes-each-bangkok-day-of-it',
      activity('?type=invite_reward&from=2026-10-30&to=2026-11-02'),
    ),
    step(
      372,
      'timeline-requested-withdrawals-are-dated-by-their-creation',
      activity('?type=withdrawal_requested&from=2026-10-20&to=2026-10-20'),
    ),
    step(
      373,
      'timeline-approved-withdrawals-are-dated-by-their-approval',
      activity('?type=withdrawal_approved&from=2026-10-21&to=2026-10-21'),
    ),
    step(
      374,
      'timeline-paid-withdrawals-are-dated-by-their-payment',
      activity('?type=withdrawal_paid&from=2026-10-22&to=2026-10-22'),
    ),
    step(
      375,
      'timeline-rejected-withdrawals-are-dated-by-their-last-update',
      activity('?type=withdrawal_rejected&from=2026-10-26&to=2026-10-26'),
    ),
    step(
      376,
      'timeline-returned-withdrawals-are-dated-by-their-return',
      activity('?type=withdrawal_returned&from=2026-10-18&to=2026-10-18'),
    ),
    step(
      377,
      'timeline-tracked-cashback-is-dated-by-the-purchase',
      activity('?type=cashback_tracked&from=2026-11-11&to=2026-11-11'),
    ),
    step(
      378,
      'timeline-approved-cashback-is-dated-by-its-lifecycle-time',
      activity('?type=cashback_approved&from=2026-11-12&to=2026-11-12'),
    ),
    step(
      379,
      'timeline-rewards-are-dated-by-the-conversion-time',
      activity('?type=reward&from=2026-11-04&to=2026-11-04'),
    ),
    step(
      380,
      'timeline-invite-rewards-are-dated-by-the-conversion-time',
      activity('?type=invite_reward&from=2026-11-02&to=2026-11-02'),
    ),
    step(
      381,
      'timeline-friends-are-dated-by-their-sign-up',
      activity('?type=invite_joined&from=2026-11-13&to=2026-11-13'),
    ),
    step(
      400,
      'timeline-search-for-a-title-keeps-every-event-of-that-title',
      activity('?search=withdrawal'),
    ),
    step(
      401,
      'timeline-search-for-one-whole-title-keeps-that-type-only',
      activity('?search=withdrawal%20paid'),
    ),
    step(
      402,
      'timeline-search-for-a-shop-name-finds-its-cashback',
      activity('?search=Synthetic%20Shop%20A'),
    ),
    step(
      403,
      'timeline-search-for-a-reason-finds-the-wallet-adjustment',
      activity('?search=goodwill'),
    ),
    step(
      404,
      'timeline-search-for-a-withdrawal-id-finds-its-events',
      activity('?search=64024b020000000000000002'),
    ),
    step(
      405,
      'timeline-search-for-a-conversion-id-finds-its-cashback-events',
      activity('?search=64024b030000000000000001'),
    ),
    step(
      406,
      'timeline-search-text-with-pattern-characters-is-matched-as-written',
      activity('?search=%2850%25%20off%29'),
    ),
    step(
      407,
      'timeline-search-ignores-case',
      activity('?search=SYNTHETIC%20SHOP%20A'),
    ),
    step(
      408,
      'timeline-search-of-blanks-is-no-search',
      activity('?search=%20%20%20'),
    ),
    step(
      409,
      'timeline-search-with-a-dot-does-not-read-it-as-any-character',
      activity('?search=Synthetic.Shop'),
    ),
    step(
      410,
      'timeline-search-of-101-characters-is-refused',
      activity(`?search=${'x'.repeat(101)}`),
    ),
    step(
      411,
      'timeline-search-of-100-characters-is-allowed-and-finds-nothing',
      activity(`?search=${'x'.repeat(100)}`),
    ),
    step(
      412,
      'timeline-search-for-reward-takes-both-reward-titles-and-a-shop-named-reward',
      activity('?search=reward'),
    ),
    step(
      413,
      'timeline-search-for-a-title-only-a-row-gets-finds-nothing',
      activity('?search=taken%20back'),
    ),
    step(
      414,
      'timeline-search-with-a-type-list-a-range-and-a-page-together',
      activity(
        '?type=wallet_credit,wallet_debit&search=Synthetic&from=2026-11-05&to=2026-11-13&limit=3&page=2',
      ),
    ),
    step(
      415,
      'timeline-search-for-an-id-of-24-hex-that-no-row-has-finds-nothing',
      activity('?search=64024bffffffffffffffffff'),
    ),
    step(
      420,
      'timeline-with-no-fee-rate-shows-purchases-with-no-amount-and-payouts-in-full',
      activity('?type=cashback_tracked,cashback_approved,reward'),
      { setup: feeRatesAre([]) },
    ),
    step(
      421,
      'timeline-with-a-fee-rate-of-25-percent-and-a-cap-of-5',
      activity('?type=cashback_tracked,cashback_approved'),
      {
        setup: feeRatesAre([
          { _id: objectId(KIND.fee, 21), system: 25, max_cap: 5 },
        ]),
      },
    ),
    step(
      422,
      'timeline-with-a-fee-rate-and-a-cap-of-zero',
      activity('?type=cashback_tracked'),
      {
        setup: feeRatesAre([
          { _id: objectId(KIND.fee, 22), system: 0, max_cap: 0 },
        ]),
      },
    ),
    step(
      423,
      'timeline-with-two-fee-rates-uses-the-first-stored',
      activity('?type=cashback_tracked'),
      {
        setup: feeRatesAre([
          { _id: objectId(KIND.fee, 23), system: 10, max_cap: 400 },
          { _id: objectId(KIND.fee, 24), system: 90, max_cap: 1 },
        ]),
      },
    ),
    step(
      424,
      'timeline-before-the-max-cap-start-date-pays-after-the-fee-only',
      activity('?type=cashback_tracked'),
      { setup: withEnv('MAX_CAP_ENFORCE_FROM', '2026-12-01T00:00:00.000Z') },
    ),
    step(
      427,
      'timeline-with-a-fee-rate-that-has-no-fee-percent-takes-it-as-zero',
      activity('?type=cashback_tracked'),
      { setup: feeRatesAre([{ _id: objectId(KIND.fee, 27), max_cap: 400 }]) },
    ),
    step(
      428,
      'timeline-with-a-fee-rate-that-has-no-cap-takes-it-as-zero',
      activity('?type=cashback_tracked'),
      { setup: feeRatesAre([{ _id: objectId(KIND.fee, 28), system: 10 }]) },
    ),
    step(
      429,
      'timeline-purchase-with-no-currency-and-no-status-reads-thb-and-no-status',
      activity('?type=cashback_tracked&search=Synthetic%20Shop%20C'),
      {
        setup: withExtraRows('conversions', insertConversions, () => [
          conversionRow(30, {
            offer_name: 'Synthetic Shop C',
            currency: undefined,
            conversion_status: undefined,
          }),
        ]),
      },
    ),
    step(
      426,
      'timeline-of-wallet-lines-only-does-not-read-the-conversion-with-a-text-payout',
      activity('?type=wallet_credit,wallet_debit'),
      {
        setup: withExtraRows('conversions', insertConversions, () => [
          CONVERSION_WITH_A_TEXT_PAYOUT,
        ]),
      },
    ),
    step(
      430,
      'timeline-purchase-on-another-network-takes-the-cap-of-its-own-networks-shop-row',
      activity('?type=cashback_tracked&search=another%20network'),
      {
        setup: withExtraRows('conversions', insertConversions, () => [
          CONVERSION_ON_ANOTHER_NETWORK,
        ]),
      },
    ),
    step(
      432,
      'timeline-purchase-whose-shop-has-no-row-is-listed-with-the-global-cap',
      activity('?type=cashback_tracked&search=no%20offer%20row'),
      {
        setup: withExtraRows('conversions', insertConversions, () => [
          CONVERSION_WITH_NO_OFFER,
        ]),
      },
    ),
    step(
      433,
      'timeline-purchase-at-a-shop-row-with-no-network-reads-it-as-involve',
      activity('?type=cashback_tracked&search=Synthetic%20Shop%20E'),
      {
        setup: withExtraRows('conversions', insertConversions, () => [
          CONVERSION_AT_A_SHOP_WITH_NO_NETWORK,
        ]),
      },
    ),
    step(
      500,
      'billing-of-a-member-linked-by-the-provider-id-lists-their-own-and-the-id-only-rows',
      billing('', userHex(7)),
    ),
    step(
      501,
      'billing-of-another-member-shows-their-own-trial',
      billing('', userHex(2)),
    ),
    step(
      502,
      'billing-of-an-erased-member-is-empty-and-reads-no-ledger-row',
      billing('', userHex(8)),
    ),
    step(503, 'billing-limit-3-page-1', billing('?limit=3')),
    step(
      504,
      'billing-limit-3-page-2-breaks-a-tie-by-id',
      billing('?limit=3&page=2'),
    ),
    step(
      505,
      'billing-limit-3-page-3-is-the-last-and-is-short',
      billing('?limit=3&page=3'),
    ),
    step(
      506,
      'billing-page-past-the-end-is-empty-and-still-says-trial-used',
      billing('?limit=3&page=4'),
    ),
    step(
      507,
      'billing-limit-100-lists-the-rows-that-have-an-observation-time-and-counts-the-one-that-has-none',
      billing('?limit=100'),
    ),
    step(508, 'billing-limit-101-is-refused', billing('?limit=101')),
    step(509, 'billing-limit-0-is-refused', billing('?limit=0')),
    step(510, 'billing-page-1001-is-refused', billing('?page=1001')),
    step(511, 'billing-page-0-is-refused', billing('?page=0')),
    step(
      512,
      'billing-with-an-unknown-key-is-refused',
      billing('?from=2026-11-01'),
    ),
    step(
      513,
      'billing-while-the-ledger-switch-is-on-says-recording',
      billing(),
      { setup: withEnv('GOGOPASS_BILLING_LEDGER_ENABLED', '1') },
    ),
    step(
      514,
      'billing-while-the-ledger-switch-is-true-and-not-1-says-not-recording',
      billing(),
      { setup: withEnv('GOGOPASS_BILLING_LEDGER_ENABLED', 'true') },
    ),
    step(
      515,
      'billing-of-a-member-whose-only-trial-is-a-sandbox-one-says-trial-unknown',
      billing(),
      { setup: withoutBillingRows([hexId(KIND.billing, 1)]) },
    ),
    step(
      516,
      'billing-of-a-member-with-no-rows-at-all-is-empty-with-trial-unknown',
      billing('', userHex(1)),
      {
        setup: withoutBillingRows(
          BILLING.filter(
            (r) => r.user_id && toHexId(r.user_id) === userHex(1),
          ).map((r) => toHexId(r._id)),
        ),
      },
    ),
    step(
      517,
      'billing-of-a-member-with-a-later-second-trial-dates-trial-use-from-the-first',
      billing(),
      {
        setup: withExtraRows('gogopass_billing_events', insertBilling, () => [
          BILLING_LATER_TRIAL,
        ]),
      },
    ),
    step(
      600,
      'sign-ins-by-address-prefix-with-dots-keeps-only-addresses-that-start-with-it',
      signIns('?ip=203.0.113.'),
    ),
    step(
      601,
      'sign-ins-by-a-whole-address-also-finds-the-longer-ones-that-start-with-it',
      signIns('?ip=203.0.113.5'),
    ),
    step(
      602,
      'sign-ins-by-an-upper-case-address-finds-lower-and-upper-case-rows',
      signIns('?ip=2001:DB8'),
    ),
    step(
      603,
      'sign-ins-by-an-address-written-as-ipv6-mapped-ipv4-reads-it-as-ipv4',
      signIns('?ip=::ffff:203.0.113.5'),
    ),
    step(
      604,
      'sign-ins-by-the-mapped-prefix-alone-is-kept-as-typed-and-finds-nothing',
      signIns('?ip=::ffff:'),
    ),
    step(
      605,
      'sign-ins-with-an-address-that-is-not-an-address-is-refused',
      signIns('?ip=zzz'),
    ),
    step(
      606,
      'sign-ins-with-an-address-of-46-characters-is-refused',
      signIns(`?ip=${'1'.repeat(46)}`),
    ),
    step(607, 'sign-ins-with-an-empty-address-is-refused', signIns('?ip=')),
    step(
      608,
      'sign-ins-with-an-address-of-45-characters-is-allowed',
      signIns(`?ip=${'a'.repeat(45)}`),
    ),
    step(
      609,
      'sign-ins-day-range-takes-the-first-and-last-instant-of-the-day-and-no-more',
      signIns('?from=2026-11-10&to=2026-11-10'),
    ),
    step(
      610,
      'sign-ins-from-day-only-leaves-the-end-open',
      signIns('?from=2026-11-12'),
    ),
    step(
      611,
      'sign-ins-to-day-only-leaves-the-start-open',
      signIns('?to=2026-11-09'),
    ),
    step(
      612,
      'sign-ins-range-that-ends-before-it-starts-is-refused',
      signIns('?from=2026-11-10&to=2026-11-09'),
    ),
    step(
      613,
      'sign-ins-day-that-does-not-exist-is-refused',
      signIns('?to=2026-02-30'),
    ),
    step(
      614,
      'sign-ins-day-with-the-wrong-shape-is-refused',
      signIns('?from=2026-1-1'),
    ),
    step(
      615,
      'sign-ins-day-check-comes-before-the-member-lookup',
      signIns('?from=2026-02-30', UNKNOWN_MEMBER),
    ),
    step(
      616,
      'sign-ins-good-days-for-an-unknown-member-are-not-found',
      signIns('?from=2026-11-10', UNKNOWN_MEMBER),
    ),
    step(
      617,
      'sign-ins-with-address-range-and-page-together',
      signIns('?ip=198.51&from=2026-11-09&to=2026-11-10&limit=2&page=2'),
    ),
    step(618, 'sign-ins-limit-3-page-1', signIns('?limit=3')),
    step(619, 'sign-ins-limit-3-page-2', signIns('?limit=3&page=2')),
    step(
      620,
      'sign-ins-page-past-the-end-is-empty',
      signIns('?limit=100&page=2'),
    ),
    step(621, 'sign-ins-limit-100', signIns('?limit=100')),
    step(622, 'sign-ins-limit-101-is-refused', signIns('?limit=101')),
    step(623, 'sign-ins-limit-0-is-refused', signIns('?limit=0')),
    step(624, 'sign-ins-page-1001-is-refused', signIns('?page=1001')),
    step(625, 'sign-ins-page-0-is-refused', signIns('?page=0')),
    step(626, 'sign-ins-with-an-unknown-key-is-refused', signIns('?search=a')),
    step(
      627,
      'sign-ins-at-one-instant-come-higher-id-first',
      signIns('?from=2026-11-06&to=2026-11-06'),
    ),
    step(
      628,
      'sign-ins-of-another-member-show-their-own-rows',
      signIns('', userHex(2)),
    ),
    step(
      629,
      'sign-ins-by-address-prefix-with-dots-leaves-out-an-address-that-holds-it-past-the-start',
      signIns('?ip=203.0.113.'),
      {
        setup: withExtraRows('member_sign_in_events', insertSignIns, () => [
          SIGN_IN_WITH_THE_PREFIX_INSIDE,
        ]),
      },
    ),
    step(700, 'messages-on-the-email-channel-only', messages('?channel=email')),
    step(701, 'messages-on-the-push-channel-only', messages('?channel=push')),
    step(702, 'messages-on-the-line-channel-only', messages('?channel=line')),
    step(
      703,
      'messages-on-the-in-app-channel-only',
      messages('?channel=in_app'),
    ),
    step(
      704,
      'messages-on-a-channel-that-is-not-listed-are-refused',
      messages('?channel=sms'),
    ),
    step(
      705,
      'messages-with-an-empty-channel-are-refused',
      messages('?channel='),
    ),
    step(706, 'messages-limit-5-page-1', messages('?limit=5')),
    step(707, 'messages-limit-5-page-2', messages('?limit=5&page=2')),
    step(
      708,
      'messages-limit-5-page-4-is-the-last-and-is-short',
      messages('?limit=5&page=4'),
    ),
    step(
      709,
      'messages-page-past-the-end-is-empty',
      messages('?limit=5&page=5'),
    ),
    step(710, 'messages-limit-100', messages('?limit=100')),
    step(711, 'messages-limit-101-is-refused', messages('?limit=101')),
    step(712, 'messages-limit-0-is-refused', messages('?limit=0')),
    step(713, 'messages-page-1001-is-refused', messages('?page=1001')),
    step(714, 'messages-page-0-is-refused', messages('?page=0')),
    step(715, 'messages-with-an-unknown-key-is-refused', messages('?q=a')),
    step(
      716,
      'messages-at-one-instant-come-higher-id-first',
      messages('?channel=push&limit=2&page=2'),
    ),
    step(
      717,
      'messages-of-another-member-show-a-row-on-each-channel',
      messages('', userHex(2)),
    ),
    step(
      719,
      'messages-with-a-row-that-has-no-event-key-show-an-empty-event-and-no-label',
      messages('?limit=1'),
      {
        setup: withExtraRows(
          'notification_deliveries',
          insertDeliveries,
          () => [
            deliveryRow(50, 1, {
              event_key: undefined,
              createdAt: at('2026-11-20T05:00:00.000Z'),
            }),
          ],
        ),
      },
    ),
    step(
      718,
      'messages-limit-1-page-18-is-the-last-message-with-no-time',
      messages('?limit=1&page=18'),
    ),
    step(800, 'timeline-when-the-member-read-fails', activity(), {
      hooks: failSql(/SELECT\s+"id",\s*"market"\s+FROM[\s\S]*"?users"?/i),
    }),
    step(
      801,
      'timeline-when-the-mycashback-account-read-fails',
      activity('', MY_CASHBACK_LINKED),
      {
        hooks: failSql(/FROM[\s\S]*user_mycashbacks/i),
      },
    ),
    step(
      802,
      'timeline-when-the-link-owner-read-fails',
      activity('', MY_CASHBACK_LINKED),
      {
        hooks: failSql(/INNER JOIN[\s\S]*user_mycashback_links/i),
      },
    ),
    step(803, 'timeline-when-the-fee-rate-read-fails', activity(), {
      hooks: failSql(/FROM[\s\S]*fee_rates/i),
    }),
    step(804, 'timeline-when-a-conversion-read-fails', activity(), {
      hooks: failSql(
        /SELECT[\s\S]*c\.offer_name[\s\S]*FROM[\s\S]*conversions/i,
      ),
    }),
    step(805, 'timeline-when-a-conversion-count-fails', activity(), {
      hooks: failSql(/SELECT\s+COUNT\(\*\)::int[\s\S]*FROM[\s\S]*conversions/i),
    }),
    step(806, 'timeline-when-a-withdrawal-read-fails', activity(), {
      hooks: failSql(/SELECT[\s\S]*w\.id[\s\S]*FROM[\s\S]*withdraws/i),
    }),
    step(807, 'timeline-when-a-withdrawal-count-fails', activity(), {
      hooks: failSql(/SELECT\s+COUNT\(\*\)::int[\s\S]*FROM[\s\S]*withdraws/i),
    }),
    step(808, 'timeline-when-a-wallet-adjustment-read-fails', activity(), {
      hooks: failSql(/SELECT[\s\S]*a\.id[\s\S]*FROM[\s\S]*wallet_adjustments/i),
    }),
    step(809, 'timeline-when-a-wallet-adjustment-count-fails', activity(), {
      hooks: failSql(
        /SELECT\s+COUNT\(\*\)::int[\s\S]*FROM[\s\S]*wallet_adjustments/i,
      ),
    }),
    step(810, 'timeline-when-a-points-read-fails', activity(), {
      hooks: failSql(/SELECT[\s\S]*p\.id[\s\S]*FROM[\s\S]*points/i),
    }),
    step(811, 'timeline-when-a-points-count-fails', activity(), {
      hooks: failSql(/SELECT\s+COUNT\(\*\)::int[\s\S]*FROM[\s\S]*points/i),
    }),
    step(812, 'timeline-when-the-friends-read-fails', activity(), {
      hooks: failSql(/SELECT[\s\S]*u\.id[\s\S]*FROM[\s\S]*users/i),
    }),
    step(813, 'timeline-when-the-friends-count-fails', activity(), {
      hooks: failSql(/SELECT\s+COUNT\(\*\)::int[\s\S]*FROM[\s\S]*users/i),
    }),
    step(814, 'billing-when-the-member-lookup-read-fails', billing(), {
      hooks: failSql(/SELECT\s+"id",\s*"market"\s+FROM[\s\S]*"?users"?/i),
    }),
    step(
      815,
      'billing-when-the-ledger-reads-the-account-and-that-read-fails',
      billing(),
      {
        hooks: failSql(
          /SELECT\s+revenuecat_app_user_id[\s\S]*FROM[\s\S]*users/i,
        ),
      },
    ),
    step(816, 'billing-when-the-ledger-page-read-fails', billing(), {
      hooks: failSql(
        /SELECT\s+id,\s*event_type[\s\S]*FROM[\s\S]*gogopass_billing_events/i,
      ),
    }),
    step(817, 'billing-when-the-ledger-count-fails', billing(), {
      hooks: failSql(
        /SELECT\s+COUNT\(\*\)::int[\s\S]*FROM[\s\S]*gogopass_billing_events/i,
      ),
    }),
    step(818, 'billing-when-the-trial-read-fails', billing(), {
      hooks: failSql(
        /SELECT\s+id,[\s\S]*observed_at[\s\S]*FROM[\s\S]*gogopass_billing_events/i,
      ),
    }),
    step(819, 'sign-ins-when-the-member-lookup-read-fails', signIns(), {
      hooks: failSql(/SELECT\s+"id",\s*"market"\s+FROM[\s\S]*"?users"?/i),
    }),
    step(820, 'sign-ins-when-the-page-read-fails', signIns(), {
      hooks: failSql(
        /SELECT\s+(?!COUNT)[\s\S]*FROM[\s\S]*member_sign_in_events/i,
      ),
    }),
    step(821, 'sign-ins-when-the-count-fails', signIns(), {
      hooks: failSql(
        /SELECT\s+COUNT\(\*\)::int[\s\S]*FROM[\s\S]*member_sign_in_events/i,
      ),
    }),
    step(822, 'messages-when-the-member-lookup-read-fails', messages(), {
      hooks: failSql(/SELECT\s+"id",\s*"market"\s+FROM[\s\S]*"?users"?/i),
    }),
    step(823, 'messages-when-the-page-read-fails', messages(), {
      hooks: failSql(
        /SELECT\s+(?!COUNT)[\s\S]*FROM[\s\S]*notification_deliveries/i,
      ),
    }),
    step(824, 'messages-when-the-count-fails', messages(), {
      hooks: failSql(
        /SELECT\s+COUNT\(\*\)::int[\s\S]*FROM[\s\S]*notification_deliveries/i,
      ),
    }),
    step(
      825,
      'messages-when-the-store-hits-its-time-limit-the-read-fails-and-never-answers-an-empty-page',
      messages(),
      {
        hooks: failSql(
          /SELECT\s+(?!COUNT)[\s\S]*FROM[\s\S]*notification_deliveries/i,
          1,
          Object.assign(new Error('operation exceeded time limit'), {
            code: '57014',
          }),
        ),
      },
    ),
  ];

  it('gives every step its own number', () => {
    const numbers = STEPS.map((s) => s.n);
    expect(new Set(numbers).size).toBe(numbers.length);
  });

  it('has a step for every event type the timeline has', () => {
    expect([...EVENT_TYPES]).toEqual([...MEMBER_ACTIVITY_TYPES]);
  });

  for (const s of STEPS) {
    const name = `${String(s.n).padStart(3, '0')}-${s.slug}`;
    it(name, async () => {
      resetCaller();
      Object.assign(caller, structuredClone(s.caller ?? {}));
      const undo = await s.setup?.();
      let beforeActIds = new Set<string>();
      try {
        await replayAdminF6HttpStep({
          pool,
          httpServer: app.getHttpServer(),
          dir: DIR,
          name,
          req: s.request,
          replayed,
          schema: SCHEMA,
          hooks: s.hooks,
          includeActivityRows: false,
          beforeStep: async () => {
            const pre = await pool.query<{ id: string }>(
              `SELECT id FROM "${SCHEMA}".admin_activity_events`,
            );
            beforeActIds = new Set(pre.rows.map((r) => r.id));
          },
          afterStep: async () => {
            const rows = await readNewAdminActivityRows(
              pool,
              beforeActIds,
              SCHEMA,
            );
            const normalized = rows.map((row) => {
              const out = { ...row };
              if (
                typeof out.occurred_at === 'string' &&
                typeof out.expire_at === 'string' &&
                new Date(out.expire_at).getTime() -
                  new Date(out.occurred_at).getTime() ===
                  YEAR_MS
              ) {
                out.expire_at = 'occurred_at + 365 days';
              }
              return out;
            });
            return { activity: normalized };
          },
          normalizeRecorded: (rec) => {
            if (s.constraintFailure && rec.effects) {
              rec.effects.logs = [
                {
                  via: 'Logger.prototype.error',
                  args: ['<constraint failure>'],
                },
              ];
            }
          },
          normalizeLiveEffects: (live) => {
            if (s.constraintFailure) {
              live.logs = [
                {
                  via: 'Logger.prototype.error',
                  args: ['<constraint failure>'],
                },
              ];
            }
          },
        });
      } finally {
        if (undo) await undo();
        jest.setSystemTime(NOW);
      }
    });
  }

  it('has no answer that holds a value the routes must never return', () => {
    const answers = readdirSync(DIR)
      .filter((file) => file.endsWith('.json'))
      .map((file) => ({
        file,
        body: JSON.stringify(
          (JSON.parse(readFileSync(path.join(DIR, file), 'utf8')) as Row)
            .response,
        ),
      }));
    expect(answers.length).toBeGreaterThan(100);
    expect(
      answers
        .filter(({ body }) =>
          NEVER_RETURNED.some((text) => body.includes(text)),
        )
        .map(({ file }) => file),
    ).toEqual([]);
  });
});
