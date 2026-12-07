import { randomBytes } from 'node:crypto';

import {
  pgJoin,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import {
  isAccountClosed,
  isAccountDisabled,
  isWalletFrozen,
} from 'src/admin/wallets/frozen-wallet-refusal';
import {
  CANONICAL_APPROVED_CONVERSION_STATUS,
  canonicalConversionStatus,
  isRejectedConversionStatus,
} from 'src/common/conversion-status';
import { isPartnerPaidConversion } from 'src/common/partner-paid';
import { hasOpenPartnerReversal } from 'src/common/partner-reversal';
import {
  LEGACY_PURCHASE_RECONCILIATION_VERSION,
  LegacyPurchasePort,
  type LegacyPurchaseRow,
  type MemberCreditStateRow,
  type PurchaseAmountFreeze,
  type PurchaseCompletion,
  type PurchaseHold,
  type PurchaseReversalClaim,
} from 'src/tasks/legacy-purchase.port';
import { legacySyntheticConversionId } from 'src/tasks/legacy-reward-identity';
import {
  conversionConfiguredMaxCap,
  type OfferMaxCapIndex,
} from 'src/withdraw/conversion-offer-identity.util';
import {
  referralFriendOf,
  resolveConversionUserId,
} from 'src/withdraw/conversion-user-id.util';
import { lineEffectHash } from 'src/withdraw/partner-reversal-line';
import { purchaseTermsFieldsOf } from 'src/withdraw/withdraw-conversion-cap';
import { REFERRAL_BONUS_OFFER_NAME } from 'src/withdraw/synthetic-payout-conversion';

import {
  DailyPointsPort,
  type PurchaseAwardWindow,
  type PurchasePayableStamp,
  type PurchasePointsScan,
  type ReferralBonusAttempt,
  type ReferralBonusClawbackCallbacks,
  type ReferralBonusClawbackRun,
  type ReferralBonusSettleCallbacks,
  type ReferralBonusSettleRun,
} from './daily-points.port';
import {
  CONVERSION_SELECT_COLUMNS,
  DAY_MS,
  HEX_24_RE,
  buildApprovalOrPurchaseWindowClause,
  buildPurchaseScanWindowClause,
  coerceDate,
  excludeSyntheticPayoutConversionsClause,
  loadOfferMaxCapIndexPg,
  parsePgNumber,
  readFriendOrdersByPayoutKeyPg,
  resolveRefereePg,
  rowToConversion,
  upsertPayoutRecordByConversionIdPg,
  upsertPayoutRecordFromConversionPg,
  type PgRow,
} from './daily-points-pg.helpers';
import { PURCHASE_BALANCE_ONLY_ACTION } from './purchase-balance-only';
import {
  REFERRAL_BONUS_DEFAULT_PERCENT,
  referralBonusSourcePayoutKey,
} from './referral-bonus';
import {
  referralBonusClawbackMode,
  restoreVerdictFor,
  takeBackVerdictFor,
  type ReferralBonusClawbackReport,
} from './referral-bonus-clawback';
import {
  friendNetCashbackFrom,
  type FriendCashbackSource,
  type ReferralBonusHookInput,
} from './referral-bonus-hook';
import { conversionApprovedAt } from './referral-bonus-launch';
import {
  friendOrderFor,
  referralBonusSettleMode,
  type ReferralBonusSettleReport,
} from './referral-bonus-settle';
import { REFERRAL_BONUS_PARTNER_PAID_FROM } from './referral-bonus-state';
import {
  REFERRAL_DISPATCH_MAX_ATTEMPTS,
  REFERRAL_DISPATCH_SWEEP_LIMIT,
  planReferralBonusSweep,
  referralDispatchErrorKind,
} from './referral-bonus-sweep';
import {
  awardReferralBonusForConversion,
  type ReferralBonusResult,
  type ReferrerCashCredit,
} from './referral-bonus-writer';

type StoredConversionRow = Awaited<
  ReturnType<DailyPointsPort['purchasesToMakePayable']>
>[number];
type PurchasePointsCollaborators = Parameters<
  DailyPointsPort['awardPurchasePoints']
>[1];
type PurchasePointsOutcome = Awaited<
  ReturnType<DailyPointsPort['awardPurchasePoints']>
>;
type ReferralBonusCallbacks = Parameters<
  DailyPointsPort['referralBonusHook']
>[0];
type ReferralRewardSettingsReader = Parameters<
  DailyPointsPort['referralBonusPercent']
>[0];

const CLAWBACK_ADMIN_ID = 'system:referral-bonus-reversal';
const CLAWBACK_ADMIN_NAME = 'Referral bonus clawback (automatic)';
const CLAWBACK_BRAND = 'Referral bonus';
const SETTLE_PAGE_SIZE = 200;
const SETTLE_MAX_PAGES = 50;

const CONVERSION_STAMP_COLUMNS = new Set<string>([
  'legacy_point_reconciliation_status',
  'legacy_point_reconciliation_version',
  'legacy_point_payout_key',
  'legacy_point_reconciled_at',
  'legacy_point_balance_only',
  'referral_bonus_dispatch_status',
  'referral_bonus_dispatch_outcome',
  'referral_bonus_dispatch_settled_at',
  'referral_bonus_dispatch_attempts',
  'referral_bonus_dispatch_last_error',
  'referral_bonus_dispatch_next_attempt_at',
  'referral_bonus_dispatch_percent',
]);

function clearConversionMarkersSql(
  clearedKeys: readonly string[],
): PgSqlFragment {
  const keys = [...clearedKeys];
  return pgSql`stored_null_keys = ARRAY(
    SELECT k FROM unnest(COALESCE(stored_null_keys, ARRAY[]::text[])) AS k
    WHERE NOT (k = ANY(${keys}::text[]))
  ),
  stored_absent_keys = ARRAY(
    SELECT k FROM unnest(COALESCE(stored_absent_keys, ARRAY[]::text[])) AS k
    WHERE NOT (k = ANY(${keys}::text[]))
  ),
  extra = CASE WHEN extra IS NULL THEN NULL ELSE extra - ${keys}::text[] END`;
}

function emptySettleReport(): ReferralBonusSettleReport {
  return {
    scanned: 0,
    promoted: 0,
    voided: 0,
    waiting: 0,
    unmatched: 0,
    lost: 0,
    failed: 0,
    repaired: 0,
    capped: false,
    wouldPromote: 0,
    wouldVoid: 0,
  };
}

function emptyClawbackReport(): ReferralBonusClawbackReport {
  return {
    scanned: 0,
    tookBack: 0,
    restored: 0,
    slotsFreed: 0,
    waiting: 0,
    unmatched: 0,
    skipped: 0,
    lost: 0,
    failed: 0,
    capped: false,
    wouldTakeBack: 0,
    wouldRestore: 0,
    notifyFailed: 0,
  };
}

function referralBonusMintStatus(mintedAt: Date): 'pending' | 'approved' {
  return mintedAt.getTime() >= REFERRAL_BONUS_PARTNER_PAID_FROM.getTime()
    ? 'pending'
    : 'approved';
}

function settleVerdictFor(
  source: Record<string, unknown>,
):
  | { action: 'promote' }
  | { action: 'void'; reason: string }
  | { action: 'hold' } {
  if (isRejectedConversionStatus(source.conversion_status)) {
    const word = String(source.conversion_status).trim().toLowerCase();
    return { action: 'void', reason: `source_${word}` };
  }
  if (hasOpenPartnerReversal(source)) {
    return { action: 'hold' };
  }
  if (
    canonicalConversionStatus(source.conversion_status) ===
      CANONICAL_APPROVED_CONVERSION_STATUS &&
    isPartnerPaidConversion(source)
  ) {
    return { action: 'promote' };
  }
  return { action: 'hold' };
}

export class PgDailyLegacyPurchasePort extends LegacyPurchasePort {
  constructor(
    private readonly db: PgQueryExecutor,
    private readonly conversionsTable: PgRawSql,
    private readonly usersTable: PgRawSql,
  ) {
    super();
  }

  async memberCreditState(
    userId: string,
  ): Promise<MemberCreditStateRow | null> {
    if (!HEX_24_RE.test(userId)) return null;
    const row = await this.db.queryOne<{
      id: string;
      disabled: boolean | null;
      disabled_text: string | null;
      anonymized_at: Date | string | null;
      deletion_scheduled_for: Date | string | null;
      wallet_frozen: boolean | null;
    }>(
      pgSql`SELECT id, disabled, disabled_text, anonymized_at,
                   deletion_scheduled_for, wallet_frozen
            FROM ${this.usersTable}
            WHERE id = ${userId.toLowerCase()}
            LIMIT 1`,
    );
    if (!row) return null;
    return {
      _id: row.id,
      disabled: row.disabled_text ?? row.disabled ?? undefined,
      wallet_frozen: row.wallet_frozen ?? undefined,
      anonymized_at: coerceDate(row.anonymized_at) ?? undefined,
      deletion_scheduled_for:
        coerceDate(row.deletion_scheduled_for) ?? undefined,
    };
  }

  async recordPurchaseHold(hold: PurchaseHold): Promise<void> {
    const idHex = String(hold.id).toLowerCase();
    const heldAtIso = hold.heldAt.toISOString();
    await this.db.execute(
      pgSql`UPDATE ${this.conversionsTable}
            SET purchase_points_held_at = CASE
                  WHEN purchase_points_held_at IS NULL
                    OR purchase_points_held_at > ${heldAtIso}::timestamptz
                    THEN ${heldAtIso}::timestamptz
                  ELSE purchase_points_held_at
                END,
                purchase_points_hold_reason = ${hold.reason},
                updated_at = NOW(),
                ${clearConversionMarkersSql([
                  'purchase_points_held_at',
                  'purchase_points_hold_reason',
                  'updated_at',
                  'updatedAt',
                ])}
            WHERE id = ${idHex}
              AND (add_point IS NOT TRUE)
              AND legacy_point_reconciliation_status = 'ready'
              AND legacy_point_payout_key = ${hold.payoutKey}`,
    );
  }

  async freezePurchaseAmount(
    freeze: PurchaseAmountFreeze,
  ): Promise<'frozen' | 'lost'> {
    const idHex = String(freeze.id).toLowerCase();
    const updatedCount = await this.db.execute(
      pgSql`UPDATE ${this.conversionsTable}
            SET legacy_point_amount = ${String(freeze.amount)}::numeric,
                legacy_point_amount_is_null = NULL,
                updated_at = NOW(),
                ${clearConversionMarkersSql([
                  'legacy_point_amount',
                  'updated_at',
                  'updatedAt',
                ])}
            WHERE id = ${idHex}
              AND legacy_point_reconciliation_status = 'ready'
              AND legacy_point_reconciliation_version = ${LEGACY_PURCHASE_RECONCILIATION_VERSION}
              AND legacy_point_payout_key = ${freeze.payoutKey}
              AND legacy_point_amount IS NULL
              AND (legacy_point_amount_is_null IS NOT TRUE)`,
    );
    return updatedCount === 1 ? 'frozen' : 'lost';
  }

  async purchaseRow(id: unknown): Promise<LegacyPurchaseRow | null> {
    const idHex = String(id).toLowerCase();
    const row = await this.db.queryOne<PgRow>(
      pgSql`SELECT ${CONVERSION_SELECT_COLUMNS}
            FROM ${this.conversionsTable}
            WHERE id = ${idHex}
            LIMIT 1`,
    );
    return row ? (rowToConversion(row) as LegacyPurchaseRow) : null;
  }

  async completePurchase(
    completion: PurchaseCompletion,
  ): Promise<'completed' | 'lost'> {
    const idHex = String(completion.id).toLowerCase();
    const completedIso = completion.completedAt.toISOString();
    const bonus = completion.referralBonus;
    const pinnedPercentSql =
      bonus && bonus.pinnedPercent !== undefined
        ? pgSql`, referral_bonus_dispatch_percent = ${String(bonus.pinnedPercent)}::numeric`
        : pgSql``;
    const bonusSetSql = bonus
      ? pgSql`, referral_bonus_dispatch_status = 'pending',
               referral_bonus_dispatch_status_kind = NULL,
               referral_bonus_dispatch_status_raw = NULL,
               referral_bonus_dispatch_attempts = 0
               ${pinnedPercentSql}`
      : pgSql``;

    const updatedCount = await this.db.execute(
      pgSql`UPDATE ${this.conversionsTable}
            SET add_point = true,
                add_point_raw = NULL,
                legacy_point_reconciliation_status = 'completed',
                legacy_point_completed_at = ${completedIso}::timestamptz
                ${bonusSetSql},
                updated_at = NOW(),
                ${clearConversionMarkersSql([
                  'add_point',
                  'legacy_point_reconciliation_status',
                  'legacy_point_completed_at',
                  'referral_bonus_dispatch_status',
                  'referral_bonus_dispatch_attempts',
                  'referral_bonus_dispatch_percent',
                  'updated_at',
                  'updatedAt',
                ])}
            WHERE id = ${idHex}
              AND legacy_point_reconciliation_status = 'ready'
              AND legacy_point_reconciliation_version = ${LEGACY_PURCHASE_RECONCILIATION_VERSION}
              AND legacy_point_payout_key = ${completion.payoutKey}
              AND legacy_point_amount = ${String(completion.amount)}::numeric
              AND (legacy_point_amount_is_null IS NOT TRUE)`,
    );
    return updatedCount === 0 ? 'lost' : 'completed';
  }

  async recordReferralBonusDispatch(
    id: unknown,
    plan: ReferralBonusAttempt,
  ): Promise<void> {
    await applyReferralBonusAttemptPg(this.db, this.conversionsTable, id, plan);
  }

  async claimReversal(
    claim: PurchaseReversalClaim,
  ): Promise<'claimed' | 'lost'> {
    const idHex = String(claim.id).toLowerCase();
    const reversedIso = claim.reversedAt.toISOString();
    const updatedCount = await this.db.execute(
      pgSql`UPDATE ${this.conversionsTable}
            SET legacy_point_reconciliation_status = 'quarantined',
                legacy_point_reversal_key = ${claim.reversalKey},
                legacy_point_reversed_at = ${reversedIso}::timestamptz,
                updated_at = NOW(),
                ${clearConversionMarkersSql([
                  'legacy_point_reconciliation_status',
                  'legacy_point_reversal_key',
                  'legacy_point_reversed_at',
                  'updated_at',
                  'updatedAt',
                ])}
            WHERE id = ${idHex}
              AND legacy_point_reconciliation_status = 'completed'
              AND add_point = true
              AND add_point_raw IS NULL
              AND conversion_status = ${claim.conversionStatus}
              AND legacy_point_amount = ${String(claim.amount)}::numeric
              AND legacy_point_payout_key = ${claim.payoutKey}`,
    );
    return updatedCount === 0 ? 'lost' : 'claimed';
  }
}

async function applyReferralBonusAttemptPg(
  db: PgQueryExecutor,
  conversionsTable: PgRawSql,
  id: unknown,
  plan: ReferralBonusAttempt,
): Promise<void> {
  const idHex = String(id).toLowerCase();
  const assignments: PgSqlFragment[] = [];
  const clearedKeys: string[] = ['updated_at', 'updatedAt'];
  const $set = (plan.$set ?? {}) as Record<string, unknown>;

  if ('referral_bonus_dispatch_status' in $set) {
    clearedKeys.push('referral_bonus_dispatch_status');
    assignments.push(
      pgSql`referral_bonus_dispatch_status = ${($set.referral_bonus_dispatch_status as string | null) ?? null}`,
      pgSql`referral_bonus_dispatch_status_kind = NULL`,
      pgSql`referral_bonus_dispatch_status_raw = NULL`,
    );
  }
  if ('referral_bonus_dispatch_outcome' in $set) {
    clearedKeys.push('referral_bonus_dispatch_outcome');
    assignments.push(
      pgSql`referral_bonus_dispatch_outcome = ${($set.referral_bonus_dispatch_outcome as string | null) ?? null}`,
    );
  }
  if ('referral_bonus_dispatch_settled_at' in $set) {
    clearedKeys.push('referral_bonus_dispatch_settled_at');
    const val = coerceDate($set.referral_bonus_dispatch_settled_at);
    assignments.push(
      val
        ? pgSql`referral_bonus_dispatch_settled_at = ${val.toISOString()}::timestamptz`
        : pgSql`referral_bonus_dispatch_settled_at = NULL`,
    );
  }
  if ('referral_bonus_dispatch_last_error' in $set) {
    clearedKeys.push('referral_bonus_dispatch_last_error');
    assignments.push(
      pgSql`referral_bonus_dispatch_last_error = ${($set.referral_bonus_dispatch_last_error as string | null) ?? null}`,
    );
  }
  if ('referral_bonus_dispatch_next_attempt_at' in $set) {
    clearedKeys.push('referral_bonus_dispatch_next_attempt_at');
    const val = coerceDate($set.referral_bonus_dispatch_next_attempt_at);
    assignments.push(
      val
        ? pgSql`referral_bonus_dispatch_next_attempt_at = ${val.toISOString()}::timestamptz`
        : pgSql`referral_bonus_dispatch_next_attempt_at = NULL`,
    );
  }

  const attemptsInc = (
    plan.$inc as { referral_bonus_dispatch_attempts?: unknown } | undefined
  )?.referral_bonus_dispatch_attempts;
  if (typeof attemptsInc === 'number' && Number.isInteger(attemptsInc)) {
    clearedKeys.push('referral_bonus_dispatch_attempts');
    assignments.push(
      pgSql`referral_bonus_dispatch_attempts = COALESCE(referral_bonus_dispatch_attempts, 0) + ${attemptsInc}`,
    );
  }

  assignments.push(pgSql`updated_at = NOW()`);
  assignments.push(clearConversionMarkersSql(clearedKeys));

  const setClause = pgJoin(assignments, ', ');
  await db.execute(
    pgSql`UPDATE ${conversionsTable}
          SET ${setClause}
          WHERE id = ${idHex}`,
  );
}

/**
 * `DailyPointsPort` on PostgreSQL through direct `pg` (`pg-sql.ts`), backed by
 * `conversions` (`0006`/`0055`/`0059`), `users` (`0005`/`0055`), `fee_rates`
 * (`0034`/`0055`), `referralpayouts` (`0057`), `offers` (`0033`),
 * `wallet_adjustments` (`0007`), and `payout_records` (`0009`).
 */
export class PostgresDailyPointsAdapter extends DailyPointsPort {
  private readonly db: PgQueryExecutor;
  private readonly conversionsTable: PgRawSql;
  private readonly usersTable: PgRawSql;
  private readonly feeRatesTable: PgRawSql;
  private readonly referralPayoutsTable: PgRawSql;
  private readonly offersTable: PgRawSql;
  private readonly walletAdjustmentsTable: PgRawSql;
  private readonly payoutRecordsTable: PgRawSql;
  private readonly hasOffers: boolean;
  private readonly hasWalletLines: boolean;
  private readonly legacyPurchasePort: PgDailyLegacyPurchasePort;

  constructor(
    connection: PgConnection,
    schema?: string,
    options?: { hasOffers?: boolean; hasWalletLines?: boolean },
  ) {
    super();
    this.db = toPgExecutor(connection);
    this.conversionsTable = pgTable('conversions', schema);
    this.usersTable = pgTable('users', schema);
    this.feeRatesTable = pgTable('fee_rates', schema);
    this.referralPayoutsTable = pgTable('referralpayouts', schema);
    this.offersTable = pgTable('offers', schema);
    this.walletAdjustmentsTable = pgTable('wallet_adjustments', schema);
    this.payoutRecordsTable = pgTable('payout_records', schema);
    this.hasOffers = options?.hasOffers ?? true;
    this.hasWalletLines = options?.hasWalletLines ?? true;
    this.legacyPurchasePort = new PgDailyLegacyPurchasePort(
      this.db,
      this.conversionsTable,
      this.usersTable,
    );
  }

  async purchasesToMakePayable(
    window: PurchaseAwardWindow,
  ): Promise<StoredConversionRow[]> {
    const wholeDays = Math.max(1, Math.floor(window.windowDays));
    const cutoffIso = new Date(
      window.now.getTime() - wholeDays * DAY_MS,
    ).toISOString();
    const nowIso = window.now.toISOString();
    const windowClause = buildApprovalOrPurchaseWindowClause(cutoffIso, nowIso);

    const rows = await this.db.query<PgRow>(
      pgSql`SELECT ${CONVERSION_SELECT_COLUMNS}
            FROM ${this.conversionsTable} c
            WHERE c.conversion_status IN ('approved', 'paid')
              AND c.conversion_status_raw IS NULL
              AND (c.add_point IS NOT TRUE)
              AND c.add_point_raw IS NULL
              AND (c.payout_kind IS NULL OR c.payout_kind = 'number')
              AND NOT ('payout' = ANY(COALESCE(c.stored_absent_keys, ARRAY[]::text[])))
              AND c.payout::numeric > 0
              AND (
                c.legacy_point_reconciliation_status IS NULL
                OR c.legacy_point_reconciliation_status <> 'ready'
              )
              AND ${windowClause}`,
    );
    return rows.map((row) => rowToConversion(row) as StoredConversionRow);
  }

  async makePurchasePayable(
    id: unknown,
    stamp: PurchasePayableStamp,
  ): Promise<void> {
    const idHex = String(id).toLowerCase();
    const assignments: PgSqlFragment[] = [];
    const clearedKeys: string[] = ['updated_at', 'updatedAt'];

    for (const [key, value] of Object.entries(stamp)) {
      if (!CONVERSION_STAMP_COLUMNS.has(key)) continue;
      clearedKeys.push(key);
      // Static allowlisted column name
      const colIdent =
        key === 'legacy_point_reconciliation_status'
          ? pgSql`legacy_point_reconciliation_status`
          : key === 'legacy_point_reconciliation_version'
            ? pgSql`legacy_point_reconciliation_version`
            : key === 'legacy_point_payout_key'
              ? pgSql`legacy_point_payout_key`
              : key === 'legacy_point_reconciled_at'
                ? pgSql`legacy_point_reconciled_at`
                : key === 'legacy_point_balance_only'
                  ? pgSql`legacy_point_balance_only`
                  : null;
      if (!colIdent) continue;
      if (value === null || value === undefined) {
        assignments.push(pgSql`${colIdent} = NULL`);
      } else if (key === 'legacy_point_reconciled_at') {
        const dt = coerceDate(value);
        assignments.push(
          dt
            ? pgSql`${colIdent} = ${dt.toISOString()}::timestamptz`
            : pgSql`${colIdent} = NULL`,
        );
      } else if (key === 'legacy_point_reconciliation_version') {
        assignments.push(pgSql`${colIdent} = ${Number(value)}`);
      } else if (key === 'legacy_point_balance_only') {
        assignments.push(pgSql`${colIdent} = ${Boolean(value)}`);
      } else {
        assignments.push(pgSql`${colIdent} = ${String(value)}`);
      }
    }

    if (assignments.length === 0) return;

    assignments.push(pgSql`updated_at = NOW()`);
    assignments.push(clearConversionMarkersSql(clearedKeys));

    const setClause = pgJoin(assignments, ', ');
    await this.db.execute(
      pgSql`UPDATE ${this.conversionsTable}
            SET ${setClause}
            WHERE id = ${idHex}
              AND (add_point IS NOT TRUE)
              AND (
                legacy_point_reconciliation_status IS NULL
                OR legacy_point_reconciliation_status <> 'quarantined'
              )`,
    );
  }

  async purchasesDueForPoints(
    scan: PurchasePointsScan,
  ): Promise<StoredConversionRow[]> {
    const windowClause = buildPurchaseScanWindowClause(scan);

    const rows = await this.db.query<PgRow>(
      pgSql`SELECT ${CONVERSION_SELECT_COLUMNS}
            FROM ${this.conversionsTable} c
            WHERE c.conversion_status IN ('approved', 'paid')
              AND c.conversion_status_raw IS NULL
              AND (c.add_point IS NOT TRUE)
              AND c.add_point_raw IS NULL
              AND (c.payout_kind IS NULL OR c.payout_kind = 'number')
              AND NOT ('payout' = ANY(COALESCE(c.stored_absent_keys, ARRAY[]::text[])))
              AND c.payout::numeric > 0
              AND c.legacy_point_reconciliation_status = 'ready'
              AND c.legacy_point_reconciliation_version = ${LEGACY_PURCHASE_RECONCILIATION_VERSION}
              AND c.legacy_point_payout_key IS NOT NULL
              AND c.legacy_point_payout_key > ''
              AND NOT (COALESCE(c.extra, '{}'::jsonb) ? 'legacy_point_payout_key')
              AND ${excludeSyntheticPayoutConversionsClause()}
              AND (
                (
                  c.user_id IS NOT NULL
                  AND NOT ('user_id' = ANY(COALESCE(c.stored_null_keys, ARRAY[]::text[])))
                  AND NOT ('user_id' = ANY(COALESCE(c.stored_absent_keys, ARRAY[]::text[])))
                )
                OR (c.aff_sub1 IS NOT NULL AND c.aff_sub1 ~ '^user_id:.+')
              )
              AND (
                ${windowClause}
                OR (
                  c.purchase_points_held_at IS NOT NULL
                  AND NOT ('purchase_points_held_at' = ANY(COALESCE(c.stored_null_keys, ARRAY[]::text[])))
                )
              )`,
    );
    return rows.map((row) => rowToConversion(row) as StoredConversionRow);
  }

  async offerMaxCaps(
    conversions: readonly Record<string, unknown>[],
    warn: (message: string) => void,
  ): Promise<OfferMaxCapIndex | undefined> {
    if (!this.hasOffers) return undefined;
    try {
      return await loadOfferMaxCapIndexPg(
        this.db,
        this.offersTable,
        conversions,
      );
    } catch (error) {
      warn(
        `Offer Max cap lookup failed; partner referral bonuses wait for the sweep: ${referralDispatchErrorKind(error)}`,
      );
      return undefined;
    }
  }

  referralBonusHook(callbacks: ReferralBonusCallbacks) {
    return async (
      input: ReferralBonusHookInput,
    ): Promise<ReferralBonusResult> => {
      const settings = callbacks.rewardSettings
        ? await callbacks.rewardSettings()
        : undefined;
      const enabled = settings ? settings.referral_bonus_paused !== true : true;
      if (!enabled) return { status: 'disabled' };

      const referee = await resolveRefereePg(
        this.db,
        this.usersTable,
        input.refereeUserId,
      );
      if (!referee.referrerId) return { status: 'no_referrer' };
      if (referee.bonusStamp === false) return { status: 'ineligible' };
      if (referee.bonusStamp !== true) return { status: 'awaiting_stamp' };

      const feeRow = await this.db.queryOne<{
        system: string | number | null;
        max_cap: string | number | null;
        referral_bonus_percent: string | number | null;
        referral_bonus_percent_kind: string | null;
      }>(
        pgSql`SELECT system, max_cap, referral_bonus_percent, referral_bonus_percent_kind
              FROM ${this.feeRatesTable}
              LIMIT 1`,
      );

      const fee = feeRow
        ? {
            system: parsePgNumber(feeRow.system) ?? feeRow.system,
            max_cap: parsePgNumber(feeRow.max_cap) ?? feeRow.max_cap,
          }
        : null;

      const cashbackSource: FriendCashbackSource = {
        sourceRawPayout: input.sourceRawPayout,
        sourceMaxCap: input.sourceMaxCap(),
        sourceDatetimeConversion: input.sourceDatetimeConversion,
        sourceFirstStoredAt: input.sourceFirstStoredAt,
        sourcePurchaseTerms: input.sourcePurchaseTerms,
      };
      const sourceNetCashback = friendNetCashbackFrom(fee, cashbackSource);

      const maxCap = settings?.inviter_max_cap;
      const maxConversions = settings?.inviter_max_conversions;
      const hasBonusPeriod =
        settings &&
        (settings.bonus_period_starts_at !== null ||
          settings.bonus_period_ends_at !== null ||
          settings.bonus_period_max_conversions !== null ||
          settings.bonus_period_max_cap !== null);

      const mintedAt = new Date();
      const sameAsSet = new Set<string>([
        input.refereeUserId,
        ...(input.refereeSameAs ?? []),
        referee.refereeKeptId,
      ]);

      const result = await awardReferralBonusForConversion(
        {
          refereeUserId: input.refereeUserId,
          refereeSameAs: [...sameAsSet],
          sourceRawPayout: input.sourceRawPayout,
          sourceNetCashback,
          sourceCurrency: input.sourceCurrency,
          sourceConversionId: input.sourceConversionId,
          sourcePayoutKey: input.sourcePayoutKey,
          sourceApprovedAt: input.sourceApprovedAt,
          friendJoinedAt: referee.joinedAt,
        },
        {
          enabled: true,
          referrerLookup: async () => referee.referrerId,
          feeRatePercentProvider: async () => {
            if (
              typeof input.percentOverride === 'number' &&
              Number.isFinite(input.percentOverride)
            ) {
              return input.percentOverride;
            }
            if (
              settings &&
              typeof settings.inviter_reward_percent === 'number' &&
              Number.isFinite(settings.inviter_reward_percent)
            ) {
              return settings.inviter_reward_percent;
            }
            if (feeRow?.referral_bonus_percent_kind === 'null') {
              return REFERRAL_BONUS_DEFAULT_PERCENT;
            }
            const pct = parsePgNumber(feeRow?.referral_bonus_percent);
            return pct !== null ? pct : REFERRAL_BONUS_DEFAULT_PERCENT;
          },
          maxCapProvider:
            typeof maxCap === 'number' && Number.isFinite(maxCap)
              ? async () => maxCap
              : undefined,
          maxConversionsProvider:
            typeof maxConversions === 'number' &&
            Number.isInteger(maxConversions) &&
            maxConversions > 0
              ? async () => maxConversions
              : undefined,
          programmeStartedAt:
            settings?.inviter_bonus_started_at !== undefined
              ? async () => settings.inviter_bonus_started_at ?? null
              : undefined,
          bonusPeriodProvider: hasBonusPeriod
            ? async () => ({
                startsAt: settings!.bonus_period_starts_at,
                endsAt: settings!.bonus_period_ends_at,
                maxConversions: settings!.bonus_period_max_conversions,
                maxCap: settings!.bonus_period_max_cap,
              })
            : undefined,
          paidBonusCountForReferee: async (
            refereeUserId,
            excludeConversionId,
          ) => {
            const ids = [...new Set([refereeUserId, ...sameAsSet])].map((x) =>
              x.toLowerCase(),
            );
            const row = await this.db.queryOne<{ cnt: number }>(
              pgSql`SELECT COUNT(*)::int AS cnt
                    FROM ${this.referralPayoutsTable}
                    WHERE referee_id = ANY(${ids}::text[])
                      AND source_conversion_id <> ${String(excludeConversionId)}::bigint
                      AND voided_at IS NULL`,
            );
            return row?.cnt ?? 0;
          },
          referralPayoutModel: {
            updateOne: async (_filter, update) => {
              const setOnInsert = ((
                update as { $setOnInsert?: Record<string, unknown> }
              ).$setOnInsert ?? {}) as Record<string, unknown>;
              const id = randomBytes(12).toString('hex');
              const createdIso =
                coerceDate(setOnInsert.createdAt)?.toISOString() ??
                mintedAt.toISOString();
              const inserted = await this.db.queryOne<{ id: string }>(
                pgSql`INSERT INTO ${this.referralPayoutsTable} (
                        id, referrer_id, referee_id, source_conversion_id,
                        source_payout_key, source_amount, source_net_cashback,
                        percent, bonus_amount, idempotency_key,
                        created_at, updated_at
                      ) VALUES (
                        ${id},
                        ${String(setOnInsert.referrer_id).toLowerCase()},
                        ${String(setOnInsert.referee_id).toLowerCase()},
                        ${String(setOnInsert.source_conversion_id)}::bigint,
                        ${String(setOnInsert.source_payout_key)},
                        ${String(setOnInsert.source_amount)}::numeric,
                        ${setOnInsert.source_net_cashback !== undefined && setOnInsert.source_net_cashback !== null ? String(setOnInsert.source_net_cashback) : null}::numeric,
                        ${String(setOnInsert.percent)}::numeric,
                        ${String(setOnInsert.bonus_amount)}::numeric,
                        ${String(setOnInsert.idempotency_key)},
                        ${createdIso}::timestamptz,
                        ${createdIso}::timestamptz
                      )
                      ON CONFLICT (idempotency_key) DO NOTHING
                      RETURNING id`,
              );
              return { upsertedCount: inserted ? 1 : 0 };
            },
          },
          creditReferrerCash: async (credit: ReferrerCashCredit) => {
            const id = randomBytes(12).toString('hex');
            const convId = legacySyntheticConversionId(credit.idempotencyKey);
            const status = referralBonusMintStatus(mintedAt);
            const referrerIdHex = credit.referrerUserId.toLowerCase();
            const mintedIso = mintedAt.toISOString();
            await this.db.execute(
              pgSql`INSERT INTO ${this.conversionsTable} (
                      id, conversion_id, provider_conversion_id,
                      referral_bonus_payout_key, offer_id, offer_name,
                      merchant_id, user_id, aff_sub1, conversion_status,
                      datetime_conversion, currency, payout, sale_amount,
                      base_payout, bonus_payout, source, adv_sub1,
                      referral_bonus_source_conversion_id,
                      created_at, updated_at
                    ) VALUES (
                      ${id},
                      ${String(convId)}::bigint,
                      ${credit.idempotencyKey},
                      ${credit.idempotencyKey},
                      0::bigint,
                      ${REFERRAL_BONUS_OFFER_NAME},
                      0::bigint,
                      ${referrerIdHex},
                      ${`user_id:${credit.referrerUserId}`},
                      ${status},
                      ${mintedIso}::timestamptz,
                      ${credit.currency},
                      ${String(credit.amount)}::numeric,
                      0::numeric,
                      0::numeric,
                      0::numeric,
                      'involve',
                      ${`referral_bonus:source_conversion:${credit.sourceConversionId}`},
                      ${String(credit.sourceConversionId)}::bigint,
                      ${mintedIso}::timestamptz,
                      ${mintedIso}::timestamptz
                    )
                    ON CONFLICT (referral_bonus_payout_key)
                      WHERE (referral_bonus_payout_key IS NOT NULL)
                    DO NOTHING`,
            );
            await upsertPayoutRecordFromConversionPg(
              this.db,
              this.conversionsTable,
              this.payoutRecordsTable,
              credit.idempotencyKey,
            );
          },
        },
      );

      if (
        result.status === 'paid' &&
        referralBonusMintStatus(mintedAt) === 'approved'
      ) {
        if (callbacks.notify) {
          await Promise.resolve(
            callbacks.notify({
              userId: result.referrerId,
              amount: result.bonus,
              currency: input.sourceCurrency,
              idempotencyKey: result.idempotency_key,
            }),
          ).catch(() => undefined);
        }
        if (callbacks.onAttributed) {
          await Promise.resolve(
            callbacks.onAttributed({
              referrerId: result.referrerId,
              bonus: result.bonus,
              currency: input.sourceCurrency,
              idempotencyKey: result.idempotency_key,
            }),
          ).catch(() => undefined);
        }
      }

      return result;
    };
  }

  referralBonusPercent(
    rewardSettings: ReferralRewardSettingsReader,
  ): () => Promise<number> {
    return async () => {
      if (rewardSettings) {
        const settings = await rewardSettings();
        const value = settings?.inviter_reward_percent;
        if (typeof value === 'number' && Number.isFinite(value)) {
          return value;
        }
      }
      const row = await this.db.queryOne<{
        referral_bonus_percent: string | number | null;
        referral_bonus_percent_kind: string | null;
      }>(
        pgSql`SELECT referral_bonus_percent, referral_bonus_percent_kind
              FROM ${this.feeRatesTable}
              LIMIT 1`,
      );
      if (row?.referral_bonus_percent_kind === 'null') {
        return REFERRAL_BONUS_DEFAULT_PERCENT;
      }
      const pct = parsePgNumber(row?.referral_bonus_percent);
      return pct !== null ? pct : REFERRAL_BONUS_DEFAULT_PERCENT;
    };
  }

  async awardPurchasePoints(
    purchase: StoredConversionRow,
    collaborators: PurchasePointsCollaborators,
  ): Promise<PurchasePointsOutcome> {
    const conv = purchase as unknown as Record<string, unknown>;
    const payoutKey = conv.legacy_point_payout_key;
    if (
      conv.legacy_point_reconciliation_status !== 'ready' ||
      conv.legacy_point_reconciliation_version !==
        LEGACY_PURCHASE_RECONCILIATION_VERSION ||
      typeof payoutKey !== 'string' ||
      !payoutKey
    ) {
      throw new Error('Purchase conversion is not reconciled for payout');
    }
    const currency = String(conv.currency ?? '')
      .trim()
      .toUpperCase();
    if (currency !== 'THB' && currency !== 'USD') {
      throw new Error(
        `Purchase conversion currency ${currency} is unsupported`,
      );
    }

    const userId = resolveConversionUserId(
      conv as { user_id?: { toString(): string } | string; aff_sub1?: string },
    );
    const conversionId = Number(conv.conversion_id);

    if (
      await collaborators.pointService.hasOtherPurchaseCredit(
        userId,
        conversionId,
        payoutKey,
      )
    ) {
      return {
        payout_key: payoutKey,
        amount: null,
        skipped: 'legacy_point_exists',
      };
    }

    if (
      currency === 'USD' &&
      !(
        typeof collaborators.thbPerUsd === 'number' &&
        Number.isFinite(collaborators.thbPerUsd) &&
        collaborators.thbPerUsd > 0
      )
    ) {
      return {
        payout_key: payoutKey,
        amount: null,
        skipped: 'no_usd_rate',
      };
    }

    const member = await this.legacyPurchasePort.memberCreditState(userId);
    const holdReason = member
      ? isAccountClosed(member)
        ? 'closed'
        : isAccountDisabled(member)
          ? 'disabled'
          : isWalletFrozen(member)
            ? 'frozen'
            : null
      : null;
    if (holdReason) {
      let holdRecorded = false;
      try {
        await this.legacyPurchasePort.recordPurchaseHold({
          id: conv._id,
          payoutKey,
          reason: holdReason,
          heldAt: new Date(),
        });
        holdRecorded = true;
      } catch {
        holdRecorded = false;
      }
      return {
        payout_key: payoutKey,
        amount: null,
        skipped: 'member_on_hold',
        hold_reason: holdReason,
        hold_recorded: holdRecorded,
        member_id: userId,
      };
    }

    let amount = parsePgNumber(conv.legacy_point_amount);
    if (amount === null) {
      const sale = parsePgNumber(conv.sale_amount) ?? 0;
      const computed = Math.floor(
        currency === 'USD' ? sale * collaborators.thbPerUsd : sale,
      );
      if (!Number.isSafeInteger(computed) || computed < 0) {
        throw new Error('Purchase conversion Point amount is invalid');
      }
      const freeze = await this.legacyPurchasePort.freezePurchaseAmount({
        id: conv._id,
        payoutKey,
        amount: computed,
      });
      if (freeze === 'frozen') {
        amount = computed;
      } else {
        const winner = await this.legacyPurchasePort.purchaseRow(conv._id);
        if (!winner) throw new Error('Purchase conversion disappeared');
        if (
          winner.legacy_point_reconciliation_status !== 'ready' ||
          winner.legacy_point_reconciliation_version !==
            LEGACY_PURCHASE_RECONCILIATION_VERSION ||
          winner.legacy_point_payout_key !== payoutKey
        ) {
          throw new Error('Purchase conversion freeze fence was lost');
        }
        amount = parsePgNumber(winner.legacy_point_amount);
      }
    }
    if (amount === null || !Number.isSafeInteger(amount) || amount < 0) {
      throw new Error('Frozen purchase Point amount is invalid');
    }

    await collaborators.pointService.addPointsToUser(
      userId,
      amount,
      conversionId,
      conv.legacy_point_balance_only === true
        ? PURCHASE_BALANCE_ONLY_ACTION
        : undefined,
      payoutKey,
    );

    const pinnedPercent = collaborators.referralBonusPercent
      ? await collaborators.referralBonusPercent()
      : undefined;

    const completedAt = new Date();
    const completion = await this.legacyPurchasePort.completePurchase({
      id: conv._id,
      payoutKey,
      amount,
      completedAt,
      referralBonus: collaborators.referralBonus
        ? pinnedPercent === undefined
          ? {}
          : { pinnedPercent }
        : null,
    });
    if (completion === 'lost') {
      const winner = await this.legacyPurchasePort.purchaseRow(conv._id);
      if (
        winner?.legacy_point_reconciliation_status !== 'completed' ||
        winner?.add_point !== true
      ) {
        throw new Error('Purchase conversion completion fence was lost');
      }
      return { payout_key: payoutKey, amount };
    }

    if (collaborators.referralBonus) {
      const attemptNow = new Date();
      try {
        const result = await collaborators.referralBonus({
          ...(pinnedPercent === undefined
            ? {}
            : { percentOverride: pinnedPercent }),
          refereeUserId: referralFriendOf(
            conv as { merged_from_user_id?: unknown },
            userId,
          ),
          refereeSameAs: [userId],
          sourceRawPayout: parsePgNumber(conv.payout) ?? 0,
          sourceMaxCap: () =>
            conversionConfiguredMaxCap(
              conv as never,
              collaborators.offerMaxCaps,
            ),
          sourceDatetimeConversion: coerceDate(conv.datetime_conversion),
          sourceFirstStoredAt: coerceDate(conv.createdAt),
          sourcePurchaseTerms: purchaseTermsFieldsOf(conv as never),
          sourceCurrency: currency,
          sourceConversionId: conversionId,
          sourcePayoutKey: payoutKey,
          sourceApprovedAt: conversionApprovedAt(conv),
        });
        const outcomeStatus =
          result &&
          typeof result === 'object' &&
          'status' in result &&
          typeof (result as { status?: unknown }).status === 'string'
            ? (result as { status: string }).status
            : 'unknown';
        const plan = planReferralBonusSweep({
          outcome: outcomeStatus,
          attempts: 0,
          now: attemptNow,
        });
        await this.legacyPurchasePort
          .recordReferralBonusDispatch(conv._id, plan)
          .catch(() => undefined);
      } catch (error) {
        const plan = planReferralBonusSweep({
          failed: true,
          errorKind: referralDispatchErrorKind(error),
          attempts: 0,
          now: attemptNow,
        });
        await this.legacyPurchasePort
          .recordReferralBonusDispatch(conv._id, plan)
          .catch(() => undefined);
      }
    }

    return { payout_key: payoutKey, amount };
  }

  async owedReferralBonuses(
    now: Date,
    tried: ReadonlySet<string>,
  ): Promise<StoredConversionRow[]> {
    const nowIso = now.toISOString();
    const excludeIds = [...tried].map((id) => id.toLowerCase());
    const excludeClause =
      excludeIds.length > 0
        ? pgSql`AND NOT (c.id = ANY(${excludeIds}::text[]))`
        : pgSql``;

    const rows = await this.db.query<PgRow>(
      pgSql`SELECT ${CONVERSION_SELECT_COLUMNS}
            FROM ${this.conversionsTable} c
            WHERE c.conversion_status IN ('approved', 'paid')
              AND c.conversion_status_raw IS NULL
              AND c.add_point IS TRUE
              AND c.add_point_raw IS NULL
              AND c.legacy_point_reconciliation_status = 'completed'
              AND c.referral_bonus_dispatch_status IN ('pending', 'failed')
              AND c.referral_bonus_dispatch_status_raw IS NULL
              AND NOT ('referral_bonus_dispatch_attempts' = ANY(COALESCE(c.stored_null_keys, ARRAY[]::text[])))
              AND NOT (COALESCE(c.extra, '{}'::jsonb) ? 'referral_bonus_dispatch_attempts')
              AND (
                c.referral_bonus_dispatch_attempts IS NULL
                OR c.referral_bonus_dispatch_attempts < ${REFERRAL_DISPATCH_MAX_ATTEMPTS}
              )
              AND NOT ('referral_bonus_dispatch_next_attempt_at' = ANY(COALESCE(c.stored_null_keys, ARRAY[]::text[])))
              AND (
                c.referral_bonus_dispatch_next_attempt_at IS NULL
                OR c.referral_bonus_dispatch_next_attempt_at <= ${nowIso}::timestamptz
              )
              ${excludeClause}
            ORDER BY c.legacy_point_completed_at ASC NULLS FIRST, c.seq ASC NULLS LAST
            LIMIT ${REFERRAL_DISPATCH_SWEEP_LIMIT}`,
    );
    return rows.map((row) => rowToConversion(row) as StoredConversionRow);
  }

  async recordReferralBonusAttempt(
    id: unknown,
    plan: ReferralBonusAttempt,
  ): Promise<void> {
    await applyReferralBonusAttemptPg(this.db, this.conversionsTable, id, plan);
  }

  async settleReferralBonuses(
    callbacks: ReferralBonusSettleCallbacks,
    run: ReferralBonusSettleRun,
  ): Promise<ReferralBonusSettleReport> {
    const report = emptySettleReport();
    const mode = referralBonusSettleMode({
      cronEnabled: true,
      setting:
        run.mode === 'apply'
          ? '1'
          : run.mode === 'dry-run'
            ? 'dry-run'
            : undefined,
    });
    if (mode === 'off') return report;

    const now = run.now;
    const nowIso = now.toISOString();

    if (mode === 'apply') {
      try {
        const repairedCount = await this.db.execute(
          pgSql`UPDATE ${this.referralPayoutsTable} rp
                SET voided_at = COALESCE(c.referral_bonus_slot_freed_at, ${nowIso}::timestamptz),
                    updated_at = NOW()
                FROM ${this.conversionsTable} c
                WHERE rp.idempotency_key = c.referral_bonus_payout_key
                  AND rp.voided_at IS NULL
                  AND c.offer_name = ${REFERRAL_BONUS_OFFER_NAME}
                  AND c.conversion_status = 'rejected'
                  AND c.referral_bonus_void_reason IS NOT NULL`,
        );
        await this.db.execute(
          pgSql`UPDATE ${this.conversionsTable}
                SET referral_bonus_slot_freed_at = ${nowIso}::timestamptz,
                    updated_at = NOW(),
                    ${clearConversionMarkersSql([
                      'referral_bonus_slot_freed_at',
                      'updated_at',
                      'updatedAt',
                    ])}
                WHERE offer_name = ${REFERRAL_BONUS_OFFER_NAME}
                  AND conversion_status = 'rejected'
                  AND referral_bonus_void_reason IS NOT NULL
                  AND referral_bonus_slot_freed_at IS NULL`,
        );
        report.repaired += repairedCount;
      } catch (error) {
        report.failed += 1;
        callbacks.logger?.error?.(
          `Referral bonus settle could not repair the freed slots: ${referralDispatchErrorKind(error)}.`,
        );
      }
    }

    let lastCreatedAt: string | null = null;
    let lastId: string | null = null;

    for (let page = 0; page < SETTLE_MAX_PAGES; page += 1) {
      let pageRows: PgRow[];
      try {
        const cursorClause =
          lastId !== null && lastCreatedAt !== null
            ? pgSql`AND (c.datetime_conversion, c.id) > (${lastCreatedAt}::timestamptz, ${lastId})`
            : pgSql``;

        pageRows = await this.db.query<PgRow>(
          pgSql`SELECT ${CONVERSION_SELECT_COLUMNS}
                FROM ${this.conversionsTable} c
                WHERE c.offer_name = ${REFERRAL_BONUS_OFFER_NAME}
                  AND c.conversion_status = 'pending'
                  AND c.conversion_status_raw IS NULL
                  ${cursorClause}
                ORDER BY c.datetime_conversion ASC, c.id ASC
                LIMIT ${SETTLE_PAGE_SIZE}`,
        );
      } catch (error) {
        report.failed += 1;
        callbacks.logger?.error?.(
          `Referral bonus settle could not read a page of pending bonuses: ${referralDispatchErrorKind(error)}.`,
        );
        break;
      }
      if (pageRows.length === 0) break;

      const bonuses = pageRows.map((row) => rowToConversion(row));
      const lastRaw = pageRows[pageRows.length - 1];
      lastCreatedAt =
        coerceDate(lastRaw.datetime_conversion)?.toISOString() ?? null;
      lastId = String(lastRaw.id);

      const sourceKeys: string[] = [];
      for (const bonus of bonuses) {
        const bonusKey = bonus.referral_bonus_payout_key;
        if (typeof bonusKey === 'string') {
          const sourceKey = referralBonusSourcePayoutKey(bonusKey);
          if (sourceKey) sourceKeys.push(sourceKey);
        }
      }
      let byKey: Map<string, PgRow[]>;
      try {
        byKey = await readFriendOrdersByPayoutKeyPg(
          this.db,
          this.conversionsTable,
          sourceKeys,
        );
      } catch (error) {
        report.failed += 1;
        callbacks.logger?.error?.(
          `Referral bonus settle could not read friend orders: ${referralDispatchErrorKind(error)}.`,
        );
        break;
      }

      for (const bonus of bonuses) {
        report.scanned += 1;
        const order = friendOrderFor(bonus, byKey);
        if (!order) {
          report.unmatched += 1;
          continue;
        }
        const verdict = settleVerdictFor(order);
        if (verdict.action === 'hold') {
          report.waiting += 1;
          continue;
        }

        const bonusIdHex = String(bonus._id).toLowerCase();
        if (mode === 'dry-run') {
          if (verdict.action === 'promote') {
            report.wouldPromote += 1;
            callbacks.logger?.log?.(
              `Referral bonus settle (dry-run) would promote ${bonusIdHex}.`,
            );
          } else {
            report.wouldVoid += 1;
            callbacks.logger?.log?.(
              `Referral bonus settle (dry-run) would void ${bonusIdHex}.`,
            );
          }
          continue;
        }

        try {
          if (verdict.action === 'promote') {
            const updatedCount = await this.db.execute(
              pgSql`UPDATE ${this.conversionsTable}
                    SET conversion_status = ${CANONICAL_APPROVED_CONVERSION_STATUS},
                        conversion_status_raw = NULL,
                        referral_bonus_settled_at = ${nowIso}::timestamptz,
                        updated_at = NOW(),
                        ${clearConversionMarkersSql([
                          'conversion_status',
                          'referral_bonus_settled_at',
                          'updated_at',
                          'updatedAt',
                        ])}
                    WHERE id = ${bonusIdHex}
                      AND offer_name = ${REFERRAL_BONUS_OFFER_NAME}
                      AND conversion_status = 'pending'`,
            );
            if (updatedCount === 0) {
              report.lost += 1;
              continue;
            }
            const bonusKey = String(bonus.referral_bonus_payout_key ?? '');
            if (bonusKey) {
              await this.db.execute(
                pgSql`UPDATE ${this.referralPayoutsTable}
                      SET paid_at = ${nowIso}::timestamptz,
                          updated_at = NOW()
                      WHERE idempotency_key = ${bonusKey}
                        AND paid_at IS NULL
                        AND voided_at IS NULL`,
              );
            }
            await upsertPayoutRecordByConversionIdPg(
              this.db,
              this.conversionsTable,
              this.payoutRecordsTable,
              bonusIdHex,
            );
            report.promoted += 1;
            const userId = String(bonus.user_id ?? '');
            const amount = parsePgNumber(bonus.payout) ?? 0;
            const currency: 'THB' | 'USD' =
              bonus.currency === 'USD' ? 'USD' : 'THB';
            if (callbacks.notify) {
              await Promise.resolve(
                callbacks.notify({
                  userId,
                  amount,
                  currency,
                  idempotencyKey: bonusKey,
                }),
              ).catch(() => undefined);
            }
            if (callbacks.analytics) {
              await Promise.resolve(
                callbacks.analytics({
                  referrerId: userId,
                  bonus: amount,
                  currency,
                  idempotencyKey: bonusKey,
                }),
              ).catch(() => undefined);
            }
          } else {
            const updatedCount = await this.db.execute(
              pgSql`UPDATE ${this.conversionsTable}
                    SET conversion_status = 'rejected',
                        conversion_status_raw = NULL,
                        referral_bonus_void_reason = ${verdict.reason},
                        referral_bonus_slot_freed_at = ${nowIso}::timestamptz,
                        updated_at = NOW(),
                        ${clearConversionMarkersSql([
                          'conversion_status',
                          'referral_bonus_void_reason',
                          'referral_bonus_slot_freed_at',
                          'updated_at',
                          'updatedAt',
                        ])}
                    WHERE id = ${bonusIdHex}
                      AND offer_name = ${REFERRAL_BONUS_OFFER_NAME}
                      AND conversion_status = 'pending'`,
            );
            if (updatedCount === 0) {
              report.lost += 1;
              continue;
            }
            const bonusKey = String(bonus.referral_bonus_payout_key ?? '');
            if (bonusKey) {
              await this.db.execute(
                pgSql`UPDATE ${this.referralPayoutsTable}
                      SET voided_at = ${nowIso}::timestamptz,
                          updated_at = NOW()
                      WHERE idempotency_key = ${bonusKey}
                        AND voided_at IS NULL`,
              );
            }
            await upsertPayoutRecordByConversionIdPg(
              this.db,
              this.conversionsTable,
              this.payoutRecordsTable,
              bonusIdHex,
            );
            report.voided += 1;
          }
        } catch (error) {
          report.failed += 1;
          callbacks.logger?.error?.(
            `Referral bonus settle failed on ${bonusIdHex}: ${referralDispatchErrorKind(error)}.`,
          );
        }
      }

      if (pageRows.length < SETTLE_PAGE_SIZE) break;
      if (page === SETTLE_MAX_PAGES - 1) report.capped = true;
    }

    return report;
  }

  clawbackWired(): boolean {
    return this.hasWalletLines;
  }

  async clawBackReferralBonuses(
    callbacks: ReferralBonusClawbackCallbacks,
    run: ReferralBonusClawbackRun,
  ): Promise<ReferralBonusClawbackReport> {
    const report = emptyClawbackReport();
    if (!this.hasWalletLines) return report;
    const mode = referralBonusClawbackMode({
      cronEnabled: true,
      setting:
        run.mode === 'apply'
          ? '1'
          : run.mode === 'dry-run'
            ? 'dry-run'
            : run.mode === 'restores-only'
              ? 'restores-only'
              : undefined,
    });
    if (mode === 'off') return report;

    const nowIso = run.now.toISOString();
    const doTakeBacks = mode !== 'restores-only';
    const dryRun = mode === 'dry-run';

    // Step 1: restores / slot frees for taken-back bonuses
    try {
      const openRows = await this.db.query<PgRow>(
        pgSql`SELECT ${CONVERSION_SELECT_COLUMNS}
              FROM ${this.conversionsTable} c
              WHERE c.offer_name = ${REFERRAL_BONUS_OFFER_NAME}
                AND c.conversion_status = 'approved'
                AND c.conversion_status_raw IS NULL
                AND c.referral_bonus_reversal_open_at IS NOT NULL
                AND c.referral_bonus_reversal_final_at IS NULL
              ORDER BY c.datetime_conversion ASC, c.id ASC
              LIMIT 200`,
      );
      if (openRows.length > 0) {
        const openBonuses = openRows.map((row) => rowToConversion(row));
        const sourceKeys: string[] = [];
        for (const bonus of openBonuses) {
          const bonusKey = bonus.referral_bonus_payout_key;
          if (typeof bonusKey === 'string') {
            const parts = bonusKey.split(':source:');
            if (parts.length === 2 && parts[1]) sourceKeys.push(parts[1]);
          }
        }
        const byKey = await readFriendOrdersByPayoutKeyPg(
          this.db,
          this.conversionsTable,
          sourceKeys,
        );

        for (const bonus of openBonuses) {
          report.scanned += 1;
          const order = friendOrderFor(bonus, byKey);
          if (!order) {
            report.unmatched += 1;
            continue;
          }
          const verdict = restoreVerdictFor(order);
          if (verdict.action === 'wait') {
            report.waiting += 1;
            continue;
          }
          const bonusIdHex = String(bonus._id).toLowerCase();
          if (dryRun) {
            if (verdict.action === 'restore') {
              report.wouldRestore += 1;
              callbacks.logger?.log?.(
                `Referral bonus clawback (dry-run) would restore ${bonusIdHex}.`,
              );
            }
            continue;
          }

          const episode =
            typeof bonus.referral_bonus_reversal_count === 'number' &&
            Number.isInteger(bonus.referral_bonus_reversal_count) &&
            bonus.referral_bonus_reversal_count > 0
              ? bonus.referral_bonus_reversal_count
              : 1;

          if (verdict.action === 'free_slot') {
            const finalizedCount = await this.db.execute(
              pgSql`UPDATE ${this.conversionsTable}
                    SET referral_bonus_reversal_final_at = ${nowIso}::timestamptz,
                        updated_at = NOW(),
                        ${clearConversionMarkersSql([
                          'referral_bonus_reversal_final_at',
                          'updated_at',
                          'updatedAt',
                        ])}
                    WHERE id = ${bonusIdHex}
                      AND referral_bonus_reversal_open_at IS NOT NULL
                      AND referral_bonus_reversal_final_at IS NULL`,
            );
            if (finalizedCount === 0) {
              report.lost += 1;
              continue;
            }
            const bonusKey = String(bonus.referral_bonus_payout_key ?? '');
            if (bonusKey) {
              await this.db.execute(
                pgSql`UPDATE ${this.referralPayoutsTable}
                      SET voided_at = ${nowIso}::timestamptz,
                          updated_at = NOW()
                      WHERE idempotency_key = ${bonusKey}
                        AND voided_at IS NULL`,
              );
            }
            report.slotsFreed += 1;
            continue;
          }

          const restoredCount = await this.db.execute(
            pgSql`UPDATE ${this.conversionsTable}
                  SET referral_bonus_reversal_open_at = NULL,
                      updated_at = NOW(),
                      ${clearConversionMarkersSql([
                        'referral_bonus_reversal_open_at',
                        'updated_at',
                        'updatedAt',
                      ])}
                  WHERE id = ${bonusIdHex}
                    AND referral_bonus_reversal_open_at IS NOT NULL
                    AND referral_bonus_reversal_final_at IS NULL`,
          );
          if (restoredCount === 0) {
            report.lost += 1;
            continue;
          }

          const amount = parsePgNumber(bonus.payout) ?? 0;
          const currency: 'THB' | 'USD' =
            bonus.currency === 'USD' ? 'USD' : 'THB';
          const inviterId = String(bonus.user_id ?? '').toLowerCase();
          const key = `referral-bonus-reversal:${bonusIdHex}:${episode}:restore`;
          const effectHash = lineEffectHash({
            amount,
            currency,
            episode,
            kind: 'restore',
            conversion: bonusIdHex,
          });
          const partnerStatus = String(
            order.partner_status ?? order.conversion_status ?? 'approved',
          );

          await this.db.execute(
            pgSql`INSERT INTO ${this.walletAdjustmentsTable} (
                    id, user_id, type, amount, currency, reason,
                    partner_reversal_kind, partner_reversal_subject,
                    partner_reversal_conversion_object_id,
                    partner_reversal_bonus_conversion_object_id,
                    partner_reversal_conversion_id, partner_reversal_source,
                    partner_reversal_episode, partner_reversal_partner_status,
                    partner_reversal_brand,
                    admin_id, admin_name, idempotency_key,
                    idempotency_effect_hash, created_at, updated_at
                  ) VALUES (
                    ${randomBytes(12).toString('hex')},
                    ${inviterId},
                    'credit',
                    ${String(amount)}::numeric,
                    ${currency},
                    'Referral bonus restored: partner reversal undone',
                    'restore',
                    'referral_bonus',
                    ${String(order._id).toLowerCase()},
                    ${bonusIdHex},
                    ${String(order.conversion_id)},
                    ${typeof order.source === 'string' && order.source ? order.source : 'involve'},
                    ${episode},
                    ${partnerStatus},
                    ${CLAWBACK_BRAND},
                    ${CLAWBACK_ADMIN_ID},
                    ${CLAWBACK_ADMIN_NAME},
                    ${key},
                    ${effectHash},
                    ${nowIso}::timestamptz,
                    ${nowIso}::timestamptz
                  )
                  ON CONFLICT (user_id, idempotency_key)
                    WHERE (idempotency_key > ''::text)
                  DO NOTHING`,
          );

          report.restored += 1;
          if (callbacks.notify) {
            await Promise.resolve(
              callbacks.notify({
                kind: 'restore',
                userId: inviterId,
                amount,
                currency,
                reference: String(order.conversion_id),
                idempotencyKey: key,
              }),
            ).catch(() => {
              report.notifyFailed += 1;
            });
          }
        }
      }
    } catch (error) {
      report.failed += 1;
      callbacks.logger?.error?.(
        `Referral bonus clawback could not read a page of taken-back bonuses: ${referralDispatchErrorKind(error)}.`,
      );
    }

    // Step 2: check take-back lines for unfinished / unvoided take-backs when not dry-run
    if (!dryRun) {
      try {
        const unfinishedRows = await this.db.query<{
          idempotency_key: string;
          bonus_id: string | null;
          payout_key: string | null;
        }>(
          pgSql`SELECT w.idempotency_key,
                       w.partner_reversal_bonus_conversion_object_id AS bonus_id,
                       c.referral_bonus_payout_key AS payout_key
                FROM ${this.walletAdjustmentsTable} w
                JOIN ${this.conversionsTable} c
                  ON c.id = w.partner_reversal_bonus_conversion_object_id
                WHERE w.idempotency_key ~ '^referral-bonus-reversal:[0-9a-f]{24}:[1-9][0-9]*:take_back$'
                  AND c.referral_bonus_reversal_open_at IS NULL
                  AND c.referral_bonus_reversal_final_at IS NULL
                LIMIT 200`,
        );
        for (const row of unfinishedRows) {
          if (row.payout_key) {
            const voided = await this.db.execute(
              pgSql`UPDATE ${this.referralPayoutsTable}
                    SET voided_at = ${nowIso}::timestamptz,
                        updated_at = NOW()
                    WHERE idempotency_key = ${row.payout_key}
                      AND voided_at IS NULL`,
            );
            report.slotsFreed += voided;
          }
        }
      } catch (error) {
        report.failed += 1;
        callbacks.logger?.error?.(
          `Referral bonus clawback could not read a page of take-back lines: ${referralDispatchErrorKind(error)}.`,
        );
      }
    }

    // Step 3: take-backs on paid bonuses
    if (doTakeBacks) {
      try {
        const bonusRows = await this.db.query<PgRow>(
          pgSql`SELECT ${CONVERSION_SELECT_COLUMNS}
                FROM ${this.conversionsTable} c
                WHERE c.offer_name = ${REFERRAL_BONUS_OFFER_NAME}
                  AND c.conversion_status = 'approved'
                  AND c.conversion_status_raw IS NULL
                  AND c.referral_bonus_reversal_open_at IS NULL
                  AND c.referral_bonus_reversal_final_at IS NULL
                ORDER BY c.datetime_conversion ASC, c.id ASC
                LIMIT 200`,
        );

        const bonuses = bonusRows.map((row) => rowToConversion(row));
        const sourceKeys: string[] = [];
        for (const bonus of bonuses) {
          const bonusKey = bonus.referral_bonus_payout_key;
          if (typeof bonusKey === 'string') {
            const sourceKey = referralBonusSourcePayoutKey(bonusKey);
            if (sourceKey) sourceKeys.push(sourceKey);
          }
        }
        const byKey = await readFriendOrdersByPayoutKeyPg(
          this.db,
          this.conversionsTable,
          sourceKeys,
        );

        for (const bonus of bonuses) {
          const order = friendOrderFor(bonus, byKey);
          if (!order) {
            report.scanned += 1;
            report.unmatched += 1;
            continue;
          }
          const verdict = takeBackVerdictFor(order);
          if (verdict.action === 'none') continue;
          report.scanned += 1;
          const bonusIdHex = String(bonus._id).toLowerCase();
          if (dryRun) {
            report.wouldTakeBack += 1;
            callbacks.logger?.log?.(
              `Referral bonus clawback (dry-run) would take back ${bonusIdHex} (${verdict.reason}).`,
            );
            continue;
          }

          const priorCount =
            typeof bonus.referral_bonus_reversal_count === 'number' &&
            Number.isInteger(bonus.referral_bonus_reversal_count) &&
            bonus.referral_bonus_reversal_count > 0
              ? bonus.referral_bonus_reversal_count
              : 0;
          const episode = priorCount + 1;
          const finalAtSql = verdict.final
            ? pgSql`${nowIso}::timestamptz`
            : pgSql`NULL`;

          const claimedCount = await this.db.execute(
            pgSql`UPDATE ${this.conversionsTable}
                  SET referral_bonus_reversal_count = ${episode},
                      referral_bonus_reversal_open_at = ${nowIso}::timestamptz,
                      referral_bonus_reversal_final_at = ${finalAtSql},
                      updated_at = NOW(),
                      ${clearConversionMarkersSql([
                        'referral_bonus_reversal_count',
                        'referral_bonus_reversal_open_at',
                        'referral_bonus_reversal_final_at',
                        'updated_at',
                        'updatedAt',
                      ])}
                  WHERE id = ${bonusIdHex}
                    AND referral_bonus_reversal_open_at IS NULL
                    AND referral_bonus_reversal_final_at IS NULL`,
          );
          if (claimedCount === 0) {
            report.lost += 1;
            continue;
          }

          const amount = parsePgNumber(bonus.payout) ?? 0;
          const currency: 'THB' | 'USD' =
            bonus.currency === 'USD' ? 'USD' : 'THB';
          const inviterId = String(bonus.user_id ?? '').toLowerCase();
          const key = `referral-bonus-reversal:${bonusIdHex}:${episode}:take_back`;
          const effectHash = lineEffectHash({
            amount,
            currency,
            episode,
            kind: 'take_back',
            conversion: bonusIdHex,
          });
          const partnerStatus = String(
            order.partner_status ?? order.conversion_status ?? 'rejected',
          );
          const reason =
            verdict.reason === 'source_rejected'
              ? 'Referral bonus reversed: friend order rejected'
              : 'Referral bonus held: friend order partner reversal';

          await this.db.execute(
            pgSql`INSERT INTO ${this.walletAdjustmentsTable} (
                    id, user_id, type, amount, currency, reason,
                    partner_reversal_kind, partner_reversal_subject,
                    partner_reversal_conversion_object_id,
                    partner_reversal_bonus_conversion_object_id,
                    partner_reversal_conversion_id, partner_reversal_source,
                    partner_reversal_episode, partner_reversal_partner_status,
                    partner_reversal_brand, partner_reversal_final,
                    admin_id, admin_name, idempotency_key,
                    idempotency_effect_hash, created_at, updated_at
                  ) VALUES (
                    ${randomBytes(12).toString('hex')},
                    ${inviterId},
                    'debit',
                    ${String(amount)}::numeric,
                    ${currency},
                    ${reason},
                    'take_back',
                    'referral_bonus',
                    ${String(order._id).toLowerCase()},
                    ${bonusIdHex},
                    ${String(order.conversion_id)},
                    ${typeof order.source === 'string' && order.source ? order.source : 'involve'},
                    ${episode},
                    ${partnerStatus},
                    ${CLAWBACK_BRAND},
                    ${verdict.final},
                    ${CLAWBACK_ADMIN_ID},
                    ${CLAWBACK_ADMIN_NAME},
                    ${key},
                    ${effectHash},
                    ${nowIso}::timestamptz,
                    ${nowIso}::timestamptz
                  )
                  ON CONFLICT (user_id, idempotency_key)
                    WHERE (idempotency_key > ''::text)
                  DO NOTHING`,
          );

          if (verdict.final) {
            const bonusKey = String(bonus.referral_bonus_payout_key ?? '');
            if (bonusKey) {
              const voidedCount = await this.db.execute(
                pgSql`UPDATE ${this.referralPayoutsTable}
                      SET voided_at = ${nowIso}::timestamptz,
                          updated_at = NOW()
                      WHERE idempotency_key = ${bonusKey}
                        AND voided_at IS NULL`,
              );
              report.slotsFreed += voidedCount;
            }
          }

          report.tookBack += 1;
          if (callbacks.notify) {
            await Promise.resolve(
              callbacks.notify({
                kind: 'take_back',
                userId: inviterId,
                amount,
                currency,
                reference: String(order.conversion_id),
                idempotencyKey: key,
              }),
            ).catch(() => {
              report.notifyFailed += 1;
            });
          }
        }
      } catch (error) {
        report.failed += 1;
        callbacks.logger?.error?.(
          `Referral bonus clawback could not read a page of paid bonuses: ${referralDispatchErrorKind(error)}.`,
        );
      }
    }

    return report;
  }
}
