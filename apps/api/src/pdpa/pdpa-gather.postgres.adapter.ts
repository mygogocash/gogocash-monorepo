import { Inject, Injectable, Optional } from '@nestjs/common';
import { Types } from 'mongoose';

import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';

import { MANUAL_OFFER_ACTIVATION_SOURCE } from 'src/gototrack/schemas/gototrack-activation-event.schema';
import { PdpaGatherPort, type PdpaGatherRow } from './pdpa-gather.port';

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;
const UTC_FORMAT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;
const INTERNAL_EXTRA_KEYS = new Set([
  '__absent_keys',
  '__null_keys',
  'id_kind',
  'user_id_kind',
]);
const WITHDRAW_REDACTED_KEYS = new Set([
  'return_reason',
  'return_evidence_file',
]);

type ColKind =
  | 'text'
  | 'num'
  | 'bool'
  | 'date'
  | 'date_arr'
  | 'json'
  | 'text_arr'
  | 'num_arr';

type ColDef = {
  readonly col: string;
  readonly kind: ColKind;
  readonly outKey?: string;
};

type TableSpec = {
  readonly table: string;
  readonly hasUserIdKind: boolean;
  readonly extraCol?: 'extra' | 'extra_fields';
  readonly hasStoredNullKeys?: boolean;
  readonly hasStoredAbsentKeys?: boolean;
  readonly includeUserId?: boolean;
  readonly redactedKeys?: ReadonlySet<string>;
  readonly cols: readonly ColDef[];
};

const c = (col: string, kind: ColKind, outKey?: string): ColDef =>
  outKey ? { col, kind, outKey } : { col, kind };

function defineOwnProp(
  target: PdpaGatherRow,
  key: string,
  value: unknown,
): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function requireObjectIdHex(value: string): string {
  // Mirror `new Types.ObjectId(value)`: throw on non-24-hex input.
  if (!OBJECT_ID_HEX.test(value)) {
    return new Types.ObjectId(value).toHexString();
  }
  return value.toLowerCase();
}

function presentJsonValue(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (value instanceof Date) return value;
  if (Array.isArray(value)) {
    return value.map((item) => presentJsonValue(item));
  }
  if (typeof value === 'object') {
    const rec = value as Record<string, unknown>;
    const ownKeys = Object.keys(rec);
    if (
      ownKeys.length === 1 &&
      ownKeys[0] === '$oid' &&
      typeof rec.$oid === 'string' &&
      OBJECT_ID_HEX.test(rec.$oid)
    ) {
      return rec.$oid.toLowerCase();
    }
    if (
      ownKeys.length === 1 &&
      ownKeys[0] === '$date' &&
      typeof rec.$date === 'string'
    ) {
      return new Date(rec.$date);
    }
    const out: PdpaGatherRow = {};
    for (const key of ownKeys) {
      defineOwnProp(out, key, presentJsonValue(rec[key]));
    }
    return out;
  }
  return value;
}

function parseExtraText(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== 'string' || raw.length === 0) return null;
  const parsed: unknown = JSON.parse(raw);
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }
  return parsed as Record<string, unknown>;
}

function parsePgDate(value: unknown): Date | undefined {
  if (value === null || value === undefined) return undefined;
  if (value instanceof Date) return value;
  const parsed = new Date(String(value));
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

function pgUtcSelect(column: string): PgSqlFragment {
  const col = pgRaw(column);
  return pgSql`to_char(${col} AT TIME ZONE 'UTC', ${pgRaw(UTC_FORMAT)}) AS ${col}`;
}

const TABLE_SPECS = {
  members: {
    table: 'users',
    hasUserIdKind: false,
    extraCol: 'extra',
    hasStoredNullKeys: true,
    includeUserId: false,
    cols: [
      c('withdraw_lock_seq', 'num'),
      c('quest_task_award_lock_seq', 'num'),
      c('session_version', 'num'),
      c('sessions_revoked_at', 'date'),
      c('address', 'text'),
      c('id_crossmint', 'text'),
      c('id_firebase', 'text'),
      c('email', 'text'),
      c('username', 'text'),
      c('id_twitter', 'text'),
      c('country', 'text'),
      c('market', 'text'),
      c('locale', 'text'),
      c('privilege', 'text'),
      c('mobile', 'text'),
      c('phone', 'text'),
      c('wallet_address', 'text'),
      c('verified_phone_e164', 'text'),
      c('birthdate', 'text'),
      c('gender', 'text'),
      c('provider', 'text'),
      c('disabled', 'bool'),
      c('id_telegram', 'text'),
      c('wallet_frozen', 'bool'),
      c('wallet_frozen_at', 'date'),
      c('wallet_frozen_by', 'text'),
      c('referred_by', 'text'),
      c('referral_window_days', 'num'),
      c('referral_bonus_eligible', 'bool'),
      c('referral_code', 'text'),
      c('credit_score', 'num'),
      c('credit_tier', 'text'),
      c('revenuecat_app_user_id', 'text'),
      c('membership_tier', 'text'),
      c('id_line', 'text'),
      c('id_google', 'text'),
      c('id_facebook', 'text'),
      c('id_password', 'text'),
      c('retired_password_uids', 'text_arr'),
      c('firebase_phone_uids', 'text_arr'),
      c('email_verified', 'bool'),
      c('email_linked_at', 'date'),
      c('email_undeliverable_at', 'date'),
      c('email_undeliverable_reason', 'text'),
      c('email_undeliverable_fingerprint', 'text'),
      c('email_undeliverable_cleared_at', 'date'),
      c('legal_address', 'text'),
      c('state', 'text'),
      c('city', 'text'),
      c('zip', 'text'),
      c('email_mcb', 'text'),
      c('mycashback_linked_at', 'date'),
      c('mycashback_linked_by', 'text'),
      c('mycashback_link_released_at', 'date'),
      c('mycashback_linked_ids_raw', 'json', 'mycashback_linked_ids'),
      c('avatar_url', 'text'),
      c('consent', 'json'),
      c('age_attested_at', 'date'),
      c('terms_version_accepted', 'text'),
      c('terms_content_sha256_accepted', 'text'),
      c('terms_accepted_at', 'date'),
      c('deletion_requested_at', 'date'),
      c('deletion_scheduled_for', 'date'),
      c('anonymized_at', 'date'),
      c('merged_into_user_id', 'text'),
      c('merged_account_ids', 'text_arr'),
      c('deletion_follows_user_id', 'text'),
      c('firebase_uid_pending_delete', 'text'),
      c('firebase_uids_pending_delete', 'text_arr'),
      c('firebase_phones_pending_lookup', 'text_arr'),
      c('created_at', 'date', 'createdAt'),
      c('updated_at', 'date', 'updatedAt'),
      c('version', 'num', '__v'),
    ],
  },
  myCashbacks: {
    table: 'user_mycashbacks',
    hasUserIdKind: false,
    extraCol: 'extra',
    hasStoredAbsentKeys: true,
    includeUserId: false,
    cols: [
      c('buyer_id', 'text'),
      c('buyer_token', 'text'),
      c('phone_number', 'text'),
      c('email', 'text'),
      c('publisher_id', 'text'),
      c('binded', 'bool'),
      c('first_name', 'text'),
      c('last_name', 'text'),
      c('facebook_identity', 'text'),
      c('instagram_identity', 'text'),
      c('twitter_identity', 'text'),
      c('line_identity', 'text'),
      c('rating', 'num'),
      c('address', 'text'),
      c('city', 'text'),
      c('zip_code', 'text'),
      c('banned', 'bool'),
      c('banned_note', 'text'),
      c('note', 'text'),
      c('gender', 'text'),
      c('credit_score_type', 'num'),
      c('is_re_seller', 'bool'),
      c('date_of_birth', 'date'),
      c('email_verified', 'bool'),
      c('phone_number_verified', 'bool'),
      c('picture_profile', 'text'),
      c('created_at', 'date', 'createdAt'),
      c('updated_at', 'date', 'updatedAt'),
    ],
  },
  withdrawMethods: {
    table: 'withdraw_methods',
    hasUserIdKind: true,
    extraCol: 'extra',
    hasStoredNullKeys: true,
    hasStoredAbsentKeys: true,
    includeUserId: true,
    cols: [
      c('account_no', 'text'),
      c('account_name', 'text'),
      c('bank_name', 'text'),
      c('bank_code', 'text'),
      c('is_default', 'bool'),
      c('needs_update_at', 'date'),
      c('needs_update_reason', 'text'),
      c('created_at', 'date', 'createdAt'),
      c('updated_at', 'date', 'updatedAt'),
    ],
  },
  withdrawals: {
    table: 'withdraws',
    hasUserIdKind: true,
    extraCol: 'extra',
    hasStoredNullKeys: true,
    hasStoredAbsentKeys: true,
    includeUserId: true,
    redactedKeys: WITHDRAW_REDACTED_KEYS,
    cols: [
      c('address', 'text'),
      c('account_number', 'text'),
      c('account_name', 'text'),
      c('bank_name', 'text'),
      c('amount_total', 'num'),
      c('amount_net', 'num'),
      c('percent_fee', 'num'),
      c('status', 'text'),
      c('method', 'text'),
      c('tx_hash', 'text'),
      c('tx_hash_record', 'text'),
      c('conversion_id', 'num_arr'),
      c('currency', 'text'),
      c('slip_file', 'text'),
      c('market', 'text'),
      c('mycashback_id', 'text_arr'),
      c('mycashback_voided_at', 'date'),
      c('mycashback_void_reason', 'text'),
      c('parent_withdraw_id', 'text'),
      c('mycashback_companion_amount', 'num'),
      c('rate', 'num'),
      c('idempotency_key', 'text'),
      c('flagged', 'bool'),
      c('flag_reason', 'text'),
      c('admin_flag_reason', 'text'),
      c('flag_source', 'text'),
      c('admin_flag_reason_flagged', 'bool'),
      c('rejection_reason', 'text'),
      c('rejection_code', 'text'),
      c('withdraw_mode', 'text'),
      c('chain', 'text'),
      c('paid_by', 'text'),
      c('paid_at', 'date'),
      c('approved_by', 'text'),
      c('approved_at', 'date'),
      c('created_at', 'date', 'createdAt'),
      c('updated_at', 'date', 'updatedAt'),
      c('version', 'num', '__v'),
    ],
  },
  favoriteOffers: {
    table: 'favorite_offers',
    hasUserIdKind: true,
    extraCol: 'extra',
    hasStoredNullKeys: true,
    includeUserId: true,
    cols: [
      c('offer_id', 'text'),
      c('created_at', 'date', 'createdAt'),
      c('updated_at', 'date', 'updatedAt'),
    ],
  },
  missingOrderClaims: {
    table: 'mission_orders',
    hasUserIdKind: true,
    extraCol: 'extra',
    includeUserId: true,
    cols: [
      c('offer_id', 'text'),
      c('customer_snapshot', 'json'),
      c('offer_snapshot', 'json'),
      c('order_id', 'text'),
      c('purchase_date', 'date'),
      c('order_amount', 'text'),
      c('currency', 'text'),
      c('remarks', 'text'),
      c('evidence_refs', 'text_arr'),
      c('notes', 'json'),
      c('status', 'text'),
      c('amount', 'text'),
      c('offer_name', 'text'),
      c('created_at', 'date', 'createdAt'),
      c('updated_at', 'date', 'updatedAt'),
    ],
  },
  points: {
    table: 'points',
    hasUserIdKind: true,
    extraCol: 'extra',
    hasStoredNullKeys: true,
    hasStoredAbsentKeys: true,
    includeUserId: true,
    cols: [
      c('referral_id', 'text'),
      c('point', 'num'),
      c('conversion_id', 'num'),
      c('type', 'text'),
      c('action', 'text'),
      c('idempotency_key', 'text'),
      c('created_at', 'date', 'createdAt'),
      c('updated_at', 'date', 'updatedAt'),
    ],
  },
  socialRewards: {
    table: 'social_rewards',
    hasUserIdKind: true,
    extraCol: 'extra',
    includeUserId: true,
    cols: [
      c('quest_id', 'text'),
      c('reward_status', 'bool'),
      c('type', 'text'),
      c('action', 'text'),
      c('legacy_payout_key', 'text'),
      c('created_at', 'date', 'createdAt'),
      c('updated_at', 'date', 'updatedAt'),
    ],
  },
  deeplinks: {
    table: 'deeplinks',
    hasUserIdKind: true,
    extraCol: 'extra',
    includeUserId: true,
    cols: [
      c('offer_id', 'num'),
      c('merchant_id', 'num'),
      c('deeplink', 'text'),
      c('click_date', 'date_arr'),
      c('source', 'text'),
      c('destination_url', 'text'),
      c('destination_hash', 'text'),
      c('share', 'json'),
      c('created_at', 'date', 'createdAt'),
      c('updated_at', 'date', 'updatedAt'),
      c('version', 'num', '__v'),
    ],
  },
  affiliateMintReservations: {
    table: 'affiliate_mint_reservations',
    hasUserIdKind: false,
    extraCol: 'extra',
    includeUserId: true,
    cols: [
      c('source', 'text'),
      c('offer_id', 'num'),
      c('merchant_id', 'num'),
      c('destination_hash', 'text'),
      c('destination_url', 'text'),
      c('status', 'text'),
      c('owner_token', 'text'),
      c('attempt_token', 'text'),
      c('lease_expires_at', 'date'),
      c('provider_started_at', 'date'),
      c('provider_succeeded_at', 'date'),
      c('provider_rejected_at', 'date'),
      c('provider_status_code', 'num'),
      c('committed_at', 'date'),
      c('pre_mint_failed_at', 'date'),
      c('failure_code', 'text'),
      c('tracked_deeplink', 'text'),
      c('expires_at', 'date'),
      c('created_at', 'date', 'createdAt'),
      c('updated_at', 'date', 'updatedAt'),
      c('ops_alerted_at', 'date'),
    ],
  },
  offerActivations: {
    table: 'gogosense_activation_events',
    hasUserIdKind: true,
    extraCol: 'extra',
    includeUserId: true,
    cols: [
      c('detection_event_id', 'text'),
      c('merchant_id', 'text'),
      c('offer_id', 'num'),
      c('network_merchant_id', 'num'),
      c('provider_offer_id', 'num'),
      c('provider_merchant_id', 'num'),
      c('catalog_offer_id', 'num'),
      c('catalog_offer_source', 'text'),
      c('catalog_max_cap', 'num'),
      c('catalog_currency', 'text'),
      c('catalog_policy_version', 'num'),
      c('tracking_days', 'num'),
      c('confirm_days', 'num'),
      c('retention_days', 'num'),
      c('source', 'text'),
      c('deeplink', 'text'),
      c('expires_at', 'date'),
      c('created_at', 'date', 'createdAt'),
      c('updated_at', 'date', 'updatedAt'),
      c('version', 'num', '__v'),
    ],
  },
  gototrackSettings: {
    table: 'gogosense_user_settings',
    hasUserIdKind: true,
    extraCol: 'extra',
    hasStoredAbsentKeys: true,
    includeUserId: true,
    cols: [
      c('enabled', 'bool'),
      c('usage_stats_enabled', 'bool'),
      c('notification_listener_enabled', 'bool'),
      c('screenshot_recovery_enabled', 'bool'),
      c('background_prompts_enabled', 'bool'),
      c('created_at', 'date', 'createdAt'),
      c('updated_at', 'date', 'updatedAt'),
      c('version', 'num', '__v'),
    ],
  },
  termsAcceptances: {
    table: 'terms_acceptances',
    hasUserIdKind: true,
    extraCol: 'extra',
    hasStoredNullKeys: true,
    hasStoredAbsentKeys: true,
    includeUserId: true,
    cols: [
      c('version', 'text'),
      c('content_sha256', 'text'),
      c('accepted_at', 'date'),
      c('source', 'text'),
    ],
  },
  termsDecisions: {
    table: 'terms_decisions',
    hasUserIdKind: true,
    extraCol: 'extra',
    hasStoredNullKeys: true,
    hasStoredAbsentKeys: true,
    includeUserId: true,
    cols: [
      c('version', 'text'),
      c('content_sha256', 'text'),
      c('decision', 'text'),
      c('decided_at', 'date'),
      c('source', 'text'),
    ],
  },
  goGoPassMemberships: {
    table: 'memberships',
    hasUserIdKind: false,
    extraCol: 'extra',
    hasStoredNullKeys: true,
    includeUserId: true,
    cols: [
      c('tier_id', 'text'),
      c('tier_assignment_started_at', 'date'),
      c('status', 'text'),
      c('start_date', 'date'),
      c('end_date', 'date'),
      c('cancelled_at', 'date'),
      c('cancellation_reason', 'text'),
      c('source', 'text'),
      c('provider_app_user_id', 'text'),
      c('provider_entitlement_id', 'text'),
      c('provider_product_id', 'text'),
      c('provider_store', 'text'),
      c('provider_management_url', 'text'),
      c('provider_environment', 'text'),
      c('provider_status', 'text'),
      c('will_renew', 'bool'),
      c('original_purchase_at', 'date'),
      c('last_verified_at', 'date'),
      c('provider_observed_at', 'date'),
      c('benefits_terminated_at', 'date'),
      c('provider_entitlement_periods', 'json'),
      c('provider_snapshot_sha256', 'text'),
      c('created_at', 'date', 'createdAt'),
      c('updated_at', 'date', 'updatedAt'),
    ],
  },
  goGoPassEnrollmentPermits: {
    table: 'gogopass_enrollment_permits',
    hasUserIdKind: true,
    extraCol: 'extra_fields',
    includeUserId: true,
    cols: [
      c('slot', 'num'),
      c('status', 'text'),
      c('app_user_id', 'text'),
      c('reserved_until', 'date'),
      c('reservation_attempt_id', 'text'),
      c('activated_at', 'date'),
      c('purchase_started_at', 'date'),
      c('provider_inactive_observations', 'num'),
      c('last_provider_inactive_at', 'date'),
      c('last_provider_status', 'text'),
      c('reconciliation_history', 'json'),
      c('created_at', 'date', 'createdAt'),
      c('updated_at', 'date', 'updatedAt'),
      c('version', 'num', '__v'),
    ],
  },
  spendWallets: {
    table: 'spend_wallets',
    hasUserIdKind: true,
    extraCol: 'extra',
    includeUserId: true,
    cols: [
      c('name', 'text'),
      c('kind', 'text'),
      c('currency', 'text'),
      c('source', 'text'),
      c('import_id', 'text'),
      c('created_at', 'date', 'createdAt'),
      c('updated_at', 'date', 'updatedAt'),
    ],
  },
  spendCategories: {
    table: 'spend_categories',
    hasUserIdKind: true,
    extraCol: 'extra',
    includeUserId: true,
    cols: [
      c('name', 'text'),
      c('type', 'text'),
      c('source', 'text'),
      c('emoji', 'text'),
      c('hue', 'text'),
      c('created_at', 'date', 'createdAt'),
      c('updated_at', 'date', 'updatedAt'),
    ],
  },
  spendTransactions: {
    table: 'spend_txs',
    hasUserIdKind: true,
    extraCol: 'extra',
    includeUserId: true,
    cols: [
      c('wallet_id', 'text'),
      c('category_id', 'text'),
      c('type', 'text'),
      c('amount_minor', 'num'),
      c('occurred_on', 'text'),
      c('note', 'text'),
      c('merchant', 'text'),
      c('external_ref', 'text'),
      c('tags', 'text_arr'),
      c('source', 'text'),
      c('import_id', 'text'),
      c('fingerprint', 'text'),
      c('created_at', 'date', 'createdAt'),
      c('updated_at', 'date', 'updatedAt'),
    ],
  },
  commerceOrders: {
    table: 'commerce_orders',
    hasUserIdKind: false,
    extraCol: 'extra',
    includeUserId: true,
    cols: [
      c('order_number', 'text'),
      c('items', 'json'),
      c('currency', 'text'),
      c('subtotal_amount', 'num'),
      c('total_amount', 'num'),
      c('status', 'text'),
      c('payment_status', 'text'),
      c('payment_provider', 'text'),
      c('checkout_session_id', 'text'),
      c('shipping_address', 'json'),
      c('admin_note', 'text'),
      c('paid_at', 'date'),
      c('fulfilled_at', 'date'),
      c('history', 'json'),
      c('created_at', 'date', 'createdAt'),
      c('updated_at', 'date', 'updatedAt'),
    ],
  },
} satisfies Record<string, TableSpec>;

type TableKey = keyof typeof TABLE_SPECS;

function buildSelectList(spec: TableSpec): PgSqlFragment {
  const parts: PgSqlFragment[] = [pgSql`id`];
  if (spec.includeUserId) parts.push(pgSql`user_id`);
  if (spec.hasUserIdKind) parts.push(pgSql`user_id_kind`);
  if (spec.hasStoredNullKeys) parts.push(pgSql`stored_null_keys`);
  if (spec.hasStoredAbsentKeys) parts.push(pgSql`stored_absent_keys`);
  if (spec.extraCol === 'extra') {
    parts.push(pgSql`extra::text AS extra_text`);
  } else if (spec.extraCol === 'extra_fields') {
    parts.push(pgSql`extra_fields::text AS extra_text`);
  }
  for (const col of spec.cols) {
    if (col.kind === 'date') {
      parts.push(pgUtcSelect(col.col));
    } else if (col.kind === 'date_arr') {
      const colRaw = pgRaw(col.col);
      parts.push(
        pgSql`CASE WHEN ${colRaw} IS NULL THEN NULL ELSE ARRAY(SELECT to_char(el AT TIME ZONE 'UTC', ${pgRaw(UTC_FORMAT)}) FROM unnest(${colRaw}) AS el) END AS ${colRaw}`,
      );
    } else {
      parts.push(pgSql`${pgRaw(col.col)}`);
    }
  }
  return pgJoin(parts, ', ');
}

function decodeRow(
  raw: Record<string, unknown>,
  spec: TableSpec,
): PdpaGatherRow {
  const extra = parseExtraText(raw.extra_text);
  const absents = new Set<string>(
    Array.isArray(raw.stored_absent_keys)
      ? (raw.stored_absent_keys as string[])
      : [],
  );
  if (extra && Array.isArray(extra.__absent_keys)) {
    for (const k of extra.__absent_keys) {
      if (typeof k === 'string') absents.add(k);
    }
  }
  const nulls = new Set<string>(
    Array.isArray(raw.stored_null_keys)
      ? (raw.stored_null_keys as string[])
      : [],
  );
  if (extra && Array.isArray(extra.__null_keys)) {
    for (const k of extra.__null_keys) {
      if (typeof k === 'string') nulls.add(k);
    }
  }

  const redacted = spec.redactedKeys;
  const out: PdpaGatherRow = {};
  defineOwnProp(out, '_id', String(raw.id));

  if (spec.includeUserId && !absents.has('user_id')) {
    if (nulls.has('user_id')) {
      defineOwnProp(out, 'user_id', null);
    } else if (raw.user_id !== null && raw.user_id !== undefined) {
      defineOwnProp(out, 'user_id', String(raw.user_id));
    }
  }

  for (const col of spec.cols) {
    const outKey = col.outKey ?? col.col;
    if (redacted?.has(outKey) || absents.has(outKey)) continue;
    if (nulls.has(outKey)) {
      defineOwnProp(out, outKey, null);
      continue;
    }
    const val = raw[col.col];
    if (val === null || val === undefined) continue;
    switch (col.kind) {
      case 'text':
        defineOwnProp(out, outKey, String(val));
        break;
      case 'num':
        defineOwnProp(out, outKey, Number(val));
        break;
      case 'bool':
        defineOwnProp(out, outKey, Boolean(val));
        break;
      case 'date': {
        const d = parsePgDate(val);
        if (d !== undefined) defineOwnProp(out, outKey, d);
        break;
      }
      case 'date_arr': {
        if (Array.isArray(val)) {
          const dates = val
            .map((entry) => parsePgDate(entry))
            .filter((d): d is Date => d !== undefined);
          defineOwnProp(out, outKey, dates);
        }
        break;
      }
      case 'json':
        defineOwnProp(out, outKey, presentJsonValue(val));
        break;
      case 'text_arr':
        if (Array.isArray(val)) {
          defineOwnProp(
            out,
            outKey,
            val.map((entry) => String(entry)),
          );
        }
        break;
      case 'num_arr':
        if (Array.isArray(val)) {
          defineOwnProp(
            out,
            outKey,
            val.map((entry) => Number(entry)),
          );
        }
        break;
    }
  }

  if (extra) {
    for (const key of Object.keys(extra)) {
      if (
        INTERNAL_EXTRA_KEYS.has(key) ||
        redacted?.has(key) ||
        absents.has(key)
      ) {
        continue;
      }
      defineOwnProp(out, key, presentJsonValue(extra[key]));
    }
  }

  return out;
}

/**
 * Direct-`pg` PostgreSQL adapter for {@link PdpaGatherPort} across all 20
 * member-export tables, preserving ObjectId-vs-text member semantics, own
 * `__proto__` keys, UTC timestamps, and `withdraws` return redaction.
 */
@Injectable()
export class PostgresPdpaGatherAdapter extends PdpaGatherPort {
  private readonly db: PgQueryExecutor;
  private readonly schema: string | undefined;

  constructor(
    @Inject(POSTGRES_POOL) pool: PgConnection,
    @Optional() schema?: string,
  ) {
    super();
    this.db = toPgExecutor(pool);
    this.schema = schema;
  }

  private tableRef(spec: TableSpec) {
    return pgTable(spec.table, this.schema);
  }

  private async listByObjectIdMember(
    key: TableKey,
    userId: string,
  ): Promise<PdpaGatherRow[]> {
    const hex = requireObjectIdHex(userId);
    const spec: TableSpec = TABLE_SPECS[key];
    const table = this.tableRef(spec);
    const cols = buildSelectList(spec);
    const filter = spec.hasUserIdKind
      ? pgSql`user_id = ${hex} AND (user_id_kind IS NULL OR user_id_kind = 'objectid')`
      : pgSql`user_id = ${hex} AND (extra IS NULL OR extra->>'user_id_kind' IS NULL OR extra->>'user_id_kind' = 'objectid')`;
    const rows = await this.db.query<Record<string, unknown>>(pgSql`
      SELECT ${cols}
      FROM ${table}
      WHERE ${filter}
      ORDER BY id COLLATE "C" ASC
    `);
    return rows.map((row) => decodeRow(row, spec));
  }

  private async listByTextMember(
    key: TableKey,
    userId: string,
    extraWhere?: PgSqlFragment,
  ): Promise<PdpaGatherRow[]> {
    const spec: TableSpec = TABLE_SPECS[key];
    const table = this.tableRef(spec);
    const cols = buildSelectList(spec);
    const userFilter = spec.hasUserIdKind
      ? pgSql`user_id = ${userId} AND (user_id_kind IS NULL OR user_id_kind = 'string')`
      : pgSql`user_id = ${userId} AND (extra IS NULL OR extra->>'user_id_kind' IS NULL OR extra->>'user_id_kind' = 'string')`;
    const where = extraWhere
      ? pgSql`${userFilter} AND ${extraWhere}`
      : userFilter;
    const rows = await this.db.query<Record<string, unknown>>(pgSql`
      SELECT ${cols}
      FROM ${table}
      WHERE ${where}
      ORDER BY id COLLATE "C" ASC
    `);
    return rows.map((row) => decodeRow(row, spec));
  }

  async findMember(userId: string): Promise<PdpaGatherRow | null> {
    const hex = requireObjectIdHex(userId);
    const spec = TABLE_SPECS.members;
    const rows = await this.db.query<Record<string, unknown>>(pgSql`
      SELECT ${buildSelectList(spec)}
      FROM ${this.tableRef(spec)}
      WHERE id = ${hex}
        AND (extra IS NULL OR extra->>'id_kind' IS NULL OR extra->>'id_kind' = 'objectid')
      LIMIT 1
    `);
    return rows[0] ? decodeRow(rows[0], spec) : null;
  }

  async listMyCashbacks(ids: readonly string[]): Promise<PdpaGatherRow[]> {
    if (ids.length === 0) return [];
    const hexes = [...new Set(ids.map((id) => requireObjectIdHex(id)))];
    const spec = TABLE_SPECS.myCashbacks;
    const rows = await this.db.query<Record<string, unknown>>(pgSql`
      SELECT ${buildSelectList(spec)}
      FROM ${this.tableRef(spec)}
      WHERE id = ANY(${hexes}::text[])
        AND (extra IS NULL OR extra->>'id_kind' IS NULL OR extra->>'id_kind' = 'objectid')
      ORDER BY id COLLATE "C" ASC
    `);
    return rows.map((row) => decodeRow(row, spec));
  }

  async listWithdrawMethods(userId: string): Promise<PdpaGatherRow[]> {
    return this.listByObjectIdMember('withdrawMethods', userId);
  }

  async listWithdrawals(userId: string): Promise<PdpaGatherRow[]> {
    return this.listByObjectIdMember('withdrawals', userId);
  }

  async listFavoriteOffers(userId: string): Promise<PdpaGatherRow[]> {
    return this.listByObjectIdMember('favoriteOffers', userId);
  }

  async listMissingOrderClaims(userId: string): Promise<PdpaGatherRow[]> {
    return this.listByObjectIdMember('missingOrderClaims', userId);
  }

  async listPoints(userId: string): Promise<PdpaGatherRow[]> {
    return this.listByObjectIdMember('points', userId);
  }

  async listSocialRewards(userId: string): Promise<PdpaGatherRow[]> {
    return this.listByObjectIdMember('socialRewards', userId);
  }

  async listDeeplinks(userId: string): Promise<PdpaGatherRow[]> {
    return this.listByObjectIdMember('deeplinks', userId);
  }

  async listAffiliateMintReservations(
    userId: string,
  ): Promise<PdpaGatherRow[]> {
    return this.listByObjectIdMember('affiliateMintReservations', userId);
  }

  async listManualOfferActivations(userId: string): Promise<PdpaGatherRow[]> {
    return this.listByTextMember(
      'offerActivations',
      userId,
      pgSql`source = ${MANUAL_OFFER_ACTIVATION_SOURCE}`,
    );
  }

  async findGototrackSettings(userId: string): Promise<PdpaGatherRow | null> {
    const rows = await this.listByTextMember('gototrackSettings', userId);
    return rows[0] ?? null;
  }

  async listTermsAcceptances(userId: string): Promise<PdpaGatherRow[]> {
    return this.listByObjectIdMember('termsAcceptances', userId);
  }

  async listTermsDecisions(userId: string): Promise<PdpaGatherRow[]> {
    return this.listByObjectIdMember('termsDecisions', userId);
  }

  async findGoGoPassMembership(userId: string): Promise<PdpaGatherRow | null> {
    const rows = await this.listByObjectIdMember('goGoPassMemberships', userId);
    return rows[0] ?? null;
  }

  async findGoGoPassEnrollmentPermit(
    userId: string,
  ): Promise<PdpaGatherRow | null> {
    const rows = await this.listByObjectIdMember(
      'goGoPassEnrollmentPermits',
      userId,
    );
    return rows[0] ?? null;
  }

  async listSpendWallets(userId: string): Promise<PdpaGatherRow[]> {
    return this.listByObjectIdMember('spendWallets', userId);
  }

  async listSpendCategories(userId: string): Promise<PdpaGatherRow[]> {
    return this.listByObjectIdMember('spendCategories', userId);
  }

  async listSpendTransactions(userId: string): Promise<PdpaGatherRow[]> {
    return this.listByObjectIdMember('spendTransactions', userId);
  }

  async listCommerceOrders(userId: string): Promise<PdpaGatherRow[]> {
    return this.listByTextMember('commerceOrders', userId);
  }
}
