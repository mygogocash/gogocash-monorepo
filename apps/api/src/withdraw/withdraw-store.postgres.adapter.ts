import { createHash } from 'node:crypto';

import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import {
  ADMIN_V2_REWARD_KEY_OTHER_MEMBER_MESSAGE,
  ADMIN_V2_REWARD_KEY_RELEASED_MESSAGE,
} from '@gogocash/contracts';

import type { AdminActor } from 'src/admin/activity/admin-activity.actor';
import type { AppendActivityInput } from 'src/admin/activity/admin-activity.service';
import { assertRewardWithinCap } from 'src/admin/rewards/reward-cap';
import {
  assertRewardKeyOpen,
  rewardKeyRefusalCode,
  rewardKeyText,
} from 'src/admin/rewards/reward-key-release';
import {
  compensationNotForOrderOffRefusal,
  readCompensationNotForOrder,
  sendsNotForOrderMark,
} from 'src/admin/rewards/compensation-order';
const WITHDRAW_METHOD_PATCH_COLUMNS = new Map<string, string>([
  ['account_no', 'account_no'],
  ['account_name', 'account_name'],
  ['bank_name', 'bank_name'],
  ['bank_code', 'bank_code'],
  ['is_default', 'is_default'],
  ['needs_update_at', 'needs_update_at'],
  ['needs_update_reason', 'needs_update_reason'],
]);

function escapePgLikeLiteral(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}

function isCompensationRewardKind(value: unknown): boolean {
  return (
    typeof value === 'string' && value.trim().toLowerCase() === 'compensation'
  );
}
import type { RewardKind } from 'src/admin/rewards/reward-record';
import { assertNotOwnMemberCredit } from 'src/admin/two-person-approval';
import {
  closedAccountCreditRefusal,
  disabledAccountCreditRefusal,
  frozenWalletCreditRefusal,
  isAccountClosed,
  isAccountDisabled,
  isWalletFrozen,
} from 'src/admin/wallets/frozen-wallet-refusal';
import { walletAdjustmentEffectHash } from 'src/admin/wallets/wallet-adjustment-command';
import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import {
  isPgUniqueViolation,
  pgDirectDuplicateIn,
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgQueryExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import {
  postgresDuplicateIn,
  postgresExecutorOf,
  PostgresTransactionAdapter,
} from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { isConfirmedConversion } from 'src/common/confirmed-conversion';
import type { LegacyRewardManifest } from 'src/tasks/legacy-reward-manifest';
import { RequestCreateConversionReward } from 'src/user/dto/create-conversion-reward.dto';
import { mergedAccountRefusal } from 'src/user/merged-account-lock';
import { questPayoutDueAt } from 'src/point/quest-payout-schedule';

import {
  ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY,
  closurePayoutKeyPrefixBounds,
} from './account-closure-payout';
import {
  ACCOUNT_CLOSURE_PAYOUT_CANCEL_ACTOR_ID,
  ACCOUNT_CLOSURE_PAYOUT_CANCELLED_REASON,
  isStrictUnsentClosureStatus,
  selectClosurePayoutForCancel,
  type AccountClosurePayoutCancelOutcome,
  type AccountClosurePayoutCancelSource,
} from './account-closure-payout-cancel';
import { PostgresAccountClosurePayoutAdapter } from './account-closure-payout.postgres.adapter';
import { assertWithdrawalsEnabledForJob } from './withdraw-gate';
import { isHeldOrderExclusionEnabled } from './held-order-withdrawable';
import {
  payoutRecordFromConversion,
  payoutRecordFromWalletAdjustment,
} from './payout-record';
import type { ConversionDocument } from './schemas/conversion.schema';
import type { FeeRate } from './schemas/feeRate.schema';
import type { WithdrawFeeCouponDocument } from './schemas/withdraw-fee-coupon.schema';
import type { WithdrawDocument } from './schemas/withdraw.schema';
import { WithdrawBlockedError } from './withdraw-analytics';
import {
  isSelfVoidedWithdraw,
  selfVoidedWithdrawConflict,
  type DualPayoutCompanionRow,
} from './withdraw-dual-payout';
import { payoutCorrectionSatisfiedBy } from './payout-detail-correction';
import {
  isSamePayoutAccount,
  isUnfixedReturnedParent,
  payoutAccountKey,
  planSavedMethodCorrection,
  withdrawRowAccount,
  writtenAccountNumber,
  type PayoutAccountRef,
} from './withdraw-returned';
import { withdrawSlaPauseFields } from './withdraw-sla-clock';
import {
  AWAITING_PAYOUT_DETAILS,
  canonicalWithdrawStatus,
  isReleasedWithdrawStatus,
  isReservedWithdrawStatus,
  WITHDRAW_RELEASED_STATUSES,
  WITHDRAW_RESERVED_STATUSES,
  WITHDRAW_RETURNED,
  WITHDRAW_SETTLED_STATUSES,
} from './withdraw-status';
import {
  assertLegacyRankPayoutWinnerMatch,
  assertRewardCommandWinner,
  type WithdrawCommandSelector,
  WithdrawStorePort,
  withdrawMethodDuplicateConflict,
} from './withdraw-store.port';
import {
  asPgInputIso,
  buildLedgerConversionProjection,
  mapPgConversionBase,
  mapPgFeeCouponRow,
  mapPgFeeRateRow,
  mapPgLegacyManifestRow,
  mapPgMembershipRow,
  mapPgOfferRow,
  mapPgQuestRow,
  mapPgUserRow,
  mapPgWalletAdjustmentRow,
  mapPgWithdrawMethodRow,
  mapPgWithdrawRow,
  sanitizeJsonbValue,
  serializeExactDecimal,
  toPgHexId,
  UTC_ISO_FMT,
  type ConversionSqlRow,
  type FeeRateSqlRow,
  type LegacyManifestSqlRow,
  type MembershipSqlRow,
  type OfferSqlRow,
  type QuestSqlRow,
  type UserSqlRow,
  type WalletAdjustmentSqlRow,
  type WithdrawFeeCouponSqlRow,
  type WithdrawMethodSqlRow,
  type WithdrawSqlRow,
} from './withdraw-store-pg.codec';

const COMPENSATION_FROM_MEMBER_WALLET_MESSAGE =
  "Compensation must name its order. Give it from the member's page with Add extra cashback, type Compensation. Nothing was credited.";

const WITHDRAW_SELECT_COLS = pgSql`
  id, id_kind, id_raw, address, account_number, account_name, bank_name,
  amount_total::text, amount_total_raw,
  amount_net::text, amount_net_kind, amount_net_raw,
  percent_fee::text, percent_fee_raw,
  status, status_kind, status_raw,
  method, tx_hash, tx_hash_record,
  user_id, user_id_kind, user_id_raw,
  conversion_id, currency, currency_kind, currency_raw,
  slip_file, market, market_is_null, mycashback_id,
  to_char(mycashback_voided_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS mycashback_voided_at_utc,
  mycashback_void_reason,
  parent_withdraw_id, parent_withdraw_id_kind, parent_withdraw_id_raw,
  mycashback_companion_amount::text, rate::text,
  idempotency_key, idempotency_effect_hash,
  chain_record_state, chain_record_chain_id,
  to_char(chain_record_lease_until AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS chain_record_lease_until_utc,
  chain_record_lease_owner,
  to_char(chain_record_confirmed_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS chain_record_confirmed_at_utc,
  chain_record_broadcast_hash,
  to_char(chain_record_broadcast_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS chain_record_broadcast_at_utc,
  chain_record_attempts,
  flagged, flagged_kind, flagged_raw,
  flag_reason, flag_reason_kind, flag_reason_raw,
  admin_flag_reason,
  flag_source, flag_source_kind, flag_source_raw,
  admin_flag_reason_flagged,
  rejection_reason,
  payout_correction_fields, payout_correction_note,
  to_char(payout_correction_requested_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS payout_correction_requested_at_utc,
  payout_correction_requested_by,
  to_char(payout_correction_expires_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS payout_correction_expires_at_utc,
  to_char(payout_correction_noticed_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS payout_correction_noticed_at_utc,
  to_char(payout_correction_reminded_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS payout_correction_reminded_at_utc,
  rejection_code,
  to_char(payout_correction_corrected_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS payout_correction_corrected_at_utc,
  payout_correction_previous_account_number,
  payout_correction_previous_account_name,
  payout_correction_previous_bank_name,
  withdraw_mode, chain,
  to_char(authorization_expires_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS authorization_expires_at_utc,
  authorization_state, authorization_request_hash, authorization_signature,
  authorization_amount_atomic, authorization_conversion_hash,
  authorization_chain_id, authorization_contract, authorization_slot_active,
  paid_by,
  to_char(paid_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS paid_at_utc,
  approved_by,
  to_char(approved_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS approved_at_utc,
  withdraw_fee_base::text, withdraw_fee_discount::text, withdraw_fee_final::text,
  gogopass_fee_waiver::text,
  to_char(gogopass_benefit_period_start AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS gogopass_benefit_period_start_utc,
  to_char(gogopass_benefit_period_end AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS gogopass_benefit_period_end_utc,
  gogopass_benefit_slot,
  coupon_id, coupon_code, account_closure_payout,
  to_char(returned_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS returned_at_utc,
  returned_by, return_reason, return_evidence_file,
  to_char(return_fixed_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS return_fixed_at_utc,
  to_char(sla_paused_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS sla_paused_at_utc,
  sla_paused_bank_days,
  payout_address_differs_from_signin_wallet,
  payout_wallet_step_up_method,
  to_char(payout_wallet_cooldown_ends_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS payout_wallet_cooldown_ends_at_utc,
  to_char(created_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS created_at_utc,
  to_char(updated_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS updated_at_utc,
  updated_at_kind, updated_at_raw,
  stored_absent_keys, stored_null_keys, extra
`;

const CONVERSION_SELECT_COLS = pgSql`
  id, id_kind, conversion_id::text, conversion_id_kind, conversion_id_raw,
  provider_conversion_id, provider_account,
  offer_id::text, offer_id_raw,
  catalog_offer_id::text, catalog_offer_source, catalog_max_cap::text,
  catalog_currency, catalog_policy_version,
  offer_name, merchant_id::text, source, source_kind,
  aff_sub1, aff_sub2, aff_sub3, aff_sub4, aff_sub5,
  adv_sub1, adv_sub2, adv_sub3, adv_sub4, adv_sub5,
  user_id, user_id_kind, user_id_raw, merged_from_user_id, attribution_source,
  conversion_status, conversion_status_raw,
  partner_status,
  to_char(partner_paid_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS partner_paid_at_utc,
  to_char(partner_approved_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS partner_approved_at_utc,
  to_char(partner_reversal_open_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS partner_reversal_open_at_utc,
  to_char(datetime_conversion AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS datetime_conversion_utc,
  datetime_conversion_kind, datetime_conversion_raw,
  upsize_window_matched, upsize_window_matched_is_null,
  upsize_max_cap_snapshot::text,
  to_char(upsize_snapshot_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS upsize_snapshot_at_utc,
  terms_fee_percent::text, terms_fee_percent_is_null, terms_max_cap::text,
  locked_cashback::text,
  affiliate_remarks, rejection_reason_type, currency, original_currency,
  sale_amount::text, payout::text, payout_kind, payout_raw,
  base_payout::text, bonus_payout::text, raw, add_point,
  flagged, flagged_kind, flagged_raw, flag_reason, flag_source, hold_release,
  quest_synthetic_reward,
  reward_idempotency_key, reward_idempotency_effect_hash, reward_idempotency_actor_id,
  quest_payout_key, lifecycle_transition_version,
  to_char(created_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS created_at_utc,
  to_char(updated_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS updated_at_utc,
  stored_absent_keys, stored_null_keys, extra
`;

const WITHDRAW_RELEASED_LOWER = WITHDRAW_RELEASED_STATUSES.map((s) =>
  s.toLowerCase(),
);

function duplicateInTx(tx: TransactionToken, err: unknown): DuplicateKeyError {
  return postgresDuplicateIn(tx, err) ?? pgDirectDuplicateIn(tx, err);
}

@Injectable()
export class PostgresWithdrawStoreAdapter extends WithdrawStorePort {
  private readonly db: PgQueryExecutor;
  private readonly txAdapter: PostgresTransactionAdapter;
  private readonly closureAdapter: PostgresAccountClosurePayoutAdapter;
  private readonly feeRatesTable: PgRawSql;
  private readonly usersTable: PgRawSql;
  private readonly userMcbLinksTable: PgRawSql;
  private readonly userMyCashbacksTable: PgRawSql;
  private readonly membershipsTable: PgRawSql;
  private readonly gogopassRedemptionsTable: PgRawSql;
  private readonly feeCouponsTable: PgRawSql;
  private readonly couponRedemptionsTable: PgRawSql;
  private readonly withdrawsTable: PgRawSql;
  private readonly walletAdjustmentsTable: PgRawSql;
  private readonly withdrawMethodsTable: PgRawSql;
  private readonly conversionsTable: PgRawSql;
  private readonly offersTable: PgRawSql;
  private readonly questsTable: PgRawSql;
  private readonly legacyManifestsTable: PgRawSql;
  private readonly payoutRecordsTable: PgRawSql;
  private readonly rewardKeyRefusalsTable: PgRawSql;
  private readonly rewardKeyReleasesTable: PgRawSql;
  private readonly adminActivityTable: PgRawSql;

  constructor(pool: Pool, schemaName?: string) {
    super();
    this.db = toPgExecutor(pool);
    this.txAdapter = new PostgresTransactionAdapter(pool);
    this.closureAdapter = new PostgresAccountClosurePayoutAdapter(
      pool,
      schemaName,
    );
    this.feeRatesTable = pgTable('fee_rates', schemaName);
    this.usersTable = pgTable('users', schemaName);
    this.userMcbLinksTable = pgTable('user_mycashback_links', schemaName);
    this.userMyCashbacksTable = pgTable('user_mycashbacks', schemaName);
    this.membershipsTable = pgTable('memberships', schemaName);
    this.gogopassRedemptionsTable = pgTable(
      'gogopass_benefit_redemptions',
      schemaName,
    );
    this.feeCouponsTable = pgTable('withdraw_fee_coupons', schemaName);
    this.couponRedemptionsTable = pgTable(
      'withdraw_fee_coupon_redemptions',
      schemaName,
    );
    this.withdrawsTable = pgTable('withdraws', schemaName);
    this.walletAdjustmentsTable = pgTable('wallet_adjustments', schemaName);
    this.withdrawMethodsTable = pgTable('withdraw_methods', schemaName);
    this.conversionsTable = pgTable('conversions', schemaName);
    this.offersTable = pgTable('offers', schemaName);
    this.questsTable = pgTable('quests', schemaName);
    this.legacyManifestsTable = pgTable('legacy_reward_manifests', schemaName);
    this.payoutRecordsTable = pgTable('payout_records', schemaName);
    this.rewardKeyRefusalsTable = pgTable('reward_key_refusals', schemaName);
    this.rewardKeyReleasesTable = pgTable('reward_key_releases', schemaName);
    this.adminActivityTable = pgTable('admin_activity_events', schemaName);
  }

  private exec(tx?: unknown): PgQueryExecutor {
    return tx ? postgresExecutorOf(tx as TransactionToken) : this.db;
  }

  async findFeeRate(): Promise<FeeRate | null> {
    const row = await this.db.queryOne<FeeRateSqlRow>(
      pgSql`SELECT
              id, system::text, system_stored, system_kind, system_raw,
              store::text, store_kind, store_raw,
              minimum_withdraw::text, minimum_withdraw_kind, minimum_withdraw_raw,
              minimum_withdraw_thb::text, minimum_withdraw_thb_kind, minimum_withdraw_thb_raw,
              minimum_withdraw_usd::text, minimum_withdraw_usd_kind, minimum_withdraw_usd_raw,
              fee_withdraw_thb::text, fee_withdraw_thb_kind, fee_withdraw_thb_raw,
              fee_withdraw_usd::text, fee_withdraw_usd_kind, fee_withdraw_usd_raw,
              max_cap::text, max_cap_stored, max_cap_kind, max_cap_raw,
              withdraw_regions, global_max_cap_mode,
              global_max_cap_percent::text, global_max_cap_percent_kind, global_max_cap_percent_raw,
              global_max_cap_amount::text, global_max_cap_amount_kind, global_max_cap_amount_raw,
              global_max_cap_currency,
              global_withdraw_fee::text, global_withdraw_fee_kind, global_withdraw_fee_raw,
              global_minimum_withdraw::text, global_minimum_withdraw_kind, global_minimum_withdraw_raw,
              global_withdraw_currency,
              withdraw_processing_days_min, withdraw_processing_days_max,
              referral_bonus_percent::text, referral_bonus_percent_stored, referral_bonus_percent_kind, referral_bonus_percent_raw,
              to_char(created_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS created_at_utc,
              to_char(updated_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS updated_at_utc,
              extra
            FROM ${this.feeRatesTable}
            ORDER BY row_id ASC
            LIMIT 1`,
    );
    return row ? mapPgFeeRateRow(row) : null;
  }

  private async loadUserRow(
    userId: string,
    tx?: unknown,
  ): Promise<Record<string, unknown> | null> {
    const hex = toPgHexId(userId);
    if (!hex) return null;
    const db = this.exec(tx);
    const row = await db.queryOne<UserSqlRow>(
      pgSql`SELECT
              id, id_firebase, address, email, username, username_kind, username_raw,
              country, market, mobile, wallet_frozen, disabled, disabled_kind, disabled_text,
              credit_score::text, merged_into_user_id, merged_into_user_id_raw,
              merged_account_ids,
              to_char(deletion_requested_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS deletion_requested_at_utc,
              to_char(deletion_scheduled_for AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS deletion_scheduled_for_utc,
              to_char(anonymized_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS anonymized_at_utc,
              to_char(sessions_revoked_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS sessions_revoked_at_utc,
              to_char(created_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS created_at_utc,
              to_char(updated_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS updated_at_utc,
              anonymized_at_raw, withdraw_lock_seq, stored_null_keys, extra
            FROM ${this.usersTable}
            WHERE id = ${hex}
            LIMIT 1`,
    );
    if (!row) return null;
    const links = await db.query<{ mycashback_id: string }>(
      pgSql`SELECT mycashback_id
            FROM ${this.userMcbLinksTable}
            WHERE user_id = ${hex}
            ORDER BY array_index ASC`,
    );
    return mapPgUserRow(
      row,
      links.map((l) => l.mycashback_id),
    );
  }

  async findUserById(
    userId: string,
    _projection?: 'market' | 'requester' | 'full' | 'byId',
  ): Promise<Record<string, unknown> | null> {
    return this.loadUserRow(userId);
  }

  async findUserMyCashbackById(id: string): Promise<{
    _id?: Types.ObjectId;
    email?: string;
    phoneNumber?: string;
    firstName?: string;
    lastName?: string;
  } | null> {
    const hex = toPgHexId(id);
    if (!hex) return null;
    const row = await this.db.queryOne<{
      id: string;
      email: string | null;
      phone_number: string | null;
      first_name: string | null;
      last_name: string | null;
    }>(
      pgSql`SELECT id, email, phone_number, first_name, last_name
            FROM ${this.userMyCashbacksTable}
            WHERE id = ${hex}
            LIMIT 1`,
    );
    if (!row) return null;
    return {
      _id: new Types.ObjectId(row.id),
      ...(row.email !== null ? { email: row.email } : {}),
      ...(row.phone_number !== null ? { phoneNumber: row.phone_number } : {}),
      ...(row.first_name !== null ? { firstName: row.first_name } : {}),
      ...(row.last_name !== null ? { lastName: row.last_name } : {}),
    };
  }

  async refuseIfMemberMerged(userId: string, tx?: unknown): Promise<void> {
    const user = await this.loadUserRow(userId, tx);
    if (
      user &&
      user.merged_into_user_id !== undefined &&
      user.merged_into_user_id !== null
    ) {
      throw mergedAccountRefusal();
    }
  }

  async findQualifyingGoGoPassMembership(
    userId: string,
    now: Date,
    filter: Record<string, unknown>,
    tx?: unknown,
  ): Promise<Record<string, unknown> | null> {
    if ('_id' in filter) return null;
    const hex = toPgHexId(userId);
    if (!hex) return null;
    const nowIso = now.toISOString();
    const productIds = Array.isArray(
      (filter.provider_product_id as { $in?: unknown[] } | undefined)?.$in,
    )
      ? ((filter.provider_product_id as { $in: string[] }).$in ?? [])
      : [];
    const lastVerifiedGte = (
      filter.last_verified_at as { $gte?: Date } | undefined
    )?.$gte;
    const rows = await this.exec(tx).query<MembershipSqlRow>(
      pgSql`SELECT
              id, user_id, tier_id, status,
              to_char(start_date AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS start_date_utc,
              to_char(end_date AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS end_date_utc,
              end_date_text, source,
              provider_entitlement_id, provider_product_id, provider_environment,
              provider_status, will_renew,
              to_char(original_purchase_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS original_purchase_at_utc,
              to_char(last_verified_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS last_verified_at_utc,
              to_char(benefits_terminated_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS benefits_terminated_at_utc,
              to_char(cancelled_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS cancelled_at_utc,
              cancelled_at_text,
              to_char(created_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS created_at_utc,
              to_char(updated_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS updated_at_utc,
              stored_null_keys, extra
            FROM ${this.membershipsTable}
            WHERE user_id = ${hex}
              AND status = ${String(filter.status ?? 'active')}
              AND source = ${String(filter.source ?? 'revenuecat')}
              AND tier_id = ${String(filter.tier_id ?? '')}
              AND provider_entitlement_id = ${String(filter.provider_entitlement_id ?? '')}
              AND provider_environment = ${String(filter.provider_environment ?? '')}
              AND provider_product_id = ANY(${productIds}::text[])
              AND start_date <= ${nowIso}::timestamptz
              AND end_date > ${nowIso}::timestamptz
              ${lastVerifiedGte ? pgSql`AND last_verified_at >= ${lastVerifiedGte.toISOString()}::timestamptz` : pgSql``}
            ORDER BY id COLLATE "C" ASC
            LIMIT 1`,
    );
    return rows.length > 0 ? mapPgMembershipRow(rows[0]) : null;
  }

  async findGoGoPassBenefitRedemptionSlots(
    userId: string,
    benefitKey: string,
    periodStart: Date,
    tx?: unknown,
  ): Promise<number[]> {
    const hex = toPgHexId(userId);
    if (!hex) return [];
    const rows = await this.exec(tx).query<{ slot: number }>(
      pgSql`SELECT slot
            FROM ${this.gogopassRedemptionsTable}
            WHERE user_id = ${hex}
              AND benefit_key = ${benefitKey}
              AND period_start = ${periodStart.toISOString()}::timestamptz`,
    );
    return rows.map((r) => r.slot);
  }

  async findWithdrawFeeCouponByCode(
    code: string,
    tx?: unknown,
  ): Promise<WithdrawFeeCouponDocument | null> {
    const row = await this.exec(tx).queryOne<WithdrawFeeCouponSqlRow>(
      pgSql`SELECT
              id, code, name, description, discount_mode,
              discount_value::text, currency,
              to_char(start_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS start_at_utc,
              to_char(end_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS end_at_utc,
              disabled, quantity, quantity_used, unlimited_quantity,
              usage_per_user, applies_to, min_withdraw_amount::text, extra
            FROM ${this.feeCouponsTable}
            WHERE code = ${code}
            LIMIT 1`,
    );
    return row ? mapPgFeeCouponRow(row) : null;
  }

  async countWithdrawFeeCouponRedemptions(
    couponId: Types.ObjectId | string,
    userId: string,
    tx?: unknown,
  ): Promise<number> {
    const cHex =
      couponId instanceof Types.ObjectId
        ? couponId.toHexString()
        : new Types.ObjectId(String(couponId)).toHexString();
    const uHex = new Types.ObjectId(userId).toHexString();
    const row = await this.exec(tx).queryOne<{ total: string }>(
      pgSql`SELECT COUNT(*)::text AS total
            FROM ${this.couponRedemptionsTable}
            WHERE coupon_id = ${cHex}
              AND user_id = ${uHex}`,
    );
    return Number(row?.total ?? 0);
  }

  async consumeWithdrawFeeCoupon(
    couponId: Types.ObjectId | string,
    unlimitedQuantity: boolean,
    tx: unknown,
  ): Promise<boolean> {
    const cHex = toPgHexId(couponId);
    if (!cHex) return false;
    const nowIso = new Date().toISOString();
    const row = await this.exec(tx).queryOne<{ id: string }>(
      pgSql`UPDATE ${this.feeCouponsTable}
            SET quantity_used = quantity_used + 1,
                updated_at = ${nowIso}::timestamptz
            WHERE id = ${cHex}
              AND COALESCE(disabled, false) = false
              ${unlimitedQuantity ? pgSql`` : pgSql`AND quantity_used < COALESCE(quantity, 0)`}
            RETURNING id`,
    );
    return row !== null;
  }

  async createWithdrawFeeCouponRedemption(
    doc: Record<string, unknown>,
    tx: unknown,
  ): Promise<void> {
    const id = toPgHexId(doc._id) ?? new Types.ObjectId().toHexString();
    const couponId = toPgHexId(doc.coupon_id);
    const userId = toPgHexId(doc.user_id);
    const withdrawId = toPgHexId(doc.withdraw_id);
    if (!couponId || !userId || !withdrawId) {
      throw new BadRequestException('Invalid redemption identifier.');
    }
    const nowIso = new Date().toISOString();
    try {
      await this.exec(tx).execute(
        pgSql`INSERT INTO ${this.couponRedemptionsTable} (
                id, coupon_id, user_id, withdraw_id, code_snapshot,
                base_fee, discount_amount, final_fee, created_at, updated_at
              ) VALUES (
                ${id}, ${couponId}, ${userId}, ${withdrawId},
                ${String(doc.code_snapshot ?? '')},
                ${serializeExactDecimal(doc.base_fee) ?? '0'}::numeric,
                ${serializeExactDecimal(doc.discount_amount) ?? '0'}::numeric,
                ${serializeExactDecimal(doc.final_fee) ?? '0'}::numeric,
                ${nowIso}::timestamptz,
                ${nowIso}::timestamptz
              )`,
      );
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        throw duplicateInTx(tx as TransactionToken, err);
      }
      throw err;
    }
  }

  async createGoGoPassBenefitRedemption(
    doc: Record<string, unknown>,
    tx: unknown,
  ): Promise<void> {
    const id = toPgHexId(doc._id) ?? new Types.ObjectId().toHexString();
    const userId = toPgHexId(doc.user_id);
    const membershipId = toPgHexId(doc.membership_id);
    const withdrawId = toPgHexId(doc.withdraw_id);
    if (!userId || !membershipId || !withdrawId) {
      throw new BadRequestException('Invalid GoGoPass redemption identifier.');
    }
    const nowIso = new Date().toISOString();
    try {
      await this.exec(tx).execute(
        pgSql`INSERT INTO ${this.gogopassRedemptionsTable} (
                id, user_id, membership_id, withdraw_id, benefit_key,
                period_start, period_end, slot, base_fee, discount_amount,
                final_fee, policy_version, created_at, updated_at
              ) VALUES (
                ${id}, ${userId}, ${membershipId}, ${withdrawId},
                ${String(doc.benefit_key ?? '')},
                ${asPgInputIso(doc.period_start)}::timestamptz,
                ${asPgInputIso(doc.period_end)}::timestamptz,
                ${Number(doc.slot)},
                ${serializeExactDecimal(doc.base_fee) ?? '0'}::numeric,
                ${serializeExactDecimal(doc.discount_amount) ?? '0'}::numeric,
                ${serializeExactDecimal(doc.final_fee) ?? '0'}::numeric,
                ${String(doc.policy_version ?? '1')},
                ${nowIso}::timestamptz,
                ${nowIso}::timestamptz
              )`,
      );
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        throw duplicateInTx(tx as TransactionToken, err);
      }
      throw err;
    }
  }

  async runSerializedWithdraw<T>(
    userId: string,
    work: (tx: unknown, lockedUser: Record<string, unknown>) => Promise<T>,
  ): Promise<T> {
    const hex = toPgHexId(userId);
    if (!hex) {
      throw new UnauthorizedException({ message: 'User not found' });
    }
    for (let dupAttempt = 0; ; dupAttempt += 1) {
      try {
        return await this.txAdapter.run(async (tx) => {
          const exec = postgresExecutorOf(tx);
          const nowIso = new Date().toISOString();
          const updated = await exec.queryOne<{ id: string }>(
            pgSql`UPDATE ${this.usersTable}
                  SET withdraw_lock_seq = COALESCE(withdraw_lock_seq, 0) + 1,
                      updated_at = ${nowIso}::timestamptz,
                      stored_null_keys = array_remove(
                        array_remove(
                          array_remove(stored_null_keys, 'withdraw_lock_seq'),
                          'updatedAt'
                        ),
                        'updated_at'
                      )
                  WHERE id = ${hex}
                    AND COALESCE(wallet_frozen, false) = false
                    AND merged_into_user_id IS NULL
                    AND COALESCE(jsonb_typeof(merged_into_user_id_raw), 'null') = 'null'
                  RETURNING id`,
          );
          if (!updated) {
            await this.refuseIfMemberMerged(hex, tx);
            const existing = await this.loadUserRow(hex, tx);
            if (existing) {
              throw new WithdrawBlockedError(
                'wallet_frozen',
                undefined,
                'Your wallet is frozen. Contact support before withdrawing.',
                403,
              );
            }
            throw new UnauthorizedException({ message: 'User not found' });
          }
          const lockedUser = await this.loadUserRow(hex, tx);
          if (!lockedUser) {
            throw new UnauthorizedException({ message: 'User not found' });
          }
          return work(tx, lockedUser);
        });
      } catch (err) {
        const constraint =
          err instanceof DuplicateKeyError &&
          err.cause &&
          typeof err.cause === 'object'
            ? (err.cause as { constraint?: unknown }).constraint
            : undefined;
        if (
          dupAttempt < 1 &&
          (constraint === 'uniq_gogopass_monthly_benefit_slot' ||
            constraint === 'uniq_withdraw_user_idempotency_key')
        ) {
          continue;
        }
        throw err;
      }
    }
  }

  async isClosureDeletionStillPending(
    userId: string,
    tx: unknown,
  ): Promise<boolean> {
    const hex = toPgHexId(userId);
    if (!hex) return false;
    const row = await this.exec(tx).queryOne<{ pending: boolean }>(
      pgSql`SELECT (deletion_requested_at IS NOT NULL) AS pending
            FROM ${this.usersTable}
            WHERE id = ${hex}
            LIMIT 1`,
    );
    return row?.pending === true;
  }

  async hasBlockingAccountClosurePayout(
    userId: string,
    baseKey: string,
    tx: unknown,
  ): Promise<boolean> {
    const hex = toPgHexId(userId);
    if (!hex) {
      throw new Error(
        `Invalid userId for hasBlockingAccountClosurePayout: ${String(userId)}`,
      );
    }
    const { lower, upper } = closurePayoutKeyPrefixBounds(baseKey);
    const rows = await this.exec(tx).query<{
      id: string;
      status: string;
      status_kind: string | null;
      status_raw: unknown;
      stored_absent_keys: string[] | null;
    }>(
      pgSql`SELECT
              id,
              status,
              status_kind,
              status_raw,
              stored_absent_keys
            FROM ${this.withdrawsTable}
            WHERE user_id = ${hex}
              AND COALESCE(user_id_kind, 'objectid') = 'objectid'
              AND idempotency_key > ''
              AND (
                idempotency_key = ${baseKey}
                OR (
                  idempotency_key COLLATE "C" >= ${lower}
                  AND idempotency_key COLLATE "C" < ${upper}
                )
              )`,
    );
    const decodeStatus = (row: {
      status: string;
      status_kind: string | null;
      status_raw: unknown;
      stored_absent_keys: string[] | null;
    }) => {
      const absent = new Set(row.stored_absent_keys ?? []);
      return absent.has('status')
        ? undefined
        : row.status_kind === 'raw'
          ? row.status_raw
          : row.status;
    };
    // No limit on released attempts (#3113 founder decision 1C,
    // https://github.com/mygogocash/gogocash-monorepo/issues/3113#issuecomment-7620313302):
    // only a live or settled closure payout, or a live companion half, blocks.
    if (rows.some((row) => !isReleasedWithdrawStatus(decodeStatus(row)))) {
      return true;
    }
    if (rows.length === 0) return false;
    const parentIds = rows.map((row) => row.id);
    const companions = await this.exec(tx).query<{
      status: string;
      status_kind: string | null;
      status_raw: unknown;
      stored_absent_keys: string[] | null;
    }>(
      pgSql`SELECT
              status,
              status_kind,
              status_raw,
              stored_absent_keys
            FROM ${this.withdrawsTable}
            WHERE user_id = ${hex}
              AND COALESCE(user_id_kind, 'objectid') = 'objectid'
              AND parent_withdraw_id = ANY(${parentIds}::text[])
              AND COALESCE(parent_withdraw_id_kind, 'objectid') = 'objectid'
              AND mycashback_voided_at IS NULL`,
    );
    return companions.some(
      (row) => !isReleasedWithdrawStatus(decodeStatus(row)),
    );
  }

  async rejectAccountClosurePayoutOnCancel(
    userId: string,
    source: AccountClosurePayoutCancelSource,
  ): Promise<AccountClosurePayoutCancelOutcome> {
    const ownerId = new Types.ObjectId(userId);
    let outcome: AccountClosurePayoutCancelOutcome = { kind: 'absent' };
    await this.txAdapter.run(async (tx) => {
      outcome = { kind: 'absent' };
      await this.closureAdapter.assertWriteFence(tx);
      const payouts = await this.closureAdapter.closurePayoutsInTransaction(
        tx,
        ownerId,
        ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY,
      );
      const payout = selectClosurePayoutForCancel(
        payouts,
        ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY,
      );
      if (!payout) {
        outcome = { kind: 'absent' };
        if (source === 'daily_sweep') assertWithdrawalsEnabledForJob();
        return;
      }
      const status = canonicalWithdrawStatus(payout.status);
      if (isReleasedWithdrawStatus(payout.status)) {
        outcome = { kind: 'already_released', status };
        if (source === 'daily_sweep') assertWithdrawalsEnabledForJob();
        return;
      }
      if (!isStrictUnsentClosureStatus(payout.status)) {
        outcome = { kind: 'left', status };
        if (source === 'daily_sweep') assertWithdrawalsEnabledForJob();
        return;
      }
      const member = await this.closureAdapter.lockMemberWithNoDeletion(
        tx,
        ownerId,
      );
      if (!member) {
        outcome = { kind: 'deletion_pending' };
        if (source === 'daily_sweep') assertWithdrawalsEnabledForJob();
        return;
      }
      const ended = await this.closureAdapter.rejectClosurePayoutInStatus(
        tx,
        payout._id,
        payout.status,
        ACCOUNT_CLOSURE_PAYOUT_CANCELLED_REASON,
      );
      if (!ended) {
        throw new ConflictException(
          'The closure payout changed while the deletion was being cancelled.',
        );
      }
      const companions = await this.closureAdapter.liveHalvesOf(tx, payout._id);
      if (
        companions.some(
          (row) =>
            isReservedWithdrawStatus(row.status) &&
            canonicalWithdrawStatus(row.status) !== status,
        )
      ) {
        throw new ConflictException(
          'A MyCashback half of the closure payout is not in the same state, so it was not cancelled.',
        );
      }
      const unsent = companions.filter(
        (row) => canonicalWithdrawStatus(row.status) === status,
      ).length;
      const moved = await this.closureAdapter.rejectLiveHalvesInStatus(
        tx,
        payout._id,
        payout.status,
      );
      if (moved !== unsent) {
        throw new ConflictException(
          'A MyCashback half of the closure payout could not be cancelled with it.',
        );
      }
      await this.releaseWithdrawReservationPg(
        {
          withdrawIdHex: String(payout._id),
          couponId: payout.coupon_id,
          previousStatus: String(payout.status),
          nextStatus: 'rejected',
          releaseLabel:
            source === 'daily_sweep'
              ? 'account deletion cancellation sweep'
              : 'account deletion cancel',
          actor: {
            actor_type: 'system',
            actor_id: ACCOUNT_CLOSURE_PAYOUT_CANCEL_ACTOR_ID,
          },
        },
        tx,
      );
      await this.recordAdminActivityInTx(
        {
          actor_type: 'system',
          actor_id: ACCOUNT_CLOSURE_PAYOUT_CANCEL_ACTOR_ID,
          action: 'withdraw.status_changed',
          entity_type: 'withdraw',
          entity_id: String(payout._id),
          summary: `Withdraw status ${status} → rejected: the member cancelled the account deletion`,
          metadata: {
            from: status,
            to: 'rejected',
            reason: 'account_deletion_cancelled',
            account_closure_payout: true,
            companion_status_changes: moved,
            source,
          },
        },
        tx,
      );
      if (source === 'daily_sweep') assertWithdrawalsEnabledForJob();
      outcome = {
        kind: 'rejected',
        withdrawId: String(payout._id),
        companions: moved,
      };
    });
    return outcome;
  }

  private async releaseWithdrawReservationPg(
    input: {
      withdrawIdHex: string;
      couponId: unknown;
      previousStatus: string | undefined;
      nextStatus: string;
      releaseLabel: string;
      actor:
        | { actor_type: 'admin'; actor_id: string; actor_label: string }
        | { actor_type: 'system'; actor_id: string; actor_label?: string };
    },
    tx: TransactionToken,
  ): Promise<void> {
    const exec = postgresExecutorOf(tx);
    if (isReleasedWithdrawStatus(input.nextStatus)) {
      const redemption = await exec.queryOne<{
        id: string;
        membership_id: string;
        benefit_key: string;
        period_start_utc: string | null;
        period_end_utc: string | null;
        slot: number;
        discount_amount: string;
      }>(
        pgSql`DELETE FROM ${this.gogopassRedemptionsTable}
              WHERE withdraw_id = ${input.withdrawIdHex}
              RETURNING id, membership_id, benefit_key,
                to_char(period_start AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS period_start_utc,
                to_char(period_end AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS period_end_utc,
                slot, discount_amount::text`,
      );
      if (redemption) {
        await this.recordAdminActivityInTx(
          {
            ...input.actor,
            action: 'withdraw.gogopass_benefit.released',
            entity_type: 'withdraw',
            entity_id: input.withdrawIdHex,
            summary: `Released GoGoPass benefit slot ${redemption.slot} after ${input.releaseLabel}`,
            metadata: {
              redemption_id: redemption.id,
              membership_id: redemption.membership_id,
              benefit_key: redemption.benefit_key,
              period_start: redemption.period_start_utc,
              period_end: redemption.period_end_utc,
              slot: redemption.slot,
              discount_amount: Number(redemption.discount_amount),
              previous_status: input.previousStatus,
              next_status: input.nextStatus,
            },
          },
          tx,
        );
      }
    }
    const prev = canonicalWithdrawStatus(input.previousStatus);
    if (
      input.couponId &&
      isReleasedWithdrawStatus(input.nextStatus) &&
      isReservedWithdrawStatus(prev)
    ) {
      const couponRedemption = await exec.queryOne<{
        coupon_id: string;
        code_snapshot: string;
      }>(
        pgSql`DELETE FROM ${this.couponRedemptionsTable}
              WHERE withdraw_id = ${input.withdrawIdHex}
              RETURNING coupon_id, code_snapshot`,
      );
      if (couponRedemption) {
        const restored = await exec.execute(
          pgSql`UPDATE ${this.feeCouponsTable}
                SET quantity_used = quantity_used - 1,
                    updated_at = NOW()
                WHERE id = ${couponRedemption.coupon_id}
                  AND quantity_used >= 1`,
        );
        if (restored !== 1) {
          throw new ConflictException(
            'Coupon inventory could not be restored safely.',
          );
        }
        await this.recordAdminActivityInTx(
          {
            ...input.actor,
            action: 'withdraw.fee_coupon.restored',
            entity_type: 'withdraw',
            entity_id: input.withdrawIdHex,
            summary: `Restored fee coupon ${couponRedemption.code_snapshot ?? ''} after ${input.releaseLabel}`,
            metadata: {
              coupon_id: couponRedemption.coupon_id,
              code: couponRedemption.code_snapshot,
              previous_status: input.previousStatus,
              next_status: input.nextStatus,
            },
          },
          tx,
        );
      }
    }
  }

  private pgCommandWhere(command: WithdrawCommandSelector): PgSqlFragment {
    if (typeof command === 'string') {
      return pgSql`AND idempotency_key = ${command} AND idempotency_key > ''`;
    }
    return pgSql`AND idempotency_key LIKE 'legacy:%'
      AND idempotency_effect_hash = ${command.legacyEffectHash}
      AND NOT (status = ANY(${WITHDRAW_RELEASED_LOWER}::text[]))
      AND created_at >= ${command.since.toISOString()}::timestamptz`;
  }

  async findSpentWithdrawCommand(
    userId: string,
    command: WithdrawCommandSelector,
  ): Promise<WithdrawDocument | null> {
    const hex = toPgHexId(userId);
    if (!hex) return null;
    const cmdWhere = this.pgCommandWhere(command);
    const own = await this.db.queryOne<WithdrawSqlRow>(
      pgSql`SELECT ${WITHDRAW_SELECT_COLS}
            FROM ${this.withdrawsTable}
            WHERE user_id = ${hex}
              ${cmdWhere}
            LIMIT 1`,
    );
    if (own) return mapPgWithdrawRow(own);
    const userRow = await this.db.queryOne<{
      merged_into_user_id: string | null;
      merged_account_ids: string[] | null;
    }>(
      pgSql`SELECT merged_into_user_id, merged_account_ids
            FROM ${this.usersTable}
            WHERE id = ${hex}
            LIMIT 1`,
    );
    const ownerIds = new Set<string>([hex]);
    if (userRow?.merged_into_user_id) ownerIds.add(userRow.merged_into_user_id);
    for (const alias of userRow?.merged_account_ids ?? []) {
      ownerIds.add(alias);
    }
    if (ownerIds.size < 2) return null;
    const row = await this.db.queryOne<WithdrawSqlRow>(
      pgSql`SELECT ${WITHDRAW_SELECT_COLS}
            FROM ${this.withdrawsTable}
            WHERE user_id = ANY(${[...ownerIds]}::text[])
              ${cmdWhere}
            LIMIT 1`,
    );
    return row ? mapPgWithdrawRow(row) : null;
  }

  async findWithdrawById(withdrawId: string): Promise<WithdrawDocument | null> {
    const hex = toPgHexId(withdrawId);
    if (!hex) return null;
    const row = await this.db.queryOne<WithdrawSqlRow>(
      pgSql`SELECT ${WITHDRAW_SELECT_COLS}
            FROM ${this.withdrawsTable}
            WHERE id = ${hex}
            LIMIT 1`,
    );
    return row ? mapPgWithdrawRow(row) : null;
  }

  async findWithdrawDetail(
    withdrawId: string,
    requesterId?: string,
  ): Promise<Record<string, unknown> | null> {
    const hex = new Types.ObjectId(withdrawId).toHexString();
    const ownerHex =
      requesterId !== undefined
        ? new Types.ObjectId(requesterId).toHexString()
        : null;
    const row = await this.db.queryOne<WithdrawSqlRow>(
      pgSql`SELECT ${WITHDRAW_SELECT_COLS}
            FROM ${this.withdrawsTable}
            WHERE id = ${hex}
              ${ownerHex ? pgSql`AND user_id = ${ownerHex}` : pgSql``}
            LIMIT 1`,
    );
    if (!row) return null;
    const mapped = mapPgWithdrawRow(row) as unknown as Record<string, unknown>;
    const user = await this.db.queryOne<{
      id: string;
      email: string | null;
      mobile: string | null;
    }>(
      pgSql`SELECT id, email, mobile
            FROM ${this.usersTable}
            WHERE id = ${row.user_id}
            LIMIT 1`,
    );
    if (user) {
      mapped.user_id = {
        _id: new Types.ObjectId(user.id),
        ...(user.email !== null ? { email: user.email } : {}),
        ...(user.mobile !== null ? { mobile: user.mobile } : {}),
      };
    }
    return mapped;
  }

  async findWithdrawByIdempotencyKey(
    userId: string,
    command: WithdrawCommandSelector,
    tx?: unknown,
  ): Promise<WithdrawDocument | null> {
    const hex = toPgHexId(userId);
    if (!hex) return null;
    const cmdWhere = this.pgCommandWhere(command);
    const row = await this.exec(tx).queryOne<WithdrawSqlRow>(
      pgSql`SELECT ${WITHDRAW_SELECT_COLS}
            FROM ${this.withdrawsTable}
            WHERE user_id = ${hex}
              ${cmdWhere}
            LIMIT 1`,
    );
    return row ? mapPgWithdrawRow(row) : null;
  }

  async findActiveWithdrawAuthorization(
    userId: string,
    states?: readonly string[],
    tx?: unknown,
  ): Promise<WithdrawDocument | null> {
    const hex = toPgHexId(userId);
    if (!hex) return null;
    const row = await this.exec(tx).queryOne<WithdrawSqlRow>(
      pgSql`SELECT ${WITHDRAW_SELECT_COLS}
            FROM ${this.withdrawsTable}
            WHERE user_id = ${hex}
              AND authorization_slot_active IS TRUE
              ${states ? pgSql`AND authorization_state = ANY(${[...states]}::text[]) AND status = 'pending'` : pgSql``}
            LIMIT 1`,
    );
    return row ? mapPgWithdrawRow(row) : null;
  }

  async findUserReservedWithdrawals(
    userId: string,
    options?: { conversionIdsNonEmpty?: boolean },
  ): Promise<WithdrawDocument[]> {
    const hex = toPgHexId(userId);
    if (!hex) return [];
    const rows = await this.db.query<WithdrawSqlRow>(
      pgSql`SELECT ${WITHDRAW_SELECT_COLS}
            FROM ${this.withdrawsTable}
            WHERE user_id = ${hex}
              AND status = ANY(${[...WITHDRAW_RESERVED_STATUSES]}::text[])
              ${options?.conversionIdsNonEmpty ? pgSql`AND cardinality(conversion_id) > 0` : pgSql``}
            ORDER BY seq ASC NULLS LAST, id COLLATE "C" ASC`,
    );
    return rows.map(mapPgWithdrawRow);
  }

  async hasReservedWithdrawForConversionIds(
    userId: string,
    conversionIds: readonly number[],
    tx: unknown,
  ): Promise<boolean> {
    const hex = toPgHexId(userId);
    if (!hex || conversionIds.length === 0) return false;
    const row = await this.exec(tx).queryOne<{ id: string }>(
      pgSql`SELECT id
            FROM ${this.withdrawsTable}
            WHERE user_id = ${hex}
              AND status = ANY(${[...WITHDRAW_RESERVED_STATUSES]}::text[])
              AND conversion_id && ${conversionIds.map(String)}::bigint[]
            LIMIT 1`,
    );
    return row !== null;
  }

  async findExpiredSignatureReservations(
    userId: string,
    cutoff: Date,
  ): Promise<WithdrawDocument[]> {
    const hex = toPgHexId(userId);
    if (!hex) return [];
    const rows = await this.db.query<WithdrawSqlRow>(
      pgSql`SELECT ${WITHDRAW_SELECT_COLS}
            FROM ${this.withdrawsTable}
            WHERE user_id = ${hex}
              AND method = 'on_chain_signature'
              AND status = 'pending'
              AND authorization_expires_at <= ${cutoff.toISOString()}::timestamptz`,
    );
    return rows.map(mapPgWithdrawRow);
  }

  async casUpdateSignatureReservationOutcome(
    params: {
      withdrawId: unknown;
      userId: string;
      method: string;
      cutoff: Date;
      set: Record<string, unknown>;
    },
    tx: unknown,
  ): Promise<void> {
    const wHex = toPgHexId(params.withdrawId);
    const uHex = toPgHexId(params.userId);
    if (!wHex || !uHex) return;
    const s = params.set;
    const assignments = this.buildWithdrawPatchAssignments(s);
    await this.exec(tx).execute(
      pgSql`UPDATE ${this.withdrawsTable}
            SET ${assignments}
            WHERE id = ${wHex}
              AND user_id = ${uHex}
              AND method = ${params.method}
              AND status = 'pending'
              AND authorization_slot_active IS TRUE
              AND authorization_expires_at <= ${params.cutoff.toISOString()}::timestamptz`,
    );
  }

  async findWithdrawByTxHash(
    txHash: string,
    excludeWithdrawId?: unknown,
    tx?: unknown,
  ): Promise<WithdrawDocument | null> {
    const exclHex = excludeWithdrawId ? toPgHexId(excludeWithdrawId) : null;
    const row = await this.exec(tx).queryOne<WithdrawSqlRow>(
      pgSql`SELECT ${WITHDRAW_SELECT_COLS}
            FROM ${this.withdrawsTable}
            WHERE lower(tx_hash) = lower(${txHash})
              AND tx_hash > ''
              ${exclHex ? pgSql`AND id <> ${exclHex}` : pgSql``}
            LIMIT 1`,
    );
    return row ? mapPgWithdrawRow(row) : null;
  }

  async createWithdrawRecord(
    doc: Record<string, unknown>,
    tx: unknown,
  ): Promise<WithdrawDocument> {
    const id = toPgHexId(doc._id) ?? new Types.ObjectId().toHexString();
    const userId = toPgHexId(doc.user_id);
    if (!userId) throw new BadRequestException('Invalid user_id');
    const nowIso =
      asPgInputIso(doc.createdAt ?? doc.created_at) ?? new Date().toISOString();
    const updatedIso = asPgInputIso(doc.updatedAt ?? doc.updated_at) ?? nowIso;
    const convIds = Array.isArray(doc.conversion_id)
      ? doc.conversion_id.map((n) => String(Math.trunc(Number(n))))
      : [];
    const mcbIds =
      doc.mycashback_id === undefined
        ? []
        : Array.isArray(doc.mycashback_id)
          ? doc.mycashback_id
              .map((v) => toPgHexId(v))
              .filter((v): v is string => v !== null)
          : null;
    const nullKeys: string[] = [];
    if (
      doc.mycashback_voided_at === undefined ||
      doc.mycashback_voided_at === null
    ) {
      nullKeys.push('mycashback_voided_at');
    }
    if (
      doc.mycashback_void_reason === undefined ||
      doc.mycashback_void_reason === null
    ) {
      nullKeys.push('mycashback_void_reason');
    }

    const txHash =
      typeof doc.tx_hash === 'string' ? doc.tx_hash.trim().toLowerCase() : null;
    const market =
      typeof doc.market === 'string' && doc.market.trim()
        ? doc.market.trim().toUpperCase()
        : null;

    try {
      const inserted = await this.exec(tx).queryOne<WithdrawSqlRow>(
        pgSql`INSERT INTO ${this.withdrawsTable} (
                id, address, account_number, account_name, bank_name,
                amount_total, amount_net, percent_fee, status, method,
                tx_hash, tx_hash_record, user_id, conversion_id, currency,
                slip_file, market, mycashback_id, mycashback_voided_at,
                mycashback_void_reason, parent_withdraw_id,
                mycashback_companion_amount, rate, idempotency_key,
                idempotency_effect_hash, chain_record_state,
                chain_record_chain_id, chain_record_lease_until,
                chain_record_lease_owner, chain_record_confirmed_at,
                chain_record_broadcast_hash, chain_record_broadcast_at,
                chain_record_attempts, flagged, flag_reason, admin_flag_reason,
                flag_source, admin_flag_reason_flagged, rejection_reason,
                payout_correction_fields,
                withdraw_mode, chain, authorization_expires_at,
                authorization_state, authorization_request_hash,
                authorization_signature, authorization_amount_atomic,
                authorization_conversion_hash, authorization_chain_id,
                authorization_contract, authorization_slot_active,
                paid_by, paid_at, approved_by, approved_at,
                withdraw_fee_base, withdraw_fee_discount, withdraw_fee_final,
                gogopass_fee_waiver, gogopass_benefit_period_start,
                gogopass_benefit_period_end, gogopass_benefit_slot,
                coupon_id, coupon_code, account_closure_payout,
                payout_address_differs_from_signin_wallet,
                payout_wallet_step_up_method, payout_wallet_cooldown_ends_at,
                created_at, updated_at, stored_null_keys
              ) VALUES (
                ${id},
                ${typeof doc.address === 'string' ? doc.address : null},
                ${typeof doc.account_number === 'string' ? doc.account_number : null},
                ${typeof doc.account_name === 'string' ? doc.account_name : null},
                ${typeof doc.bank_name === 'string' ? doc.bank_name : null},
                ${serializeExactDecimal(doc.amount_total) ?? '0'}::numeric,
                ${serializeExactDecimal(doc.amount_net) ?? '0'}::numeric,
                ${serializeExactDecimal(doc.percent_fee) ?? '0'}::numeric,
                ${String(doc.status ?? 'pending')},
                ${String(doc.method ?? 'on_chain')},
                ${txHash},
                ${typeof doc.tx_hash_record === 'string' ? doc.tx_hash_record : null},
                ${userId},
                ${convIds}::bigint[],
                ${String(doc.currency ?? 'USD')},
                ${typeof doc.slip_file === 'string' ? doc.slip_file : null},
                ${market},
                ${mcbIds}::text[],
                ${asPgInputIso(doc.mycashback_voided_at)}::timestamptz,
                ${typeof doc.mycashback_void_reason === 'string' ? doc.mycashback_void_reason : null},
                ${toPgHexId(doc.parent_withdraw_id)},
                ${serializeExactDecimal(doc.mycashback_companion_amount)}::numeric,
                ${serializeExactDecimal(doc.rate)}::numeric,
                ${typeof doc.idempotency_key === 'string' ? doc.idempotency_key.trim() : null},
                ${typeof doc.idempotency_effect_hash === 'string' ? doc.idempotency_effect_hash.trim().toLowerCase() : null},
                ${typeof doc.chain_record_state === 'string' ? doc.chain_record_state : null},
                ${doc.chain_record_chain_id !== undefined && doc.chain_record_chain_id !== null ? String(doc.chain_record_chain_id) : null}::bigint,
                ${asPgInputIso(doc.chain_record_lease_until)}::timestamptz,
                ${typeof doc.chain_record_lease_owner === 'string' ? doc.chain_record_lease_owner : null},
                ${asPgInputIso(doc.chain_record_confirmed_at)}::timestamptz,
                ${typeof doc.chain_record_broadcast_hash === 'string' ? doc.chain_record_broadcast_hash : null},
                ${asPgInputIso(doc.chain_record_broadcast_at)}::timestamptz,
                ${typeof doc.chain_record_attempts === 'number' ? doc.chain_record_attempts : null},
                ${typeof doc.flagged === 'boolean' ? doc.flagged : null},
                ${typeof doc.flag_reason === 'string' ? doc.flag_reason : null},
                ${typeof doc.admin_flag_reason === 'string' ? doc.admin_flag_reason : null},
                ${typeof doc.flag_source === 'string' ? doc.flag_source : null},
                ${typeof doc.admin_flag_reason_flagged === 'boolean' ? doc.admin_flag_reason_flagged : null},
                ${typeof doc.rejection_reason === 'string' ? doc.rejection_reason : null},
                ${Array.isArray(doc.payout_correction_fields) ? doc.payout_correction_fields.map(String) : []}::text[],
                ${typeof doc.withdraw_mode === 'string' ? doc.withdraw_mode : 'auto'},
                ${typeof doc.chain === 'string' ? doc.chain : null},
                ${asPgInputIso(doc.authorization_expires_at)}::timestamptz,
                ${typeof doc.authorization_state === 'string' ? doc.authorization_state : null},
                ${typeof doc.authorization_request_hash === 'string' ? doc.authorization_request_hash : null},
                ${typeof doc.authorization_signature === 'string' ? doc.authorization_signature : null},
                ${typeof doc.authorization_amount_atomic === 'string' ? doc.authorization_amount_atomic : null},
                ${typeof doc.authorization_conversion_hash === 'string' ? doc.authorization_conversion_hash : null},
                ${doc.authorization_chain_id !== undefined && doc.authorization_chain_id !== null ? String(doc.authorization_chain_id) : null}::bigint,
                ${typeof doc.authorization_contract === 'string' ? doc.authorization_contract : null},
                ${typeof doc.authorization_slot_active === 'boolean' ? doc.authorization_slot_active : null},
                ${typeof doc.paid_by === 'string' ? doc.paid_by : null},
                ${asPgInputIso(doc.paid_at)}::timestamptz,
                ${typeof doc.approved_by === 'string' ? doc.approved_by : null},
                ${asPgInputIso(doc.approved_at)}::timestamptz,
                ${serializeExactDecimal(doc.withdraw_fee_base)}::numeric,
                ${serializeExactDecimal(doc.withdraw_fee_discount)}::numeric,
                ${serializeExactDecimal(doc.withdraw_fee_final)}::numeric,
                ${serializeExactDecimal(doc.gogopass_fee_waiver)}::numeric,
                ${asPgInputIso(doc.gogopass_benefit_period_start)}::timestamptz,
                ${asPgInputIso(doc.gogopass_benefit_period_end)}::timestamptz,
                ${typeof doc.gogopass_benefit_slot === 'number' ? doc.gogopass_benefit_slot : null},
                ${toPgHexId(doc.coupon_id)},
                ${typeof doc.coupon_code === 'string' ? doc.coupon_code : null},
                ${typeof doc.account_closure_payout === 'boolean' ? doc.account_closure_payout : null},
                ${typeof doc.payout_address_differs_from_signin_wallet === 'boolean' ? doc.payout_address_differs_from_signin_wallet : null},
                ${typeof doc.payout_wallet_step_up_method === 'string' ? doc.payout_wallet_step_up_method : null},
                ${asPgInputIso(doc.payout_wallet_cooldown_ends_at)}::timestamptz,
                ${nowIso}::timestamptz,
                ${updatedIso}::timestamptz,
                ${nullKeys.length ? nullKeys : null}::text[]
              )
              RETURNING ${WITHDRAW_SELECT_COLS}`,
      );
      if (!inserted) throw new Error('Failed to create withdraw row.');
      return mapPgWithdrawRow(inserted);
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        throw duplicateInTx(tx as TransactionToken, err);
      }
      throw err;
    }
  }

  private buildWithdrawPatchAssignments(
    set: Record<string, unknown>,
    unsetKeys: readonly string[] = [],
  ): PgSqlFragment {
    const parts: PgSqlFragment[] = [];
    const setCols = Object.keys(set);
    const nowIso = new Date().toISOString();

    const addScalar = (
      col: string,
      val: unknown,
      cast?: 'timestamptz' | 'numeric' | 'bigint' | 'text[]' | 'bigint[]',
    ) => {
      if (val === null || val === undefined) {
        parts.push(pgSql`${pgRaw(col)} = NULL`);
        return;
      }
      if (cast === 'timestamptz') {
        parts.push(pgSql`${pgRaw(col)} = ${asPgInputIso(val)}::timestamptz`);
      } else if (cast === 'numeric') {
        parts.push(
          pgSql`${pgRaw(col)} = ${serializeExactDecimal(val)}::numeric`,
        );
      } else if (cast === 'bigint') {
        parts.push(pgSql`${pgRaw(col)} = ${String(val)}::bigint`);
      } else if (cast === 'text[]') {
        parts.push(pgSql`${pgRaw(col)} = ${val as string[]}::text[]`);
      } else if (cast === 'bigint[]') {
        parts.push(
          pgSql`${pgRaw(col)} = ${(val as number[]).map(String)}::bigint[]`,
        );
      } else if (typeof val === 'boolean') {
        parts.push(pgSql`${pgRaw(col)} = ${val}`);
      } else if (typeof val === 'number') {
        parts.push(pgSql`${pgRaw(col)} = ${val}`);
      } else {
        parts.push(pgSql`${pgRaw(col)} = ${String(val)}`);
      }
    };

    const colTypeMap: Record<
      string,
      | 'timestamptz'
      | 'numeric'
      | 'bigint'
      | 'text[]'
      | 'bigint[]'
      | 'id'
      | 'tx_hash'
      | undefined
    > = {
      status: undefined,
      address: undefined,
      amount_total: 'numeric',
      amount_net: 'numeric',
      method: undefined,
      currency: undefined,
      tx_hash: 'tx_hash',
      tx_hash_record: undefined,
      idempotency_key: undefined,
      idempotency_effect_hash: undefined,
      chain_record_state: undefined,
      chain_record_chain_id: 'bigint',
      chain_record_lease_until: 'timestamptz',
      chain_record_lease_owner: undefined,
      chain_record_confirmed_at: 'timestamptz',
      chain_record_broadcast_hash: undefined,
      chain_record_broadcast_at: 'timestamptz',
      chain_record_attempts: undefined,
      flagged: undefined,
      flag_reason: undefined,
      admin_flag_reason: undefined,
      flag_source: undefined,
      admin_flag_reason_flagged: undefined,
      rejection_reason: undefined,
      authorization_expires_at: 'timestamptz',
      authorization_state: undefined,
      authorization_request_hash: undefined,
      authorization_signature: undefined,
      authorization_amount_atomic: undefined,
      authorization_conversion_hash: undefined,
      authorization_chain_id: 'bigint',
      authorization_contract: undefined,
      authorization_slot_active: undefined,
      paid_by: undefined,
      paid_at: 'timestamptz',
      approved_by: undefined,
      approved_at: 'timestamptz',
      slip_file: undefined,
      account_number: undefined,
      account_name: undefined,
      bank_name: undefined,
      payout_correction_corrected_at: 'timestamptz',
      payout_correction_previous_account_number: undefined,
      payout_correction_previous_account_name: undefined,
      payout_correction_previous_bank_name: undefined,
      return_fixed_at: 'timestamptz',
      sla_paused_at: 'timestamptz',
      sla_paused_bank_days: undefined,
      mycashback_companion_amount: 'numeric',
    };

    for (const [key, val] of Object.entries(set)) {
      if (key === 'updatedAt' || key === 'updated_at') continue;
      if (!(key in colTypeMap)) continue;
      const t = colTypeMap[key];
      if (t === 'tx_hash') {
        addScalar(
          key,
          typeof val === 'string' ? val.trim().toLowerCase() : val,
        );
      } else if (t === 'id') {
        addScalar(key, toPgHexId(val));
      } else {
        addScalar(key, val, t);
      }
    }

    for (const key of unsetKeys) {
      if (key in colTypeMap) {
        parts.push(pgSql`${pgRaw(key)} = NULL`);
      }
    }

    parts.push(pgSql`updated_at = ${nowIso}::timestamptz`);
    parts.push(pgSql`updated_at_kind = NULL`);
    parts.push(pgSql`updated_at_raw = NULL`);

    if (setCols.includes('status')) {
      parts.push(pgSql`status_kind = NULL`);
      parts.push(pgSql`status_raw = NULL`);
    }
    if (setCols.includes('flagged')) {
      parts.push(pgSql`flagged_kind = NULL`);
      parts.push(pgSql`flagged_raw = NULL`);
    }
    if (setCols.includes('flag_reason')) {
      parts.push(pgSql`flag_reason_kind = NULL`);
      parts.push(pgSql`flag_reason_raw = NULL`);
    }
    if (setCols.includes('flag_source')) {
      parts.push(pgSql`flag_source_kind = NULL`);
      parts.push(pgSql`flag_source_raw = NULL`);
    }

    const keysToStrip = [...setCols, 'updatedAt', 'updated_at'];
    let nullKeysExpr: PgSqlFragment = pgSql`stored_null_keys`;
    let absentKeysExpr: PgSqlFragment = pgSql`stored_absent_keys`;
    for (const k of keysToStrip) {
      absentKeysExpr = pgSql`array_remove(${absentKeysExpr}, ${k})`;
      if (set[k] !== null && set[k] !== undefined) {
        nullKeysExpr = pgSql`array_remove(${nullKeysExpr}, ${k})`;
      }
    }
    for (const k of unsetKeys) {
      nullKeysExpr = pgSql`array_remove(${nullKeysExpr}, ${k})`;
    }
    if (unsetKeys.length > 0) {
      parts.push(
        pgSql`stored_absent_keys = ARRAY(SELECT DISTINCT unnest(COALESCE(${absentKeysExpr}, '{}'::text[]) || ${[...unsetKeys]}::text[]))`,
      );
    } else {
      parts.push(pgSql`stored_absent_keys = ${absentKeysExpr}`);
    }
    parts.push(pgSql`stored_null_keys = ${nullKeysExpr}`);

    return pgJoin(parts, ', ');
  }

  async promoteActiveAuthorization(
    params: {
      withdrawId: unknown;
      userId: string;
      expectedState: unknown;
      set: Record<string, unknown>;
      unsetKeys: readonly string[];
    },
    tx: unknown,
  ): Promise<WithdrawDocument | null> {
    const wHex = toPgHexId(params.withdrawId);
    const uHex = toPgHexId(params.userId);
    if (!wHex || !uHex) return null;
    const assignments = this.buildWithdrawPatchAssignments(
      params.set,
      params.unsetKeys,
    );
    const row = await this.exec(tx).queryOne<WithdrawSqlRow>(
      pgSql`UPDATE ${this.withdrawsTable}
            SET ${assignments}
            WHERE id = ${wHex}
              AND user_id = ${uHex}
              AND authorization_slot_active IS TRUE
              AND authorization_state = ${String(params.expectedState)}
              AND status = 'pending'
            RETURNING ${WITHDRAW_SELECT_COLS}`,
    );
    return row ? mapPgWithdrawRow(row) : null;
  }

  async stampMyCashbackCompanionAmount(
    parentId: Types.ObjectId | string,
    companionAmount: number,
    tx: unknown,
  ): Promise<number> {
    const pHex = toPgHexId(parentId);
    if (!pHex) return 0;
    const assignments = this.buildWithdrawPatchAssignments({
      mycashback_companion_amount: companionAmount,
    });
    return this.exec(tx).execute(
      pgSql`UPDATE ${this.withdrawsTable}
            SET ${assignments}
            WHERE id = ${pHex}`,
    );
  }

  async findLiveCompanions(
    parentId: Types.ObjectId | string,
    tx?: unknown,
  ): Promise<DualPayoutCompanionRow[]> {
    const pHex = toPgHexId(parentId);
    if (!pHex) return [];
    const rows = await this.exec(tx).query<WithdrawSqlRow>(
      pgSql`SELECT ${WITHDRAW_SELECT_COLS}
            FROM ${this.withdrawsTable}
            WHERE parent_withdraw_id = ${pHex}
              AND mycashback_voided_at IS NULL
            ORDER BY seq ASC NULLS LAST, id COLLATE "C" ASC`,
    );
    return rows.map(mapPgWithdrawRow) as unknown as DualPayoutCompanionRow[];
  }

  async settleLiveCompanions(
    parentId: Types.ObjectId | string,
    previousStatus: string,
    nextStatus: string,
    tx: unknown,
  ): Promise<number> {
    const pHex = toPgHexId(parentId);
    if (!pHex) return 0;
    const assignments = this.buildWithdrawPatchAssignments({
      status: nextStatus,
    });
    return this.exec(tx).execute(
      pgSql`UPDATE ${this.withdrawsTable}
            SET ${assignments}
            WHERE parent_withdraw_id = ${pHex}
              AND mycashback_voided_at IS NULL
              AND status = ${previousStatus}`,
    );
  }

  async markChainRecordConfirmed(
    withdrawId: unknown,
    idempotencyKey: string,
    confirmedHash?: string,
  ): Promise<WithdrawDocument | null> {
    const wHex = toPgHexId(withdrawId);
    if (!wHex) return null;
    const set: Record<string, unknown> = {
      chain_record_state: 'recorded',
      chain_record_confirmed_at: new Date(),
    };
    if (confirmedHash) set.tx_hash_record = confirmedHash;
    const assignments = this.buildWithdrawPatchAssignments(set, [
      'chain_record_lease_until',
      'chain_record_lease_owner',
    ]);
    const row = await this.db.queryOne<WithdrawSqlRow>(
      pgSql`UPDATE ${this.withdrawsTable}
            SET ${assignments}
            WHERE id = ${wHex}
              AND status = 'pending'
              AND idempotency_key = ${idempotencyKey}
              AND chain_record_state IS DISTINCT FROM 'failed'
            RETURNING ${WITHDRAW_SELECT_COLS}`,
    );
    return row ? mapPgWithdrawRow(row) : null;
  }

  async markChainRecordFailedWithExternalEvidence(
    withdrawId: unknown,
    txHash: string,
    systemFlagSet: Record<string, unknown>,
  ): Promise<void> {
    const wHex = toPgHexId(withdrawId);
    if (!wHex) return;
    const assignments = this.buildWithdrawPatchAssignments(
      { chain_record_state: 'failed', ...systemFlagSet },
      ['chain_record_lease_until', 'chain_record_lease_owner'],
    );
    await this.db.execute(
      pgSql`UPDATE ${this.withdrawsTable}
            SET ${assignments}
            WHERE id = ${wHex}
              AND status = 'pending'
              AND lower(tx_hash) = lower(${txHash})
              AND chain_record_state = ANY(${['processing', 'broadcast']}::text[])`,
    );
  }

  async rollbackUnconfirmedChainRecord(params: {
    withdrawId: unknown;
    benefitKey: string;
  }): Promise<{
    rolledBack: boolean;
    rejectedRecord: Record<string, unknown> | null;
  }> {
    const wHex = toPgHexId(params.withdrawId);
    if (!wHex) return { rolledBack: false, rejectedRecord: null };
    return this.txAdapter.run(async (tx) => {
      const exec = postgresExecutorOf(tx);
      const primaryAssign = this.buildWithdrawPatchAssignments(
        {
          status: 'rejected',
          chain_record_state: 'failed',
          flag_reason: 'on_chain_record_failed',
        },
        ['chain_record_lease_until', 'chain_record_lease_owner'],
      );
      const primary = await exec.queryOne<WithdrawSqlRow>(
        pgSql`UPDATE ${this.withdrawsTable}
              SET ${primaryAssign}
              WHERE id = ${wHex}
                AND status = 'pending'
                AND (tx_hash_record IS NULL OR tx_hash_record = '')
                AND chain_record_state = ANY(${['processing', 'broadcast']}::text[])
              RETURNING ${WITHDRAW_SELECT_COLS}`,
      );
      if (!primary) return { rolledBack: false, rejectedRecord: null };
      const companionAssign = this.buildWithdrawPatchAssignments({
        status: 'rejected',
        flag_reason: 'on_chain_record_failed',
      });
      await exec.execute(
        pgSql`UPDATE ${this.withdrawsTable}
              SET ${companionAssign}
              WHERE parent_withdraw_id = ${wHex}
                AND status = 'pending'`,
      );
      const released = await exec.queryOne<{ id: string }>(
        pgSql`DELETE FROM ${this.gogopassRedemptionsTable}
              WHERE benefit_key = ${params.benefitKey}
                AND withdraw_id = ${wHex}
              RETURNING id`,
      );
      if (released) {
        await this.recordAdminActivityInTx(
          {
            actor_type: 'system',
            actor_id: 'withdraw-chain-rollback',
            actor_label: 'withdraw-chain-rollback',
            action: 'withdraw.gogopass_benefit.released',
            entity_type: 'gogopass_benefit_redemption',
            entity_id: released.id,
            summary:
              'Released GoGoPass benefit after definitive chain-record failure',
            metadata: {
              benefit_key: params.benefitKey,
              reason: 'on_chain_record_failed',
              withdraw_id: wHex,
            },
          },
          tx,
        );
      }
      return {
        rolledBack: true,
        rejectedRecord: mapPgWithdrawRow(primary) as unknown as Record<
          string,
          unknown
        >,
      };
    });
  }

  async touchPendingChainRecord(params: {
    withdrawId: unknown;
    idempotencyKey: string;
    set: Record<string, unknown>;
  }): Promise<WithdrawDocument | null> {
    const wHex = toPgHexId(params.withdrawId);
    if (!wHex) return null;
    const assignments = this.buildWithdrawPatchAssignments(params.set);
    const row = await this.db.queryOne<WithdrawSqlRow>(
      pgSql`UPDATE ${this.withdrawsTable}
            SET ${assignments}
            WHERE id = ${wHex}
              AND status = 'pending'
              AND idempotency_key = ${params.idempotencyKey}
              AND chain_record_state = ANY(${['processing', 'broadcast']}::text[])
            RETURNING ${WITHDRAW_SELECT_COLS}`,
    );
    return row ? mapPgWithdrawRow(row) : null;
  }

  async claimChainRecordProcessing(params: {
    withdrawId: unknown;
    idempotencyKey: string;
    chainId: number;
    leaseOwner: string;
    leaseUntil: Date;
  }): Promise<WithdrawDocument | null> {
    const wHex = toPgHexId(params.withdrawId);
    if (!wHex) return null;
    const baseAssign = this.buildWithdrawPatchAssignments({
      chain_record_state: 'processing',
      chain_record_chain_id: params.chainId,
      chain_record_lease_owner: params.leaseOwner,
      chain_record_lease_until: params.leaseUntil,
    });
    const row = await this.db.queryOne<WithdrawSqlRow>(
      pgSql`UPDATE ${this.withdrawsTable}
            SET ${baseAssign},
                chain_record_attempts = COALESCE(chain_record_attempts, 0) + 1
            WHERE id = ${wHex}
              AND status = 'pending'
              AND idempotency_key = ${params.idempotencyKey}
              AND chain_record_state = 'reserved'
            RETURNING ${WITHDRAW_SELECT_COLS}`,
    );
    return row ? mapPgWithdrawRow(row) : null;
  }

  async markChainRecordBroadcast(params: {
    withdrawId: unknown;
    leaseOwner: string;
    chainId: number;
    broadcastHash: string;
    broadcastAt: Date;
  }): Promise<WithdrawDocument | null> {
    const wHex = toPgHexId(params.withdrawId);
    if (!wHex) return null;
    const assignments = this.buildWithdrawPatchAssignments(
      {
        chain_record_state: 'broadcast',
        chain_record_chain_id: params.chainId,
        chain_record_broadcast_hash: params.broadcastHash,
        chain_record_broadcast_at: params.broadcastAt,
      },
      ['chain_record_lease_until', 'chain_record_lease_owner'],
    );
    const row = await this.db.queryOne<WithdrawSqlRow>(
      pgSql`UPDATE ${this.withdrawsTable}
            SET ${assignments}
            WHERE id = ${wHex}
              AND status = 'pending'
              AND chain_record_state = 'processing'
              AND chain_record_lease_owner = ${params.leaseOwner}
            RETURNING ${WITHDRAW_SELECT_COLS}`,
    );
    return row ? mapPgWithdrawRow(row) : null;
  }

  async markChainRecordEvidenced(params: {
    withdrawId: unknown;
    hashRecord: string;
    confirmedAt: Date;
  }): Promise<WithdrawDocument | null> {
    const wHex = toPgHexId(params.withdrawId);
    if (!wHex) return null;
    const assignments = this.buildWithdrawPatchAssignments(
      {
        tx_hash_record: params.hashRecord,
        chain_record_state: 'recorded',
        chain_record_confirmed_at: params.confirmedAt,
      },
      ['chain_record_lease_until', 'chain_record_lease_owner'],
    );
    const row = await this.db.queryOne<WithdrawSqlRow>(
      pgSql`UPDATE ${this.withdrawsTable}
            SET ${assignments}
            WHERE id = ${wHex}
              AND status = 'pending'
              AND (tx_hash_record IS NULL OR tx_hash_record = '')
              AND chain_record_state = ANY(${['processing', 'broadcast']}::text[])
            RETURNING ${WITHDRAW_SELECT_COLS}`,
    );
    return row ? mapPgWithdrawRow(row) : null;
  }

  async casMarkWithdrawPaid(
    params: {
      withdrawId: Types.ObjectId | string;
      userId: unknown;
      chain: unknown;
      currency: unknown;
      amountNet: unknown;
      address: unknown;
      set: Record<string, unknown>;
    },
    tx: unknown,
  ): Promise<WithdrawDocument | null> {
    const wHex = toPgHexId(params.withdrawId);
    const uHex = toPgHexId(params.userId);
    if (!wHex || !uHex) return null;
    const assignments = this.buildWithdrawPatchAssignments(params.set);
    try {
      const row = await this.exec(tx).queryOne<WithdrawSqlRow>(
        pgSql`UPDATE ${this.withdrawsTable}
              SET ${assignments}
              WHERE id = ${wHex}
                AND user_id = ${uHex}
                AND status = 'pending'
                AND withdraw_mode = 'manual'
                AND chain = ${String(params.chain ?? '')}
                AND currency = ${String(params.currency ?? '')}
                AND amount_net = ${serializeExactDecimal(params.amountNet) ?? '0'}::numeric
                AND address = ${String(params.address ?? '')}
                AND mycashback_voided_at IS NULL
              RETURNING ${WITHDRAW_SELECT_COLS}`,
      );
      return row ? mapPgWithdrawRow(row) : null;
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        throw new HttpException(
          { message: 'This tx_hash is already recorded on another withdrawal' },
          409,
        );
      }
      throw err;
    }
  }

  async casApproveWithdrawRequest(
    params: {
      withdrawId: Types.ObjectId | string;
      userId: unknown;
      payoutTxHash: string;
      set: Record<string, unknown>;
    },
    tx: unknown,
  ): Promise<WithdrawDocument | null> {
    const wHex = toPgHexId(params.withdrawId);
    const uHex = toPgHexId(params.userId);
    if (!wHex || !uHex) return null;
    const assignments = this.buildWithdrawPatchAssignments(params.set);
    const row = await this.exec(tx).queryOne<WithdrawSqlRow>(
      pgSql`UPDATE ${this.withdrawsTable}
            SET ${assignments}
            WHERE id = ${wHex}
              AND user_id = ${uHex}
              AND status = 'pending'
              AND COALESCE(withdraw_mode, 'auto') <> 'manual'
              AND lower(tx_hash) = lower(${params.payoutTxHash})
              AND mycashback_voided_at IS NULL
            RETURNING ${WITHDRAW_SELECT_COLS}`,
    );
    return row ? mapPgWithdrawRow(row) : null;
  }

  async recordAdminActivityInTx(
    entry: AppendActivityInput,
    tx: unknown,
  ): Promise<void> {
    const id = new Types.ObjectId().toHexString();
    const occurredAt = new Date().toISOString();
    const metadataJson = entry.metadata
      ? JSON.stringify(sanitizeJsonbValue(entry.metadata))
      : null;
    await this.exec(tx).execute(
      pgSql`INSERT INTO ${this.adminActivityTable} (
              id, occurred_at, actor_type, actor_id, actor_label,
              action, entity_type, entity_id, summary, metadata
            ) VALUES (
              ${id},
              ${occurredAt}::timestamptz,
              ${entry.actor_type},
              ${entry.actor_id ?? null},
              ${entry.actor_label ?? null},
              ${entry.action},
              ${entry.entity_type},
              ${entry.entity_id !== undefined ? String(entry.entity_id) : null},
              ${entry.summary},
              ${metadataJson}::jsonb
            )`,
    );
  }

  async findUserWithdrawList(userId: string): Promise<WithdrawDocument[]> {
    const hex = toPgHexId(userId);
    if (!hex) return [];
    const rows = await this.db.query<WithdrawSqlRow>(
      pgSql`SELECT ${WITHDRAW_SELECT_COLS}
            FROM ${this.withdrawsTable}
            WHERE user_id = ${hex}
            ORDER BY created_at DESC NULLS LAST, seq DESC NULLS LAST, id COLLATE "C" DESC`,
    );
    return rows.map(mapPgWithdrawRow);
  }

  async findUserWalletAdjustments(
    userId: string,
  ): Promise<Array<Record<string, unknown>>> {
    const hex = toPgHexId(userId);
    if (!hex) return [];
    const rows = await this.db.query<WalletAdjustmentSqlRow>(
      pgSql`SELECT
              id, user_id, type, amount::text, currency, reward_kind,
              reason, reference, not_for_order,
              compensation_order_partner, compensation_order_shop_offer_id::text,
              compensation_order_shop_merchant_id::text,
              compensation_order_shop_name, compensation_order_order_number,
              compensation_order_order_number_key, compensation_order_raw,
              admin_id, admin_name, idempotency_key, idempotency_effect_hash,
              to_char(created_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS created_at_utc,
              to_char(updated_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS updated_at_utc,
              stored_absent_keys, stored_null_keys, extra
            FROM ${this.walletAdjustmentsTable}
            WHERE user_id = ${hex}
            ORDER BY id COLLATE "C" ASC`,
    );
    return rows.map(mapPgWalletAdjustmentRow);
  }

  async findUserWithdrawMethods(
    userId: string,
    sortByDefault?: boolean,
  ): Promise<Array<Record<string, unknown>>> {
    const hex = toPgHexId(userId);
    if (!hex) return [];
    const orderClause = sortByDefault
      ? pgSql`ORDER BY is_default DESC NULLS LAST, created_at DESC NULLS LAST, id COLLATE "C" DESC`
      : pgSql`ORDER BY id COLLATE "C" ASC`;
    const rows = await this.db.query<WithdrawMethodSqlRow>(
      pgSql`SELECT
              id, account_no, account_name, bank_name, bank_code,
              is_default, user_id, user_id_kind, user_id_raw,
              to_char(needs_update_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS needs_update_at_utc,
              needs_update_reason,
              to_char(created_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS created_at_utc,
              to_char(updated_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS updated_at_utc,
              stored_null_keys, stored_absent_keys, extra
            FROM ${this.withdrawMethodsTable}
            WHERE user_id = ${hex}
            ${orderClause}`,
    );
    return rows.map(mapPgWithdrawMethodRow);
  }

  private async loadScopedUserConversions(
    userHex: string,
  ): Promise<Record<string, unknown>[]> {
    const affPrefixed = `user_id:${userHex}`;
    const rows = await this.db.query<ConversionSqlRow>(
      pgSql`SELECT ${CONVERSION_SELECT_COLS}
            FROM ${this.conversionsTable}
            WHERE user_id = ${userHex}
               OR aff_sub1 = ${affPrefixed}
               OR aff_sub1 = ${userHex}
            ORDER BY datetime_conversion DESC NULLS LAST, id COLLATE "C" ASC`,
    );
    return rows.map(mapPgConversionBase);
  }

  async findWithdrawableUserConversions(
    userId: string,
    paidOnlyFrom: Date | null,
  ): Promise<ConversionDocument[]> {
    const hex = toPgHexId(userId);
    if (!hex) return [];
    const scoped = await this.loadScopedUserConversions(hex);
    const heldExcluded = isHeldOrderExclusionEnabled();
    const out = scoped.filter((conv) => {
      const status = String(conv.conversion_status ?? '')
        .trim()
        .toLowerCase();
      if (status !== 'approved' && status !== 'paid') return false;
      if (paidOnlyFrom && !isConfirmedConversion(conv as never, paidOnlyFrom)) {
        return false;
      }
      if (
        heldExcluded &&
        conv.flagged === true &&
        !(conv.partner_reversal_open_at instanceof Date)
      ) {
        return false;
      }
      return true;
    });
    return out as unknown as ConversionDocument[];
  }

  async aggregateUserConversionsForLedger(params: {
    userId: string;
    feeSystemPercent: number;
    feeMaxCap: unknown;
    maxCapEnforceFrom: Date | null;
    adminRewardRows?: boolean;
    memberStatusWords?: boolean;
    adminPaidOnlyFrom: Date | null;
    paidOnlyFrom: Date | null;
  }): Promise<Array<Record<string, unknown>>> {
    const hex = toPgHexId(params.userId);
    if (!hex) return [];
    const conversions = await this.loadScopedUserConversions(hex);
    if (conversions.length === 0) return [];
    const offerRows = await this.db.query<OfferSqlRow>(
      pgSql`SELECT
              id, offer_id::text, offer_id_raw, offer_name, offer_name_display,
              source, max_cap::text, upsize_max_cap::text,
              upsize_start_date, upsize_end_date,
              upsize_start_time, upsize_end_time,
              logo_desktop, logo_mobile, logo_circle, logo, banner, banner_mobile,
              stored_null_keys, extra
            FROM ${this.offersTable}
            ORDER BY seq ASC NULLS LAST, id COLLATE "C" ASC`,
    );
    const offers = offerRows.map(mapPgOfferRow);
    const findOffer = (oid: unknown, src: unknown) =>
      offers.find((o) => (o.source ?? 'involve') === src && o.offer_id === oid);
    return conversions.map((conv) => {
      const oid = conv.catalog_offer_id ?? conv.offer_id;
      const src = conv.catalog_offer_source ?? conv.source ?? 'involve';
      return buildLedgerConversionProjection(conv, findOffer(oid, src), params);
    });
  }

  async findWithdrawHistoryPage(params: {
    userId: string;
    search?: string;
    skip: number;
    limit: number;
  }): Promise<{
    data: Array<Record<string, unknown>>;
    total: number;
    pending: number;
    approved: number;
    rejected: number;
  }> {
    const hex = toPgHexId(params.userId);
    if (!hex) {
      return { data: [], total: 0, pending: 0, approved: 0, rejected: 0 };
    }
    const pattern = params.search
      ? `%${escapePgLikeLiteral(params.search)}%`
      : null;
    const searchSql = pattern
      ? pgSql`AND (
          address ILIKE ${pattern} ESCAPE '\\'
          OR account_name ILIKE ${pattern} ESCAPE '\\'
          OR bank_name ILIKE ${pattern} ESCAPE '\\'
          OR account_number ILIKE ${pattern} ESCAPE '\\'
        )`
      : pgSql``;
    const rows = await this.db.query<WithdrawSqlRow>(
      pgSql`SELECT ${WITHDRAW_SELECT_COLS}
            FROM ${this.withdrawsTable}
            WHERE user_id = ${hex}
              ${searchSql}
            ORDER BY created_at DESC NULLS LAST, seq DESC NULLS LAST, id COLLATE "C" DESC
            OFFSET ${params.skip}
            LIMIT ${params.limit}`,
    );
    const counts = await this.db.queryOne<{
      total: string;
      pending: string;
      approved: string;
      rejected: string;
    }>(
      pgSql`SELECT
              COUNT(*) FILTER (WHERE user_id = ${hex} ${searchSql})::text AS total,
              COUNT(*) FILTER (WHERE user_id = ${hex} AND status = 'pending')::text AS pending,
              COUNT(*) FILTER (WHERE user_id = ${hex} AND status = ANY(${[...WITHDRAW_SETTLED_STATUSES]}::text[]))::text AS approved,
              COUNT(*) FILTER (WHERE user_id = ${hex} AND status = ANY(${WITHDRAW_RELEASED_LOWER}::text[]))::text AS rejected
            FROM ${this.withdrawsTable}
            WHERE user_id = ${hex}`,
    );
    return {
      data: rows.map(mapPgWithdrawRow) as unknown as Array<
        Record<string, unknown>
      >,
      total: Number(counts?.total ?? 0),
      pending: Number(counts?.pending ?? 0),
      approved: Number(counts?.approved ?? 0),
      rejected: Number(counts?.rejected ?? 0),
    };
  }

  async findUnfixedReturnedTransfers(
    userId: string,
    _options?: { selectOnlyAccountFields?: boolean },
    tx?: unknown,
  ): Promise<Array<Record<string, unknown>>> {
    const hex = toPgHexId(userId);
    if (!hex) return [];
    const rows = await this.exec(tx).query<WithdrawSqlRow>(
      pgSql`SELECT ${WITHDRAW_SELECT_COLS}
            FROM ${this.withdrawsTable}
            WHERE user_id = ${hex}
              AND status = ${WITHDRAW_RETURNED}
              AND return_fixed_at IS NULL
            ORDER BY seq ASC NULLS LAST, id COLLATE "C" ASC`,
    );
    return rows.map(mapPgWithdrawRow) as unknown as Array<
      Record<string, unknown>
    >;
  }

  async markReturnedTransfersFixed(
    userId: string,
    fixedIds: readonly string[],
  ): Promise<void> {
    const hex = toPgHexId(userId);
    const idHexes = fixedIds
      .map((id) => toPgHexId(id))
      .filter((id): id is string => id !== null);
    if (!hex || idHexes.length === 0) return;
    const assignments = this.buildWithdrawPatchAssignments({
      return_fixed_at: new Date(),
    });
    await this.db.execute(
      pgSql`UPDATE ${this.withdrawsTable}
            SET ${assignments}
            WHERE user_id = ${hex}
              AND status = ${WITHDRAW_RETURNED}
              AND return_fixed_at IS NULL
              AND (id = ANY(${idHexes}::text[]) OR parent_withdraw_id = ANY(${idHexes}::text[]))`,
    );
  }

  async findWithdrawMethodByIdAndOwner(
    id: string,
    userId: string,
  ): Promise<Record<string, unknown> | null> {
    const mHex = toPgHexId(id);
    const uHex = toPgHexId(userId);
    if (!mHex || !uHex) return null;
    const row = await this.db.queryOne<WithdrawMethodSqlRow>(
      pgSql`SELECT
              id, account_no, account_name, bank_name, bank_code,
              is_default, user_id, user_id_kind, user_id_raw,
              to_char(needs_update_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS needs_update_at_utc,
              needs_update_reason,
              to_char(created_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS created_at_utc,
              to_char(updated_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS updated_at_utc,
              stored_null_keys, stored_absent_keys, extra
            FROM ${this.withdrawMethodsTable}
            WHERE id = ${mHex}
              AND user_id = ${uHex}
            LIMIT 1`,
    );
    return row ? mapPgWithdrawMethodRow(row) : null;
  }

  async createWithdrawMethod(input: {
    userId: string;
    account_no: string;
    account_name: string;
    bank_name: string;
    bank_code: string;
    is_default?: boolean;
  }): Promise<unknown> {
    const uHex = toPgHexId(input.userId);
    if (!uHex) throw new BadRequestException('Invalid user id.');
    const existing = await this.db.queryOne<{ id: string }>(
      pgSql`SELECT id
            FROM ${this.withdrawMethodsTable}
            WHERE user_id = ${uHex}
              AND account_no = ${input.account_no}
            LIMIT 1`,
    );
    if (existing) throw withdrawMethodDuplicateConflict();
    const id = new Types.ObjectId().toHexString();
    const nowIso = new Date().toISOString();
    try {
      const inserted = await this.db.queryOne<WithdrawMethodSqlRow>(
        pgSql`INSERT INTO ${this.withdrawMethodsTable} (
                id, account_no, account_name, bank_name, bank_code,
                is_default, user_id, created_at, updated_at, extra
              ) VALUES (
                ${id}, ${input.account_no}, ${input.account_name},
                ${input.bank_name}, ${input.bank_code},
                ${input.is_default ?? null}, ${uHex},
                ${nowIso}::timestamptz, ${nowIso}::timestamptz,
                ${JSON.stringify({ __v: 0 })}::jsonb
              )
              RETURNING id, account_no, account_name, bank_name, bank_code,
                is_default, user_id, user_id_kind, user_id_raw,
                to_char(needs_update_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS needs_update_at_utc,
                needs_update_reason,
                to_char(created_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS created_at_utc,
                to_char(updated_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS updated_at_utc,
                stored_null_keys, stored_absent_keys, extra`,
      );
      return inserted ? mapPgWithdrawMethodRow(inserted) : null;
    } catch (err) {
      if (isPgUniqueViolation(err)) throw withdrawMethodDuplicateConflict();
      throw err;
    }
  }

  async deleteWithdrawMethodByIdAndOwner(
    id: string,
    userId: string,
  ): Promise<unknown | null> {
    const mHex = toPgHexId(id);
    const uHex = toPgHexId(userId);
    if (!mHex || !uHex) return null;
    const row = await this.db.queryOne<WithdrawMethodSqlRow>(
      pgSql`DELETE FROM ${this.withdrawMethodsTable}
            WHERE id = ${mHex}
              AND user_id = ${uHex}
            RETURNING id, account_no, account_name, bank_name, bank_code,
              is_default, user_id, user_id_kind, user_id_raw,
              to_char(needs_update_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS needs_update_at_utc,
              needs_update_reason,
              to_char(created_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS created_at_utc,
              to_char(updated_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS updated_at_utc,
              stored_null_keys, stored_absent_keys, extra`,
    );
    return row ? mapPgWithdrawMethodRow(row) : null;
  }

  private async patchWithdrawMethodsSql(
    ids: readonly string[],
    uHex: string,
    patch: Record<string, unknown>,
    tx?: unknown,
  ): Promise<WithdrawMethodSqlRow[]> {
    if (ids.length === 0) return [];
    const parts: PgSqlFragment[] = [];
    const nowIso = new Date().toISOString();
    let nullKeysExpr: PgSqlFragment = pgSql`stored_null_keys`;
    let absentKeysExpr: PgSqlFragment = pgSql`stored_absent_keys`;

    for (const [k, v] of Object.entries(patch)) {
      if (k === 'updatedAt' || k === 'updated_at') continue;
      if (v === undefined) continue;
      const col = WITHDRAW_METHOD_PATCH_COLUMNS.get(k);
      if (!col) {
        throw new BadRequestException(
          `Unsupported withdraw_methods patch field: ${k}`,
        );
      }
      absentKeysExpr = pgSql`array_remove(${absentKeysExpr}, ${col})`;
      if (v === null) {
        parts.push(pgSql`${pgRaw(col)} = NULL`);
        nullKeysExpr = pgSql`ARRAY(SELECT DISTINCT unnest(COALESCE(${nullKeysExpr}, '{}'::text[]) || ARRAY[${col}]::text[]))`;
      } else {
        nullKeysExpr = pgSql`array_remove(${nullKeysExpr}, ${col})`;
        if (col === 'needs_update_at') {
          parts.push(pgSql`${pgRaw(col)} = ${asPgInputIso(v)}::timestamptz`);
        } else if (typeof v === 'boolean') {
          parts.push(pgSql`${pgRaw(col)} = ${v}`);
        } else {
          parts.push(pgSql`${pgRaw(col)} = ${String(v)}`);
        }
      }
    }
    absentKeysExpr = pgSql`array_remove(array_remove(${absentKeysExpr}, 'updatedAt'), 'updated_at')`;
    nullKeysExpr = pgSql`array_remove(array_remove(${nullKeysExpr}, 'updatedAt'), 'updated_at')`;
    parts.push(pgSql`updated_at = ${nowIso}::timestamptz`);
    parts.push(pgSql`stored_absent_keys = ${absentKeysExpr}`);
    parts.push(pgSql`stored_null_keys = ${nullKeysExpr}`);
    const assignments = pgJoin(parts, ', ');
    try {
      return await this.exec(tx).query<WithdrawMethodSqlRow>(
        pgSql`UPDATE ${this.withdrawMethodsTable}
              SET ${assignments}
              WHERE id = ANY(${[...ids]}::text[])
                AND user_id = ${uHex}
              RETURNING id, account_no, account_name, bank_name, bank_code,
                is_default, user_id, user_id_kind, user_id_raw,
                to_char(needs_update_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS needs_update_at_utc,
                needs_update_reason,
                to_char(created_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS created_at_utc,
                to_char(updated_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS updated_at_utc,
                stored_null_keys, stored_absent_keys, extra`,
      );
    } catch (err) {
      if (isPgUniqueViolation(err)) throw withdrawMethodDuplicateConflict();
      throw err;
    }
  }

  async updateWithdrawMethodByIdAndOwner(
    id: string,
    userId: string,
    patch: Record<string, unknown>,
  ): Promise<unknown | null> {
    const uHex = toPgHexId(userId);
    if (!uHex) {
      throw new BadRequestException('The user id you provided is not valid.');
    }
    const mHex = toPgHexId(id);
    if (!mHex) return null;
    const rows = await this.patchWithdrawMethodsSql([mHex], uHex, patch);
    return rows.length > 0 ? mapPgWithdrawMethodRow(rows[0]) : null;
  }

  async correctPayoutDetailsInTx(params: {
    userId: string;
    accountNumber: string;
    accountName: string;
    bankName: string;
    bankCode?: string;
    methodId?: string;
  }): Promise<{
    updatedIds: string[];
    returnedFixedIds: string[];
    methodUpdated: boolean;
  }> {
    const uHex = toPgHexId(params.userId);
    if (!uHex) throw new BadRequestException('Invalid user id.');
    const methodHex = params.methodId ? toPgHexId(params.methodId) : undefined;
    if (params.methodId && !methodHex) {
      throw new BadRequestException('Invalid method id.');
    }

    return this.txAdapter.run(async (tx) => {
      const exec = postgresExecutorOf(tx);
      const heldRaw = await exec.query<WithdrawSqlRow>(
        pgSql`SELECT ${WITHDRAW_SELECT_COLS}
              FROM ${this.withdrawsTable}
              WHERE user_id = ${uHex}
                AND method = 'bank_transfer'
                AND status = ${AWAITING_PAYOUT_DETAILS}`,
      );
      const held = heldRaw.map(mapPgWithdrawRow);
      const rows = held.filter((r) => !isSelfVoidedWithdraw(r));
      const voidedHeld = held.length - rows.length;
      const targetAccounts: PayoutAccountRef[] = rows.map((r) =>
        withdrawRowAccount(r),
      );

      if (methodHex) {
        const named = await exec.queryOne<WithdrawMethodSqlRow>(
          pgSql`SELECT
                  id, account_no, account_name, bank_name, bank_code,
                  is_default, user_id, user_id_kind, user_id_raw,
                  to_char(needs_update_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS needs_update_at_utc,
                  needs_update_reason,
                  to_char(created_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS created_at_utc,
                  to_char(updated_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS updated_at_utc,
                  stored_null_keys, stored_absent_keys, extra
                FROM ${this.withdrawMethodsTable}
                WHERE id = ${methodHex}
                  AND user_id = ${uHex}
                LIMIT 1`,
        );
        if (!named) throw new NotFoundException('Withdraw method not found');
        targetAccounts.push({
          accountNumber: named.account_no,
          bankName: named.bank_name,
        });
      }

      const unfixedRaw = await exec.query<WithdrawSqlRow>(
        pgSql`SELECT ${WITHDRAW_SELECT_COLS}
              FROM ${this.withdrawsTable}
              WHERE user_id = ${uHex}
                AND status = ${WITHDRAW_RETURNED}
                AND return_fixed_at IS NULL`,
      );
      const unfixedReturns = unfixedRaw
        .map(mapPgWithdrawRow)
        .filter(isUnfixedReturnedParent);

      if (rows.length === 0 && !methodHex) {
        const returnedAccounts: PayoutAccountRef[] = [];
        for (const row of unfixedReturns) {
          const account = withdrawRowAccount(row);
          if (!payoutAccountKey(account.accountNumber)) continue;
          if (!returnedAccounts.some((k) => isSamePayoutAccount(k, account))) {
            returnedAccounts.push(account);
          }
        }
        if (returnedAccounts.length > 1) {
          throw new ConflictException({
            statusCode: 409,
            code: 'PAYOUT_CORRECTION_ACCOUNT_AMBIGUOUS',
            message:
              'Transfers to more than one of your bank accounts came back. Update each account from your saved payout methods.',
          });
        }
        targetAccounts.push(...returnedAccounts);
      }

      const returnedRows = unfixedReturns.filter((row) =>
        targetAccounts.some((acc) =>
          isSamePayoutAccount(acc, withdrawRowAccount(row)),
        ),
      );
      const submittedAccount = {
        accountNumber: params.accountNumber,
        bankName: params.bankName,
      };
      const returnedElsewhere = unfixedReturns.some(
        (row) =>
          !returnedRows.includes(row) &&
          isSamePayoutAccount(withdrawRowAccount(row), submittedAccount),
      );
      if (returnedElsewhere) {
        throw new ConflictException({
          statusCode: 409,
          code: 'PAYOUT_ACCOUNT_RETURNED',
          message:
            'Your bank returned the last transfer to this account. Update that account first, or use a different account.',
        });
      }
      if (!rows.length && !returnedRows.length) {
        if (voidedHeld > 0) throw selfVoidedWithdrawConflict('member');
        throw new NotFoundException(
          'No withdrawal is waiting for updated bank details.',
        );
      }

      const corrected = {
        account_number: params.accountNumber,
        account_name: params.accountName,
        bank_name: params.bankName,
      };
      const assertChanged = (row: Record<string, unknown>) => {
        if (!payoutCorrectionSatisfiedBy(row, corrected)) {
          throw new BadRequestException(
            'Correct the flagged payout details. The new value must be different.',
          );
        }
      };

      const correctedAccounts: Array<{
        account: PayoutAccountRef;
        snapshots: Set<string>;
      }> = [];
      const addCorrectedAccount = (account: PayoutAccountRef) => {
        if (!payoutAccountKey(account.accountNumber)) return;
        const known = correctedAccounts.find((e) =>
          isSamePayoutAccount(e.account, account),
        );
        const snapshot = writtenAccountNumber(account.accountNumber);
        if (known) known.snapshots.add(snapshot);
        else
          correctedAccounts.push({ account, snapshots: new Set([snapshot]) });
      };

      const updatedIds: string[] = [];
      for (const row of rows) {
        const previousNumber = String(row.account_number ?? '');
        const previousName = String(row.account_name ?? '');
        const previousBank = String(row.bank_name ?? '');
        assertChanged(row as unknown as Record<string, unknown>);
        const assign = this.buildWithdrawPatchAssignments({
          account_number: params.accountNumber,
          account_name: params.accountName,
          bank_name: params.bankName,
          status: 'pending',
          payout_correction_corrected_at: new Date(),
          payout_correction_previous_account_number: previousNumber,
          payout_correction_previous_account_name: previousName,
          payout_correction_previous_bank_name: previousBank,
          ...(row.parent_withdraw_id
            ? {}
            : withdrawSlaPauseFields({
                previousStatus: row.status,
                nextStatus: 'pending',
                row,
                now: new Date(),
              })),
        });
        const nextRow = await exec.queryOne<{ id: string }>(
          pgSql`UPDATE ${this.withdrawsTable}
                SET ${assign}
                WHERE id = ${String(row._id)}
                  AND user_id = ${uHex}
                  AND method = 'bank_transfer'
                  AND status = ${AWAITING_PAYOUT_DETAILS}
                  AND amount_net = ${serializeExactDecimal(row.amount_net) ?? '0'}::numeric
                  AND amount_total = ${serializeExactDecimal(row.amount_total) ?? '0'}::numeric
                RETURNING id`,
        );
        if (!nextRow) {
          throw new ConflictException(
            'The withdrawal changed while you were editing. Refresh and try again.',
          );
        }
        updatedIds.push(nextRow.id);
        addCorrectedAccount({
          accountNumber: previousNumber,
          bankName: previousBank,
        });
      }

      const returnedFixedIds: string[] = [];
      for (const row of returnedRows) {
        assertChanged(row as unknown as Record<string, unknown>);
        const assign = this.buildWithdrawPatchAssignments({
          return_fixed_at: new Date(),
        });
        const fixed = await exec.queryOne<{ id: string }>(
          pgSql`UPDATE ${this.withdrawsTable}
                SET ${assign}
                WHERE id = ${String(row._id)}
                  AND user_id = ${uHex}
                  AND method = 'bank_transfer'
                  AND status = ${WITHDRAW_RETURNED}
                  AND return_fixed_at IS NULL
                RETURNING id`,
        );
        if (!fixed) {
          throw new ConflictException(
            'The withdrawal changed while you were editing. Refresh and try again.',
          );
        }
        returnedFixedIds.push(fixed.id);
        addCorrectedAccount(withdrawRowAccount(row));
      }
      if (returnedRows.length > 0) {
        const parentIds = returnedRows.map((r) => String(r._id));
        const compAssign = this.buildWithdrawPatchAssignments({
          return_fixed_at: new Date(),
        });
        await exec.execute(
          pgSql`UPDATE ${this.withdrawsTable}
                SET ${compAssign}
                WHERE user_id = ${uHex}
                  AND status = ${WITHDRAW_RETURNED}
                  AND return_fixed_at IS NULL
                  AND parent_withdraw_id = ANY(${parentIds}::text[])
                  AND COALESCE(array_length(mycashback_id, 1), 0) > 0`,
        );
      }

      const methodPatch: Record<string, unknown> = {
        account_no: params.accountNumber,
        account_name: params.accountName,
        bank_name: params.bankName,
        needs_update_at: null,
        needs_update_reason: null,
      };
      if (params.bankCode) methodPatch.bank_code = params.bankCode;

      let methodUpdated = false;
      if (methodHex) {
        const updatedRows = await this.patchWithdrawMethodsSql(
          [methodHex],
          uHex,
          methodPatch,
          tx,
        );
        if (updatedRows.length === 0) {
          throw new NotFoundException('Withdraw method not found');
        }
        methodUpdated = true;
      } else if (correctedAccounts.length > 0) {
        const savedMethods = await exec.query<{
          id: string;
          account_no: string;
          bank_name: string;
        }>(
          pgSql`SELECT id, account_no, bank_name
                FROM ${this.withdrawMethodsTable}
                WHERE user_id = ${uHex}`,
        );
        const plan = planSavedMethodCorrection(
          savedMethods.map((m) => ({
            _id: new Types.ObjectId(m.id),
            account_no: m.account_no,
            bank_name: m.bank_name,
          })),
          correctedAccounts,
          { accountNumber: params.accountNumber, bankName: params.bankName },
        );
        const copyPatch: Record<string, unknown> = {
          account_name: params.accountName,
          bank_name: params.bankName,
        };
        if (params.bankCode) copyPatch.bank_code = params.bankCode;
        const rewriteIds = plan.rewrite.map((id) => id.toHexString());
        const unflagIds = plan.unflagOnly.map((id) => id.toHexString());
        const r1 = await this.patchWithdrawMethodsSql(
          rewriteIds,
          uHex,
          methodPatch,
          tx,
        );
        const r2 = await this.patchWithdrawMethodsSql(
          unflagIds,
          uHex,
          {
            ...copyPatch,
            needs_update_at: null,
            needs_update_reason: null,
          },
          tx,
        );
        methodUpdated = r1.length + r2.length > 0;
      }
      return { updatedIds, returnedFixedIds, methodUpdated };
    });
  }

  async findDueLegacyRankQuestCandidate(
    now: Date,
  ): Promise<Record<string, unknown> | null> {
    const rows = await this.db.query<QuestSqlRow>(
      pgSql`SELECT
              id, name, title, reward_model, quest_type, status,
              to_char(start_date AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS start_date_utc,
              to_char(end_date AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS end_date_utc,
              reward_status, reward_distribution_mode, reward_distribution_delay_days,
              to_char(reward_distribution_scheduled_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS reward_distribution_scheduled_at_utc,
              legacy_payout_reconciliation_status,
              legacy_payout_reconciliation_version,
              legacy_payout_config_checksum,
              to_char(legacy_rank_payout_completed_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS legacy_rank_payout_completed_at_utc,
              rewards, tasks, extra
            FROM ${this.questsTable}
            WHERE status = 'close'
              AND legacy_payout_reconciliation_status = 'ready'
              AND legacy_payout_reconciliation_version = 1
              AND legacy_rank_payout_completed_at IS NULL
              AND (reward_model IS NULL OR reward_model = 'legacy')
              AND (quest_type IS NULL OR quest_type = 'leaderboard')
            ORDER BY id COLLATE "C" ASC`,
    );
    const mapped = rows.map(mapPgQuestRow);
    const due = mapped.find((c) => {
      const dueAt = questPayoutDueAt(c as never);
      return dueAt !== null && dueAt.getTime() <= now.getTime();
    });
    return due ?? null;
  }

  async findLegacyRewardManifest(
    manifestKey: string,
  ): Promise<LegacyRewardManifest | null> {
    const row = await this.db.queryOne<LegacyManifestSqlRow>(
      pgSql`SELECT
              id, manifest_key, quest_id, reward_type,
              reconciliation_version, status, recipients,
              manifest_hash, quest_config_checksum,
              to_char(completed_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS completed_at_utc
            FROM ${this.legacyManifestsTable}
            WHERE manifest_key = ${manifestKey}
            LIMIT 1`,
    );
    return row ? mapPgLegacyManifestRow(row) : null;
  }

  private async recordPayoutInPg(
    origin: 'conversions' | 'walletadjustments',
    rowObj: Record<string, unknown>,
    exec: PgQueryExecutor,
  ): Promise<void> {
    if (process.env.PAYOUT_RECORD_DUAL_WRITE_ENABLED !== '1') return;
    const mapped =
      origin === 'conversions'
        ? payoutRecordFromConversion(rowObj)
        : payoutRecordFromWalletAdjustment(rowObj);
    if (!mapped.ok) return;
    const { draft } = mapped;
    const id = new Types.ObjectId().toHexString();
    const nowIso = new Date().toISOString();
    await exec.execute(
      pgSql`INSERT INTO ${this.payoutRecordsTable} (
              id, record_type, kind, user_id, amount, currency, status,
              occurred_at, origin_collection, origin_id, origin_key,
              source_conversion_id, first_synced_at, last_synced_at
            ) VALUES (
              ${id}, ${draft.record_type}, ${draft.kind},
              ${draft.user_id.toHexString()},
              ${draft.amount.toString()}::numeric,
              ${draft.currency}, ${draft.status},
              ${draft.occurred_at.toISOString()}::timestamptz,
              ${draft.origin_collection},
              ${draft.origin_id.toHexString()},
              ${draft.origin_key ?? null},
              ${draft.source_conversion_id !== undefined ? String(draft.source_conversion_id) : null}::bigint,
              ${nowIso}::timestamptz,
              ${nowIso}::timestamptz
            )
            ON CONFLICT (origin_collection, origin_id) DO UPDATE SET
              status = EXCLUDED.status,
              kind = EXCLUDED.kind,
              last_synced_at = EXCLUDED.last_synced_at`,
    );
  }

  private async insertConversionRow(
    data: Record<string, unknown>,
    exec: PgQueryExecutor,
  ): Promise<Record<string, unknown>> {
    const id = toPgHexId(data._id) ?? new Types.ObjectId().toHexString();
    const nowIso =
      asPgInputIso(data.createdAt ?? data.created_at) ??
      new Date().toISOString();
    const updatedIso =
      asPgInputIso(data.updatedAt ?? data.updated_at) ?? nowIso;
    const dtIso = asPgInputIso(data.datetime_conversion) ?? nowIso;
    const extraJson = JSON.stringify({
      __v: typeof data.__v === 'number' ? data.__v : 0,
    });
    const row = await exec.queryOne<ConversionSqlRow>(
      pgSql`INSERT INTO ${this.conversionsTable} (
              id, conversion_id, provider_conversion_id, provider_account,
              offer_id, offer_name, merchant_id, source,
              aff_sub1, aff_sub2, aff_sub3, aff_sub4, aff_sub5,
              adv_sub1, adv_sub2, adv_sub3, adv_sub4, adv_sub5,
              user_id, merged_from_user_id, conversion_status, datetime_conversion,
              affiliate_remarks, currency, sale_amount, payout,
              base_payout, bonus_payout, add_point, flagged,
              quest_synthetic_reward, reward_idempotency_key,
              reward_idempotency_effect_hash, reward_idempotency_actor_id,
              quest_payout_key, lifecycle_transition_version,
              extra, created_at, updated_at
            ) VALUES (
              ${id},
              ${String(data.conversion_id)}::bigint,
              ${typeof data.provider_conversion_id === 'string' ? data.provider_conversion_id : null},
              ${typeof data.provider_account === 'string' ? data.provider_account : null},
              ${String(data.offer_id ?? 0)}::bigint,
              ${String(data.offer_name ?? 'reward_conversion_quest')},
              ${String(data.merchant_id ?? 0)}::bigint,
              ${typeof data.source === 'string' ? data.source : null},
              ${typeof data.aff_sub1 === 'string' ? data.aff_sub1 : null},
              ${typeof data.aff_sub2 === 'string' ? data.aff_sub2 : ''},
              ${typeof data.aff_sub3 === 'string' ? data.aff_sub3 : ''},
              ${typeof data.aff_sub4 === 'string' ? data.aff_sub4 : ''},
              ${typeof data.aff_sub5 === 'string' ? data.aff_sub5 : ''},
              ${typeof data.adv_sub1 === 'string' ? data.adv_sub1 : null},
              ${typeof data.adv_sub2 === 'string' ? data.adv_sub2 : ''},
              ${typeof data.adv_sub3 === 'string' ? data.adv_sub3 : null},
              ${data.adv_sub4 !== undefined && data.adv_sub4 !== null ? String(data.adv_sub4) : ''},
              ${typeof data.adv_sub5 === 'string' ? data.adv_sub5 : null},
              ${toPgHexId(data.user_id)},
              ${toPgHexId(data.merged_from_user_id)},
              ${String(data.conversion_status ?? 'approved')},
              ${dtIso}::timestamptz,
              ${typeof data.affiliate_remarks === 'string' ? data.affiliate_remarks : ''},
              ${String(data.currency ?? 'THB')},
              ${serializeExactDecimal(data.sale_amount ?? 0) ?? '0'}::numeric,
              ${serializeExactDecimal(data.payout ?? 0) ?? '0'}::numeric,
              ${serializeExactDecimal(data.base_payout ?? 0) ?? '0'}::numeric,
              ${serializeExactDecimal(data.bonus_payout ?? 0) ?? '0'}::numeric,
              ${typeof data.add_point === 'boolean' ? data.add_point : null},
              ${typeof data.flagged === 'boolean' ? data.flagged : false},
              ${typeof data.quest_synthetic_reward === 'boolean' ? data.quest_synthetic_reward : null},
              ${typeof data.reward_idempotency_key === 'string' ? data.reward_idempotency_key : null},
              ${typeof data.reward_idempotency_effect_hash === 'string' ? data.reward_idempotency_effect_hash : null},
              ${typeof data.reward_idempotency_actor_id === 'string' ? data.reward_idempotency_actor_id : null},
              ${typeof data.quest_payout_key === 'string' ? data.quest_payout_key : null},
              ${typeof data.lifecycle_transition_version === 'number' ? String(data.lifecycle_transition_version) : '0'}::bigint,
              ${extraJson}::jsonb,
              ${nowIso}::timestamptz,
              ${updatedIso}::timestamptz
            )
            RETURNING ${CONVERSION_SELECT_COLS}`,
    );
    if (!row) throw new Error('Failed to insert conversion row.');
    return mapPgConversionBase(row);
  }

  async upsertLegacyRankConversion(params: {
    payoutKey: string;
    data: Record<string, unknown>;
    expected: {
      questId: string;
      userId: string;
      rank: number;
      amount: number;
      currency: string;
    };
  }): Promise<void> {
    const existing = await this.db.queryOne<ConversionSqlRow>(
      pgSql`SELECT ${CONVERSION_SELECT_COLS}
            FROM ${this.conversionsTable}
            WHERE quest_payout_key = ${params.payoutKey}
            LIMIT 1`,
    );
    if (existing) {
      assertLegacyRankPayoutWinnerMatch(
        mapPgConversionBase(existing),
        params.expected,
        params.payoutKey,
      );
      await this.recordPayoutInPg(
        'conversions',
        mapPgConversionBase(existing),
        this.db,
      );
      return;
    }
    try {
      const inserted = await this.insertConversionRow(params.data, this.db);
      await this.recordPayoutInPg('conversions', inserted, this.db);
    } catch (err) {
      if (!isPgUniqueViolation(err)) throw err;
      const winner = await this.db.queryOne<ConversionSqlRow>(
        pgSql`SELECT ${CONVERSION_SELECT_COLS}
              FROM ${this.conversionsTable}
              WHERE quest_payout_key = ${params.payoutKey}
              LIMIT 1`,
      );
      assertLegacyRankPayoutWinnerMatch(
        winner ? mapPgConversionBase(winner) : null,
        params.expected,
        params.payoutKey,
      );
      if (winner) {
        await this.recordPayoutInPg(
          'conversions',
          mapPgConversionBase(winner),
          this.db,
        );
      }
    }
  }

  async completeLegacyRankQuestAndManifest(params: {
    manifestKey: string;
    manifestHash: string;
    questConfigChecksum: string;
    questId: unknown;
  }): Promise<boolean> {
    const qHex = toPgHexId(params.questId);
    if (!qHex) return false;
    const nowIso = new Date().toISOString();
    const matched = await this.db.execute(
      pgSql`UPDATE ${this.legacyManifestsTable}
            SET status = 'completed',
                completed_at = ${nowIso}::timestamptz,
                updated_at = ${nowIso}::timestamptz
            WHERE manifest_key = ${params.manifestKey}
              AND manifest_hash = ${params.manifestHash}
              AND quest_config_checksum = ${params.questConfigChecksum}
              AND status = ANY(${['ready', 'completed']}::text[])`,
    );
    if (matched !== 1) return false;
    await this.db.execute(
      pgSql`UPDATE ${this.questsTable}
            SET legacy_rank_payout_completed_at = ${nowIso}::timestamptz,
                reward_status = true,
                updated_at = ${nowIso}::timestamptz
            WHERE id = ${qHex}
              AND legacy_payout_reconciliation_status = 'ready'
              AND legacy_payout_reconciliation_version = 1
              AND legacy_payout_config_checksum = ${params.questConfigChecksum}
              AND legacy_rank_payout_completed_at IS NULL`,
    );
    return true;
  }

  async replaceQuestRewardList(_list: unknown[]): Promise<unknown> {
    throw new ServiceUnavailableException(
      'reward_lists table is not provisioned in PostgreSQL.',
    );
  }

  async recordConversionRewardRefusal(input: {
    error: unknown;
    key: string | undefined;
    user: unknown;
    actor: AdminActor;
    source: 'single';
  }): Promise<void> {
    const key = rewardKeyText(input.key);
    const code = rewardKeyRefusalCode(input.error);
    const uHex = toPgHexId(input.user);
    if (!key || !code || !uHex) return;
    const id = new Types.ObjectId().toHexString();
    const nowIso = new Date().toISOString();
    try {
      await this.db.execute(
        pgSql`INSERT INTO ${this.rewardKeyRefusalsTable} (
                id, idempotency_key, user_id, actor_id, actor_label,
                code, source, created_at
              ) VALUES (
                ${id}, ${key}, ${uHex}, ${input.actor.id},
                ${input.actor.label}, ${code}, ${input.source},
                ${nowIso}::timestamptz
              )
              ON CONFLICT (idempotency_key) DO NOTHING`,
      );
    } catch {
      // Best-effort refusal recording must never mask the primary refusal.
    }
  }

  private async assertRewardKeyOpenPg(
    key: string,
    userIdHex: string,
    tx: TransactionToken,
  ): Promise<void> {
    const exec = postgresExecutorOf(tx);
    const released = await exec.queryOne<{ id: string }>(
      pgSql`SELECT id
            FROM ${this.rewardKeyReleasesTable}
            WHERE idempotency_key = ${key}
            LIMIT 1`,
    );
    if (released) {
      throw new ConflictException({
        code: 'REWARD_KEY_RELEASED',
        message: ADMIN_V2_REWARD_KEY_RELEASED_MESSAGE,
      });
    }
    const refusal = await exec.queryOne<{ user_id: string }>(
      pgSql`SELECT user_id
            FROM ${this.rewardKeyRefusalsTable}
            WHERE idempotency_key = ${key}
            LIMIT 1`,
    );
    if (refusal && refusal.user_id !== userIdHex) {
      throw new ConflictException({
        code: 'REWARD_KEY_HELD_FOR_ANOTHER_MEMBER',
        message: ADMIN_V2_REWARD_KEY_OTHER_MEMBER_MESSAGE,
      });
    }
    void assertRewardKeyOpen;
  }

  async writeConversionRewardAsConversion(params: {
    idempotencyKey: string;
    userId: string;
    data: Record<string, unknown>;
    expected: {
      effectHash: string;
      providerConversionId: string;
      userId: string;
      rewardType: string;
      rewardAmount: number;
      rewardCurrency: string;
      actorId: string;
    };
    actor: AdminActor;
    command: {
      rewardType: string;
      rewardAmount: number;
      rewardCurrency: string;
    };
    idempotencyEffectHash: string;
    payload: RequestCreateConversionReward;
    questRank?: {
      questId: string;
      rank: number;
      payoutKey: string;
      reason: string;
    };
  }): Promise<Record<string, unknown>> {
    const uHex = toPgHexId(params.userId);
    if (!uHex) throw new HttpException({ message: 'User not found' }, 400);

    try {
      const committed = await this.txAdapter.run(async (tx) => {
        const exec = postgresExecutorOf(tx);
        const existing = await exec.queryOne<ConversionSqlRow>(
          pgSql`SELECT ${CONVERSION_SELECT_COLS}
                FROM ${this.conversionsTable}
                WHERE reward_idempotency_key = ${params.idempotencyKey}
                LIMIT 1`,
        );
        if (existing) {
          return assertRewardCommandWinner(
            mapPgConversionBase(existing),
            params.expected,
          );
        }
        if (!params.questRank) {
          const spent = await exec.queryOne<{ id: string }>(
            pgSql`SELECT id
                  FROM ${this.walletAdjustmentsTable}
                  WHERE user_id = ${uHex}
                    AND idempotency_key = ${params.idempotencyKey}
                  LIMIT 1`,
          );
          if (spent) {
            throw new ConflictException({
              code: 'REWARD_KEY_ALREADY_GRANTED_AS_RECORD',
              message:
                'This reward was already given as a reward record. Nothing was credited a second time.',
            });
          }
          if (sendsNotForOrderMark(params.payload?.not_for_order)) {
            const sent = params.payload as unknown as Record<string, unknown>;
            readCompensationNotForOrder({
              reward_kind: sent.reward_kind,
              not_for_order: sent.not_for_order,
              reference: sent.reference,
              order_partner: sent.order_partner,
              order_shop_offer_id: sent.order_shop_offer_id,
              order_number: sent.order_number,
            });
            throw compensationNotForOrderOffRefusal();
          }
          if (isCompensationRewardKind(params.payload?.reward_kind)) {
            throw new BadRequestException({
              code: 'COMPENSATION_FROM_MEMBER_WALLET',
              message: COMPENSATION_FROM_MEMBER_WALLET_MESSAGE,
            });
          }
          assertRewardWithinCap(
            params.command.rewardAmount,
            params.command.rewardCurrency as 'THB' | 'USD',
          );
        }

        const nowIso = new Date().toISOString();
        const lockUpdated = await exec.queryOne<{ id: string }>(
          pgSql`UPDATE ${this.usersTable}
                SET withdraw_lock_seq = COALESCE(withdraw_lock_seq, 0) + 1,
                    updated_at = ${nowIso}::timestamptz,
                    stored_null_keys = array_remove(
                      array_remove(
                        array_remove(stored_null_keys, 'withdraw_lock_seq'),
                        'updatedAt'
                      ),
                      'updated_at'
                    )
                WHERE id = ${uHex}
                  AND merged_into_user_id IS NULL
                  AND COALESCE(jsonb_typeof(merged_into_user_id_raw), 'null') = 'null'
                RETURNING id`,
        );
        if (!lockUpdated) {
          await this.refuseIfMemberMerged(uHex, tx);
          throw new HttpException({ message: 'User not found' }, 400);
        }
        const member = await this.loadUserRow(uHex, tx);
        if (!member)
          throw new HttpException({ message: 'User not found' }, 400);

        await this.assertRewardKeyOpenPg(params.idempotencyKey, uHex, tx);
        assertNotOwnMemberCredit({
          adminEmail: params.actor.email,
          memberEmail: member.email,
        });
        if (!params.questRank && isAccountClosed(member)) {
          throw closedAccountCreditRefusal();
        }
        if (!params.questRank && isAccountDisabled(member)) {
          throw disabledAccountCreditRefusal();
        }
        if (!params.questRank && isWalletFrozen(member)) {
          throw frozenWalletCreditRefusal();
        }

        let created: Record<string, unknown>;
        try {
          created = await this.insertConversionRow(params.data, exec);
        } catch (err) {
          if (isPgUniqueViolation(err)) {
            throw duplicateInTx(tx, err);
          }
          throw err;
        }
        await this.recordAdminActivityInTx(
          {
            actor_type: 'admin',
            actor_id: params.actor.id,
            actor_label: params.actor.label,
            action: 'conversion.reward_granted',
            entity_type: 'conversion',
            entity_id: String(created._id),
            summary: `Granted ${params.command.rewardAmount} ${params.command.rewardCurrency} reward`,
            metadata: {
              user_id: params.userId,
              reward_type: params.command.rewardType,
              amount: params.command.rewardAmount,
              currency: params.command.rewardCurrency,
              idempotency_effect_hash: params.idempotencyEffectHash,
              ...(params.questRank
                ? {
                    quest_id: params.questRank.questId,
                    rank: params.questRank.rank,
                    reason: params.questRank.reason,
                  }
                : {}),
            },
          },
          tx,
        );
        await this.recordPayoutInPg('conversions', created, exec);
        return created;
      });
      return committed;
    } catch (error) {
      if (!(error instanceof DuplicateKeyError)) throw error;
      const winner = params.questRank
        ? await this.db.queryOne<ConversionSqlRow>(
            pgSql`SELECT ${CONVERSION_SELECT_COLS}
                  FROM ${this.conversionsTable}
                  WHERE reward_idempotency_key = ${params.idempotencyKey}
                     OR quest_payout_key = ${params.questRank.payoutKey}
                     OR (
                       offer_name = 'reward_conversion_quest'
                       AND quest_synthetic_reward IS TRUE
                       AND conversion_status = 'approved'
                       AND adv_sub3 = ${params.questRank.questId}
                       AND adv_sub5 = ${String(params.questRank.rank)}
                     )
                  LIMIT 1`,
          )
        : await this.db.queryOne<ConversionSqlRow>(
            pgSql`SELECT ${CONVERSION_SELECT_COLS}
                  FROM ${this.conversionsTable}
                  WHERE reward_idempotency_key = ${params.idempotencyKey}
                  LIMIT 1`,
          );
      const mappedWinner = winner ? mapPgConversionBase(winner) : null;
      if (
        params.questRank &&
        mappedWinner &&
        String(mappedWinner.user_id ?? '') === params.expected.userId &&
        Number(mappedWinner.payout) === params.expected.rewardAmount &&
        String(mappedWinner.currency || 'THB') ===
          params.expected.rewardCurrency
      ) {
        return mappedWinner;
      }
      if (params.questRank && mappedWinner) {
        throw new ConflictException({
          code: 'QUEST_RANK_ALREADY_PAID',
          message:
            'This rank already has a prize conversion that does not match.',
        });
      }
      return assertRewardCommandWinner(mappedWinner, params.expected);
    }
  }

  async grantRewardRecord(params: {
    payload: RequestCreateConversionReward;
    userId: string;
    idempotencyKey: string;
    actor: AdminActor;
    expected: {
      effectHash: string;
      providerConversionId: string;
      userId: string;
      rewardType: string;
      rewardAmount: number;
      rewardCurrency: string;
      actorId: string;
    };
    command: { rewardAmount: number; rewardCurrency: string };
    fields: {
      reward_kind: RewardKind;
      reason: string;
      reference?: string;
    };
    notForOrder: boolean;
    amount: number;
  }): Promise<Record<string, unknown>> {
    const uHex = toPgHexId(params.userId);
    if (!uHex) throw new NotFoundException(`User ${params.userId} not found`);

    const priorConversion = await this.db.queryOne<ConversionSqlRow>(
      pgSql`SELECT ${CONVERSION_SELECT_COLS}
            FROM ${this.conversionsTable}
            WHERE reward_idempotency_key = ${params.idempotencyKey}
            LIMIT 1`,
    );
    if (priorConversion) {
      return assertRewardCommandWinner(
        mapPgConversionBase(priorConversion),
        params.expected,
      );
    }

    const currency = params.command.rewardCurrency as 'THB' | 'USD';
    const effectHash = walletAdjustmentEffectHash({
      type: 'credit',
      amount: params.amount,
      currency,
      reason: params.fields.reason,
      reward_kind: params.fields.reward_kind,
      ...(params.fields.reference
        ? { reference: params.fields.reference }
        : {}),
      ...(params.notForOrder ? { not_for_order: true as const } : {}),
    });

    const adjustment = await this.txAdapter.run(async (tx) => {
      const exec = postgresExecutorOf(tx);
      const nowIso = new Date().toISOString();
      const locked = await exec.queryOne<{ id: string }>(
        pgSql`UPDATE ${this.usersTable}
              SET withdraw_lock_seq = COALESCE(withdraw_lock_seq, 0) + 1,
                  updated_at = ${nowIso}::timestamptz,
                  stored_null_keys = array_remove(
                    array_remove(
                      array_remove(stored_null_keys, 'withdraw_lock_seq'),
                      'updatedAt'
                    ),
                    'updated_at'
                  )
              WHERE id = ${uHex}
                AND merged_into_user_id IS NULL
                AND COALESCE(jsonb_typeof(merged_into_user_id_raw), 'null') = 'null'
              RETURNING id`,
      );
      const existing = await exec.queryOne<WalletAdjustmentSqlRow>(
        pgSql`SELECT
                id, user_id, type, amount::text, currency, reward_kind,
                reason, reference, not_for_order,
                compensation_order_partner, compensation_order_shop_offer_id::text,
                compensation_order_shop_merchant_id::text,
                compensation_order_shop_name, compensation_order_order_number,
                compensation_order_order_number_key, compensation_order_raw,
                admin_id, admin_name, idempotency_key, idempotency_effect_hash,
                to_char(created_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS created_at_utc,
                to_char(updated_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS updated_at_utc,
                stored_absent_keys, stored_null_keys, extra
              FROM ${this.walletAdjustmentsTable}
              WHERE user_id = ${uHex}
                AND idempotency_key = ${params.idempotencyKey}
              LIMIT 1`,
      );
      if (!locked) {
        // A key this member already spent replays before the merged
        // refusal, as on MongoDB (#5384): the retry of a credit that paid,
        // whose answer was lost, must never read "nothing was changed". Only
        // that exact replay answers here; a key a merge moved to the kept
        // account stays with #5384.
        if (existing && existing.idempotency_effect_hash === effectHash) {
          return mapPgWalletAdjustmentRow(existing);
        }
        await this.refuseIfMemberMerged(uHex, tx);
        throw new NotFoundException(`User ${params.userId} not found`);
      }
      const member = await this.loadUserRow(uHex, tx);
      if (!member) {
        throw new NotFoundException(`User ${params.userId} not found`);
      }
      if (existing) {
        if (existing.idempotency_effect_hash !== effectHash) {
          throw new ConflictException(
            'This Idempotency-Key is already bound to a different wallet adjustment.',
          );
        }
        return mapPgWalletAdjustmentRow(existing);
      }

      const racing = await exec.queryOne<{ id: string }>(
        pgSql`SELECT id
              FROM ${this.conversionsTable}
              WHERE reward_idempotency_key = ${params.idempotencyKey}
              LIMIT 1`,
      );
      if (racing) {
        throw new ConflictException({
          code: 'REWARD_KEY_ALREADY_GRANTED_AS_CONVERSION',
          message:
            'This reward was already given as a conversion. Nothing was credited a second time.',
        });
      }
      await this.assertRewardKeyOpenPg(params.idempotencyKey, uHex, tx);
      if (params.fields.reward_kind === 'compensation' && !params.notForOrder) {
        throw new BadRequestException({
          code: 'COMPENSATION_FROM_MEMBER_WALLET',
          message: COMPENSATION_FROM_MEMBER_WALLET_MESSAGE,
        });
      }
      assertRewardWithinCap(params.amount, currency);
      assertNotOwnMemberCredit({
        adminEmail: params.actor.email,
        memberEmail: member.email,
      });
      if (isAccountClosed(member)) throw closedAccountCreditRefusal();
      if (isAccountDisabled(member)) throw disabledAccountCreditRefusal();
      if (isWalletFrozen(member)) throw frozenWalletCreditRefusal();

      const id = new Types.ObjectId().toHexString();
      let inserted: WalletAdjustmentSqlRow | null = null;
      try {
        inserted = await exec.queryOne<WalletAdjustmentSqlRow>(
          pgSql`INSERT INTO ${this.walletAdjustmentsTable} (
                  id, user_id, type, amount, currency, reward_kind,
                  reason, reference, not_for_order, admin_id, admin_name,
                  idempotency_key, idempotency_effect_hash,
                  extra, created_at, updated_at
                ) VALUES (
                  ${id}, ${uHex}, 'credit',
                  ${serializeExactDecimal(params.amount) ?? '0'}::numeric,
                  ${currency}, ${params.fields.reward_kind},
                  ${params.fields.reason}, ${params.fields.reference ?? null},
                  ${params.notForOrder ? true : null},
                  ${params.actor.id}, ${params.actor.label},
                  ${params.idempotencyKey}, ${effectHash},
                  ${JSON.stringify({ __v: 0 })}::jsonb,
                  ${nowIso}::timestamptz, ${nowIso}::timestamptz
                )
                RETURNING
                  id, user_id, type, amount::text, currency, reward_kind,
                  reason, reference, not_for_order,
                  compensation_order_partner, compensation_order_shop_offer_id::text,
                  compensation_order_shop_merchant_id::text,
                  compensation_order_shop_name, compensation_order_order_number,
                  compensation_order_order_number_key, compensation_order_raw,
                  admin_id, admin_name, idempotency_key, idempotency_effect_hash,
                  to_char(created_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS created_at_utc,
                  to_char(updated_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS updated_at_utc,
                  stored_absent_keys, stored_null_keys, extra`,
        );
      } catch (err) {
        if (isPgUniqueViolation(err)) {
          throw duplicateInTx(tx, err);
        }
        throw err;
      }
      if (!inserted) {
        throw new Error('Failed to create wallet adjustment row.');
      }
      const mappedAdj = mapPgWalletAdjustmentRow(inserted);
      await this.recordAdminActivityInTx(
        {
          actor_type: 'admin',
          actor_id: params.actor.id,
          actor_label: params.actor.label,
          action: 'conversion.reward_granted',
          entity_type: 'wallet_adjustment',
          entity_id: inserted.id,
          summary: `Granted ${params.amount} ${currency} ${params.fields.reward_kind}`,
          metadata: {
            record: 'wallet_adjustment',
            adjustment_id: inserted.id,
            user_id: params.userId,
            reward_kind: params.fields.reward_kind,
            reason: params.fields.reason,
            reference: params.fields.reference ?? null,
            ...(params.notForOrder ? { not_for_order: true } : {}),
            amount: params.amount,
            currency,
          },
        },
        tx,
      );
      await this.recordPayoutInPg('walletadjustments', mappedAdj, exec);
      return mappedAdj;
    });

    return { ...adjustment, record: 'wallet_adjustment' };
  }

  async findQuestById(
    questId: string,
  ): Promise<Record<string, unknown> | null> {
    const qHex = toPgHexId(questId);
    if (!qHex) return null;
    const row = await this.db.queryOne<QuestSqlRow>(
      pgSql`SELECT
              id, name, title, reward_model, quest_type, status,
              to_char(start_date AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS start_date_utc,
              to_char(end_date AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS end_date_utc,
              reward_status, reward_distribution_mode, reward_distribution_delay_days,
              to_char(reward_distribution_scheduled_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS reward_distribution_scheduled_at_utc,
              legacy_payout_reconciliation_status,
              legacy_payout_reconciliation_version,
              legacy_payout_config_checksum,
              to_char(legacy_rank_payout_completed_at AT TIME ZONE 'UTC', ${UTC_ISO_FMT}) AS legacy_rank_payout_completed_at_utc,
              rewards, tasks, extra
            FROM ${this.questsTable}
            WHERE id = ${qHex}
            LIMIT 1`,
    );
    return row ? mapPgQuestRow(row) : null;
  }

  async findExistingQuestRankPrizeConversion(params: {
    payoutKey: string;
    questId: string;
    rank: number;
    userId: string;
  }): Promise<Record<string, unknown> | null> {
    const uHex = toPgHexId(params.userId);
    const row = await this.db.queryOne<ConversionSqlRow>(
      pgSql`SELECT ${CONVERSION_SELECT_COLS}
            FROM ${this.conversionsTable}
            WHERE quest_payout_key = ${params.payoutKey}
               OR (
                 offer_name = 'reward_conversion_quest'
                 AND quest_synthetic_reward IS TRUE
                 AND conversion_status = 'approved'
                 AND adv_sub3 = ${params.questId}
                 AND adv_sub5 = ${String(params.rank)}
               )
               ${
                 uHex
                   ? pgSql`OR (
                       offer_name = 'reward_conversion_quest'
                       AND quest_synthetic_reward IS TRUE
                       AND conversion_status = 'approved'
                       AND adv_sub3 = ${params.questId}
                       AND user_id = ${uHex}
                     )`
                   : pgSql``
               }
            LIMIT 1`,
    );
    return row ? mapPgConversionBase(row) : null;
  }
}

void createHash;
