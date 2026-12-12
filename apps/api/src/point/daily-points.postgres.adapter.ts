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
import {
  legacyPurchasePointKey,
  legacySyntheticConversionId,
} from 'src/tasks/legacy-reward-identity';
import {
  conversionConfiguredMaxCap,
  type OfferMaxCapIndex,
} from 'src/withdraw/conversion-offer-identity.util';
import {
  referralFriendOf,
  resolveConversionUserId,
} from 'src/withdraw/conversion-user-id.util';
import {
  lineEffectHash,
  lineEffectOf,
} from 'src/withdraw/partner-reversal-line';
import { lockedCashbackOf } from 'src/withdraw/cashback-lock';
import {
  purchaseTermsFieldsOf,
  storedPurchaseTerms,
} from 'src/withdraw/withdraw-conversion-cap';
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
  type FeeSingleton,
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

/** The fee row columns the inviter bonus reads (`0034_fee_rates.sql`). */
type BonusFeeRow = {
  system: string | number | null;
  system_stored: boolean | null;
  system_kind: string | null;
  system_raw: string | null;
  max_cap: string | number | null;
  max_cap_stored: boolean | null;
  max_cap_kind: string | null;
  max_cap_raw: string | null;
  referral_bonus_percent: string | number | null;
  referral_bonus_percent_kind: string | null;
};

/**
 * One fee row field as MongoDB's lean `findOne()` hands it to the shared
 * formula (`friendNetCashbackFrom`): undefined when the field was never
 * stored, null for a stored null, the characters for text, otherwise the
 * number. The formula reads each with `Number()`, so a Max cap never stored
 * is no cap, a stored null is a cap of 0, and text reads as its number
 * (#9115).
 */
function leanFeeField(
  value: string | number | null,
  stored: boolean | null,
  kind: string | null,
  raw: string | null,
): unknown {
  if (stored !== true) return undefined;
  if (kind === 'text') return raw;
  return parsePgNumber(value);
}

/** `system` and `max_cap` as MongoDB's lean read gives them; see above. */
function leanFeeSingletonOf(row: BonusFeeRow): FeeSingleton {
  const fee: { system?: unknown; max_cap?: unknown } = {};
  const system = leanFeeField(
    row.system,
    row.system_stored,
    row.system_kind,
    row.system_raw,
  );
  if (system !== undefined) fee.system = system;
  const maxCap = leanFeeField(
    row.max_cap,
    row.max_cap_stored,
    row.max_cap_kind,
    row.max_cap_raw,
  );
  if (maxCap !== undefined) fee.max_cap = maxCap;
  return fee;
}
type ReferralRewardSettingsReader = Parameters<
  DailyPointsPort['referralBonusPercent']
>[0];

const CLAWBACK_ADMIN_ID = 'system:referral-bonus-reversal';
const CLAWBACK_ADMIN_NAME = 'Referral bonus clawback (automatic)';
const CLAWBACK_BRAND = 'Referral bonus';
const SETTLE_PAGE_SIZE = 200;
const SETTLE_MAX_PAGES = 50;
const MAX_CLAWBACK_LINE_AMOUNT = 100_000_000;
const TAKE_BACK_KEY_PATTERN =
  /^referral-bonus-reversal:([0-9a-f]{24}):([1-9][0-9]*):take_back$/;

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
  if (source.legacy_point_reconciliation_status === 'quarantined') {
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
              AND NOT ('payout' = ANY(COALESCE(c.stored_absent_keys, ARRAY[]::text[])))
              AND (
                (
                  (c.payout_kind IS NULL OR c.payout_kind = 'number')
                  AND c.payout::numeric > 0
                )
                OR (
                  c.payout_kind = 'other'
                  AND c.payout_raw = '"Infinity"'::jsonb
                )
              )
              AND (
                c.legacy_point_reconciliation_status IS NULL
                OR c.legacy_point_reconciliation_status <> 'ready'
              )
              AND ${windowClause}
            ORDER BY c.id ASC`,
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
              AND NOT ('payout' = ANY(COALESCE(c.stored_absent_keys, ARRAY[]::text[])))
              AND (
                (
                  (c.payout_kind IS NULL OR c.payout_kind = 'number')
                  AND c.payout::numeric > 0
                )
                OR (
                  c.payout_kind = 'other'
                  AND c.payout_raw = '"Infinity"'::jsonb
                )
              )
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
              )
            ORDER BY c.id ASC`,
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

      // The row MongoDB's bare `findOne()` reads: the first one stored, which
      // is write order (`row_id`), not id order (#9115).
      const feeRow = await this.db.queryOne<BonusFeeRow>(
        pgSql`SELECT system, system_stored, system_kind, system_raw,
                     max_cap, max_cap_stored, max_cap_kind, max_cap_raw,
                     referral_bonus_percent, referral_bonus_percent_kind
              FROM ${this.feeRatesTable}
              ORDER BY row_id ASC
              LIMIT 1`,
      );

      const fee = feeRow ? leanFeeSingletonOf(feeRow) : null;

      // #9116: the shop's cap is asked for only when the formula uses it. A
      // purchase paid on its locked cashback or its saved terms never does,
      // and the shared hook on MongoDB never asks there. After a failed
      // offers read the ask throws, to fail closed, and that would send a
      // purchase this store can pay now to the sweep.
      const terms = input.sourcePurchaseTerms;
      const paysOnSavedTerms =
        lockedCashbackOf(terms) !== null ||
        storedPurchaseTerms(terms, Number.POSITIVE_INFINITY) !== null;

      const cashbackSource: FriendCashbackSource = {
        sourceRawPayout: input.sourceRawPayout,
        sourceMaxCap: paysOnSavedTerms
          ? null
          : (input.sourceMaxCap?.() ?? null),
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
        if (callbacks.onAttributed && result.fresh) {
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
              ORDER BY row_id ASC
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
    const expectedPayoutKey = legacyPurchasePointKey(conv);
    if (
      conv.legacy_point_reconciliation_status !== 'ready' ||
      conv.legacy_point_reconciliation_version !==
        LEGACY_PURCHASE_RECONCILIATION_VERSION ||
      typeof payoutKey !== 'string' ||
      !payoutKey ||
      payoutKey !== expectedPayoutKey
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

    let amount = parsePgNumber(conv.legacy_point_amount);
    if (
      currency === 'USD' &&
      (amount === null || !Number.isFinite(amount)) &&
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
      const shouldRecordHold =
        conv.purchase_points_held_at == null ||
        conv.purchase_points_hold_reason !== holdReason;
      let holdRecorded = false;
      if (shouldRecordHold) {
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
    const pageSize = run.batchSize ?? SETTLE_PAGE_SIZE;

    if (mode === 'apply') {
      try {
        const repairedCount = await this.db.execute(
          pgSql`UPDATE ${this.referralPayoutsTable} rp
                SET voided_at = COALESCE(c.referral_bonus_slot_freed_at, ${nowIso}::timestamptz),
                    updated_at = ${nowIso}::timestamptz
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
                    updated_at = ${nowIso}::timestamptz,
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
                  AND c.referral_bonus_payout_key IS NOT NULL
                  AND c.conversion_status = 'pending'
                  AND c.conversion_status_raw IS NULL
                  ${cursorClause}
                ORDER BY c.datetime_conversion ASC, c.id ASC
                LIMIT ${pageSize}`,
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
                        updated_at = ${nowIso}::timestamptz,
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
                          updated_at = ${nowIso}::timestamptz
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
                        updated_at = ${nowIso}::timestamptz,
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
                          updated_at = ${nowIso}::timestamptz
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

      if (pageRows.length < pageSize) break;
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
    if (!this.hasWalletLines || run.mode === 'off') return report;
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
    const pageSize = run.batchSize ?? SETTLE_PAGE_SIZE;

    await this.runRestorePassPg(callbacks, nowIso, mode, pageSize, report);
    const handled = await this.runFinishUnmarkedTakeBacksPg(
      callbacks,
      nowIso,
      mode,
      pageSize,
      report,
    );
    await this.runTakeBackPassPg(
      callbacks,
      nowIso,
      mode,
      pageSize,
      handled,
      report,
    );

    return report;
  }

  private async runRestorePassPg(
    callbacks: ReferralBonusClawbackCallbacks,
    nowIso: string,
    mode: Exclude<ReturnType<typeof referralBonusClawbackMode>, 'off'>,
    pageSize: number,
    report: ReferralBonusClawbackReport,
  ): Promise<void> {
    const dryRun = mode === 'dry-run';
    let lastDt: string | null = null;
    let lastId: string | null = null;

    for (let page = 0; page < SETTLE_MAX_PAGES; page += 1) {
      let openBonuses: PgRow[];
      let byKey: Map<string, PgRow[]>;
      let lines: Map<string, PgRow>;
      let voidedKeys: Set<string>;
      try {
        const cursorClause =
          lastDt !== null && lastId !== null
            ? pgSql`AND (c.datetime_conversion, c.id) > (${lastDt}::timestamptz, ${lastId})`
            : pgSql``;
        const openRows = await this.db.query<PgRow>(
          pgSql`SELECT ${CONVERSION_SELECT_COLUMNS}
                FROM ${this.conversionsTable} c
                WHERE c.offer_name = ${REFERRAL_BONUS_OFFER_NAME}
                  AND c.referral_bonus_payout_key IS NOT NULL
                  AND c.conversion_status = 'approved'
                  AND c.conversion_status_raw IS NULL
                  AND c.referral_bonus_reversal_open_at IS NOT NULL
                  AND c.referral_bonus_reversal_final_at IS NULL
                  ${cursorClause}
                ORDER BY c.datetime_conversion ASC, c.id ASC
                LIMIT ${pageSize}`,
        );
        if (openRows.length === 0) return;
        const lastRaw = openRows[openRows.length - 1];
        lastDt = coerceDate(lastRaw.datetime_conversion)?.toISOString() ?? null;
        lastId = String(lastRaw.id);

        openBonuses = openRows.map((row) => rowToConversion(row));
        const sourceKeys = openBonuses
          .map((b) =>
            typeof b.referral_bonus_payout_key === 'string'
              ? referralBonusSourcePayoutKey(b.referral_bonus_payout_key)
              : null,
          )
          .filter((k): k is string => Boolean(k));
        byKey = await readFriendOrdersByPayoutKeyPg(
          this.db,
          this.conversionsTable,
          sourceKeys,
        );
        lines = await this.readClawbackLinesPg(openBonuses, 'restore');
        voidedKeys = await this.readVoidedPayoutKeysPg(openBonuses);
      } catch (error) {
        report.failed += 1;
        callbacks.logger?.error?.(
          `Referral bonus clawback could not read a page of taken-back bonuses: ${referralDispatchErrorKind(error)}.`,
        );
        return;
      }

      report.scanned += openBonuses.length;
      for (const bonus of openBonuses) {
        await this.restoreOnePg(
          callbacks,
          bonus,
          byKey,
          lines,
          voidedKeys,
          nowIso,
          dryRun,
          report,
        );
      }
      if (openBonuses.length < pageSize) return;
    }

    report.capped = true;
    callbacks.logger?.error?.(
      `Referral bonus clawback stopped the give-back pass at the page cap (${SETTLE_MAX_PAGES} pages of ${pageSize}); the bonuses after it were not read.`,
    );
  }

  private async restoreOnePg(
    callbacks: ReferralBonusClawbackCallbacks,
    bonus: PgRow,
    byKey: Map<string, PgRow[]>,
    lines: Map<string, PgRow>,
    voidedKeys: Set<string>,
    nowIso: string,
    dryRun: boolean,
    report: ReferralBonusClawbackReport,
  ): Promise<void> {
    const bonusIdHex = String(bonus._id).toLowerCase();
    try {
      const episode = clawbackEpisodeOf(bonus);
      const inviterHex = clawbackMemberHexOf(bonus);
      if (episode < 1 || !inviterHex) {
        report.skipped += 1;
        callbacks.logger?.warn?.(
          `Referral bonus clawback skipped ${bonusIdHex}: ${episode < 1 ? 'marker_unreadable' : 'no_member'}.`,
        );
        return;
      }
      if (bonus.referral_bonus_reversal_final_at instanceof Date) {
        report.waiting += 1;
        return;
      }

      const restoreKey = `referral-bonus-reversal:${bonusIdHex}:${episode}:restore`;
      const existingRestore = lines.get(`${inviterHex}|${restoreKey}`);
      if (existingRestore) {
        if (dryRun) {
          report.wouldRestore += 1;
          return;
        }
        await this.announceStoredClawbackLinePg(
          callbacks,
          'restore',
          inviterHex,
          restoreKey,
          existingRestore,
          report,
        );
        if (await this.closeClawbackMarkerPg(bonusIdHex, episode, nowIso)) {
          report.restored += 1;
        } else {
          report.lost += 1;
        }
        return;
      }

      const bonusKey = String(bonus.referral_bonus_payout_key ?? '');
      if (bonusKey && voidedKeys.has(bonusKey)) {
        if (!dryRun) {
          await this.finalizeClawbackMarkerPg(bonusIdHex, episode, nowIso);
        }
        report.waiting += 1;
        return;
      }

      const order = friendOrderFor(bonus, byKey);
      if (!order) {
        report.unmatched += 1;
        return;
      }
      const verdict = restoreVerdictFor(order);
      if (verdict.action === 'wait') {
        report.waiting += 1;
        return;
      }
      if (verdict.action === 'free_slot') {
        if (dryRun) {
          report.waiting += 1;
          return;
        }
        if (await this.freeClawbackSlotPg(bonusKey, nowIso)) {
          report.slotsFreed += 1;
        }
        if (
          !(await this.finalizeClawbackMarkerPg(bonusIdHex, episode, nowIso))
        ) {
          report.lost += 1;
        }
        return;
      }

      const takeBackKey = `referral-bonus-reversal:${bonusIdHex}:${episode}:take_back`;
      const priorTakeBack = lines.get(`${inviterHex}|${takeBackKey}`) ?? null;
      const effect = lineEffectOf(priorTakeBack);
      if (effect === null) {
        report.skipped += 1;
        callbacks.logger?.warn?.(
          `Referral bonus clawback skipped ${bonusIdHex}: take_back_line_missing.`,
        );
        return;
      }
      if (dryRun) {
        report.wouldRestore += 1;
        callbacks.logger?.log?.(
          `Referral bonus clawback (dry-run) would give back ${bonusIdHex}.`,
        );
        return;
      }

      const partnerStatus =
        String(order.conversion_status ?? 'approved')
          .trim()
          .toLowerCase()
          .slice(0, 32) || 'approved';
      const created = await this.writeClawbackLinePg({
        kind: 'restore',
        bonusIdHex,
        inviterHex,
        order,
        episode,
        amount: effect.amount,
        currency: effect.currency,
        partnerStatus,
        reason: `Referral bonus given back: the friend's order ${String(order.conversion_id)} was confirmed again`,
        final: false,
        key: restoreKey,
        nowIso,
      });
      if (created) {
        await this.announceClawbackNoticePg(
          callbacks,
          'restore',
          inviterHex,
          restoreKey,
          {
            amount: effect.amount,
            currency: effect.currency,
            reference: String(order.conversion_id),
          },
          report,
        );
      }
      if (await this.closeClawbackMarkerPg(bonusIdHex, episode, nowIso)) {
        report.restored += 1;
      } else {
        report.lost += 1;
      }
    } catch (error) {
      report.failed += 1;
      callbacks.logger?.error?.(
        `Referral bonus clawback could not give back one bonus: ${referralDispatchErrorKind(error)}.`,
      );
    }
  }

  private async runFinishUnmarkedTakeBacksPg(
    callbacks: ReferralBonusClawbackCallbacks,
    nowIso: string,
    mode: Exclude<ReturnType<typeof referralBonusClawbackMode>, 'off'>,
    pageSize: number,
    report: ReferralBonusClawbackReport,
  ): Promise<Set<string>> {
    const handled = new Set<string>();
    const dryRun = mode === 'dry-run';
    let lastLineId: string | null = null;

    for (let page = 0; page < SETTLE_MAX_PAGES; page += 1) {
      let foundLines: PgRow[];
      let unfinished: PgRow[];
      let linesByKey: Map<string, PgRow>;
      try {
        const lineCursor =
          lastLineId !== null ? pgSql`AND w.id > ${lastLineId}` : pgSql``;
        foundLines = await this.db.query<PgRow>(
          pgSql`SELECT w.id AS line_id,
                       w.user_id AS line_user_id,
                       w.amount AS line_amount,
                       w.currency AS line_currency,
                       w.idempotency_key AS line_key,
                       w.partner_reversal_conversion_id AS line_conversion_id,
                       w.partner_reversal_final AS line_final,
                       c.id AS bonus_id
                FROM ${this.walletAdjustmentsTable} w
                JOIN ${this.conversionsTable} c
                  ON c.id = w.partner_reversal_bonus_conversion_object_id
                WHERE w.idempotency_key ~ '^referral-bonus-reversal:[0-9a-f]{24}:[1-9][0-9]*:take_back$'
                  AND c.offer_name = ${REFERRAL_BONUS_OFFER_NAME}
                  AND c.referral_bonus_payout_key IS NOT NULL
                  AND c.conversion_status = 'approved'
                  AND c.conversion_status_raw IS NULL
                  AND c.referral_bonus_reversal_open_at IS NULL
                  ${lineCursor}
                ORDER BY w.id ASC
                LIMIT ${pageSize}`,
        );
        if (foundLines.length === 0) return handled;
        lastLineId = String(foundLines[foundLines.length - 1].line_id);

        const episodesByBonus = new Map<string, Set<number>>();
        for (const row of foundLines) {
          const match = TAKE_BACK_KEY_PATTERN.exec(String(row.line_key));
          if (!match) continue;
          const set = episodesByBonus.get(match[1]) ?? new Set<number>();
          set.add(Number(match[2]));
          episodesByBonus.set(match[1], set);
        }

        if (episodesByBonus.size === 0) {
          unfinished = [];
          linesByKey = new Map();
        } else {
          const bonusIds = [...episodesByBonus.keys()];
          const bonusRows = await this.db.query<PgRow>(
            pgSql`SELECT ${CONVERSION_SELECT_COLUMNS}
                  FROM ${this.conversionsTable} c
                  WHERE c.id = ANY(${bonusIds}::text[])
                    AND c.offer_name = ${REFERRAL_BONUS_OFFER_NAME}
                    AND c.referral_bonus_payout_key IS NOT NULL
                    AND c.conversion_status = 'approved'
                    AND c.conversion_status_raw IS NULL
                    AND c.referral_bonus_reversal_open_at IS NULL`,
          );
          unfinished = bonusRows
            .map((r) => rowToConversion(r))
            .filter((b) => {
              const idHex = String(b._id).toLowerCase();
              return (
                !handled.has(idHex) &&
                episodesByBonus.get(idHex)?.has(clawbackEpisodeOf(b) + 1) ===
                  true
              );
            });
          linesByKey = await this.readClawbackLinesPg(unfinished, 'take_back');
        }
      } catch (error) {
        report.failed += 1;
        callbacks.logger?.error?.(
          `Referral bonus clawback could not read a page of take-back lines: ${referralDispatchErrorKind(error)}.`,
        );
        return handled;
      }

      report.scanned += unfinished.length;
      for (const bonus of unfinished) {
        const bonusIdHex = String(bonus._id).toLowerCase();
        handled.add(bonusIdHex);
        const episode = clawbackEpisodeOf(bonus) + 1;
        const inviterHex = clawbackMemberHexOf(bonus);
        const key = `referral-bonus-reversal:${bonusIdHex}:${episode}:take_back`;
        const written = inviterHex
          ? linesByKey.get(`${inviterHex}|${key}`)
          : undefined;
        if (!written || !inviterHex) continue;

        if (dryRun) {
          report.wouldTakeBack += 1;
          callbacks.logger?.log?.(
            `Referral bonus clawback (dry-run) would take back ${bonusIdHex} (unfinished_take_back).`,
          );
          continue;
        }
        try {
          await this.announceStoredClawbackLinePg(
            callbacks,
            'take_back',
            inviterHex,
            key,
            written,
            report,
          );
          const final =
            (written.partner_reversal as PgRow | undefined)?.final === true;
          await this.markTakenBackPg(
            bonus,
            bonusIdHex,
            episode,
            final,
            nowIso,
            report,
          );
        } catch (error) {
          report.failed += 1;
          callbacks.logger?.error?.(
            `Referral bonus clawback could not take back one bonus: ${referralDispatchErrorKind(error)}.`,
          );
        }
      }

      if (foundLines.length < pageSize) return handled;
    }

    report.capped = true;
    callbacks.logger?.error?.(
      `Referral bonus clawback stopped reading unfinished take-back lines at the page cap (${SETTLE_MAX_PAGES} pages of ${pageSize}); the lines after it were not read.`,
    );
    return handled;
  }

  private async runTakeBackPassPg(
    callbacks: ReferralBonusClawbackCallbacks,
    nowIso: string,
    mode: Exclude<ReturnType<typeof referralBonusClawbackMode>, 'off'>,
    pageSize: number,
    handled: ReadonlySet<string>,
    report: ReferralBonusClawbackReport,
  ): Promise<void> {
    const dryRun = mode === 'dry-run';
    let lastDt: string | null = null;
    let lastId: string | null = null;

    for (let page = 0; page < SETTLE_MAX_PAGES; page += 1) {
      let fresh: PgRow[];
      let pageRowCount: number;
      let byKey: Map<string, PgRow[]>;
      let lines: Map<string, PgRow>;
      try {
        const cursorClause =
          lastDt !== null && lastId !== null
            ? pgSql`AND (c.datetime_conversion, c.id) > (${lastDt}::timestamptz, ${lastId})`
            : pgSql``;
        const bonusRows = await this.db.query<PgRow>(
          pgSql`SELECT ${CONVERSION_SELECT_COLUMNS}
                FROM ${this.conversionsTable} c
                WHERE c.offer_name = ${REFERRAL_BONUS_OFFER_NAME}
                  AND c.referral_bonus_payout_key IS NOT NULL
                  AND c.conversion_status = 'approved'
                  AND c.conversion_status_raw IS NULL
                  AND c.referral_bonus_reversal_open_at IS NULL
                  AND EXISTS (
                    SELECT 1 FROM ${this.conversionsTable} fo
                    WHERE fo.conversion_id = c.referral_bonus_source_conversion_id
                      AND (
                        fo.conversion_status IS DISTINCT FROM 'approved'
                        OR fo.conversion_status_raw IS NOT NULL
                        OR fo.partner_reversal_open_at IS NOT NULL
                      )
                  )
                  ${cursorClause}
                ORDER BY c.datetime_conversion ASC, c.id ASC
                LIMIT ${pageSize}`,
        );
        pageRowCount = bonusRows.length;
        if (pageRowCount === 0) return;
        const lastRaw = bonusRows[pageRowCount - 1];
        lastDt = coerceDate(lastRaw.datetime_conversion)?.toISOString() ?? null;
        lastId = String(lastRaw.id);

        const bonuses = bonusRows.map((row) => rowToConversion(row));
        fresh = bonuses.filter(
          (b) => !handled.has(String(b._id).toLowerCase()),
        );
        const sourceKeys = fresh
          .map((b) =>
            typeof b.referral_bonus_payout_key === 'string'
              ? referralBonusSourcePayoutKey(b.referral_bonus_payout_key)
              : null,
          )
          .filter((k): k is string => Boolean(k));
        byKey = await readFriendOrdersByPayoutKeyPg(
          this.db,
          this.conversionsTable,
          sourceKeys,
        );
        lines = await this.readClawbackLinesPg(fresh, 'take_back');
      } catch (error) {
        report.failed += 1;
        callbacks.logger?.error?.(
          `Referral bonus clawback could not read a page of paid bonuses: ${referralDispatchErrorKind(error)}.`,
        );
        return;
      }

      report.scanned += fresh.length;
      for (const bonus of fresh) {
        await this.takeBackOnePg(
          callbacks,
          bonus,
          byKey,
          lines,
          nowIso,
          mode,
          dryRun,
          report,
        );
      }

      if (pageRowCount < pageSize) return;
    }

    report.capped = true;
    callbacks.logger?.error?.(
      `Referral bonus clawback stopped the take-back pass at the page cap (${SETTLE_MAX_PAGES} pages of ${pageSize}); the bonuses after it were not read.`,
    );
  }

  private async takeBackOnePg(
    callbacks: ReferralBonusClawbackCallbacks,
    bonus: PgRow,
    byKey: Map<string, PgRow[]>,
    lines: Map<string, PgRow>,
    nowIso: string,
    mode: Exclude<ReturnType<typeof referralBonusClawbackMode>, 'off'>,
    dryRun: boolean,
    report: ReferralBonusClawbackReport,
  ): Promise<void> {
    const bonusIdHex = String(bonus._id).toLowerCase();
    try {
      const episode = clawbackEpisodeOf(bonus) + 1;
      const key = `referral-bonus-reversal:${bonusIdHex}:${episode}:take_back`;
      const inviterHex = clawbackMemberHexOf(bonus);
      const written = inviterHex
        ? lines.get(`${inviterHex}|${key}`)
        : undefined;
      if (written && inviterHex) {
        if (dryRun) {
          report.wouldTakeBack += 1;
          callbacks.logger?.log?.(
            `Referral bonus clawback (dry-run) would take back ${bonusIdHex} (unfinished_take_back).`,
          );
          return;
        }
        await this.announceStoredClawbackLinePg(
          callbacks,
          'take_back',
          inviterHex,
          key,
          written,
          report,
        );
        const final =
          (written.partner_reversal as PgRow | undefined)?.final === true;
        await this.markTakenBackPg(
          bonus,
          bonusIdHex,
          episode,
          final,
          nowIso,
          report,
        );
        return;
      }
      if (mode === 'restores-only') return;

      const order = friendOrderFor(bonus, byKey);
      if (!order) {
        report.unmatched += 1;
        return;
      }
      const verdict = takeBackVerdictFor(order);
      if (verdict.action === 'none') {
        report.waiting += 1;
        return;
      }
      const priced = priceClawbackBonusPg(bonus);
      if ('skip' in priced) {
        report.skipped += 1;
        callbacks.logger?.warn?.(
          `Referral bonus clawback skipped ${bonusIdHex}: ${priced.skip}.`,
        );
        return;
      }
      if (dryRun) {
        report.wouldTakeBack += 1;
        callbacks.logger?.log?.(
          `Referral bonus clawback (dry-run) would take back ${bonusIdHex} (${verdict.reason}).`,
        );
        return;
      }

      const orderIdStr = String(order.conversion_id);
      const partnerStatus = verdict.final
        ? String(order.conversion_status ?? 'rejected')
            .trim()
            .toLowerCase()
            .slice(0, 32) || 'rejected'
        : 'reversed';
      const reason = verdict.final
        ? `Referral bonus taken back: the friend's order ${orderIdStr} was rejected`
        : `Referral bonus taken back: the partner reversed the friend's order ${orderIdStr}`;

      const created = await this.writeClawbackLinePg({
        kind: 'take_back',
        bonusIdHex,
        inviterHex: priced.inviterHex,
        order,
        episode,
        amount: priced.amount,
        currency: priced.currency,
        partnerStatus,
        reason,
        final: verdict.final,
        key,
        nowIso,
      });
      if (created) {
        await this.announceClawbackNoticePg(
          callbacks,
          'take_back',
          priced.inviterHex,
          key,
          {
            amount: priced.amount,
            currency: priced.currency,
            reference: orderIdStr,
          },
          report,
        );
      }
      let final = verdict.final;
      if (!created) {
        const stored = await this.db.queryOne<{
          partner_reversal_final: boolean | null;
        }>(
          pgSql`SELECT partner_reversal_final
                FROM ${this.walletAdjustmentsTable}
                WHERE user_id = ${priced.inviterHex}
                  AND idempotency_key = ${key}
                LIMIT 1`,
        );
        if (!stored) {
          throw new Error('A stored line could not be read back.');
        }
        final = stored.partner_reversal_final === true;
      }
      await this.markTakenBackPg(
        bonus,
        bonusIdHex,
        episode,
        final,
        nowIso,
        report,
      );
    } catch (error) {
      report.failed += 1;
      callbacks.logger?.error?.(
        `Referral bonus clawback could not take back one bonus: ${referralDispatchErrorKind(error)}.`,
      );
    }
  }

  private async readClawbackLinesPg(
    rows: PgRow[],
    pass: 'take_back' | 'restore',
  ): Promise<Map<string, PgRow>> {
    const userIds: string[] = [];
    const keys: string[] = [];
    for (const bonus of rows) {
      const inviterHex = clawbackMemberHexOf(bonus);
      const count = clawbackEpisodeOf(bonus);
      const bonusIdHex = String(bonus._id).toLowerCase();
      if (!inviterHex) continue;
      if (pass === 'take_back') {
        userIds.push(inviterHex);
        keys.push(
          `referral-bonus-reversal:${bonusIdHex}:${count + 1}:take_back`,
        );
      } else if (count > 0) {
        userIds.push(inviterHex);
        keys.push(
          `referral-bonus-reversal:${bonusIdHex}:${count}:take_back`,
          `referral-bonus-reversal:${bonusIdHex}:${count}:restore`,
        );
      }
    }
    const out = new Map<string, PgRow>();
    if (keys.length === 0) return out;
    const found = await this.db.query<PgRow>(
      pgSql`SELECT user_id, idempotency_key, amount, currency,
                   partner_reversal_final, partner_reversal_conversion_id
            FROM ${this.walletAdjustmentsTable}
            WHERE user_id = ANY(${[...new Set(userIds)]}::text[])
              AND idempotency_key = ANY(${[...new Set(keys)]}::text[])`,
    );
    for (const doc of found) {
      const mapped: PgRow = {
        user_id: String(doc.user_id),
        idempotency_key: String(doc.idempotency_key),
        amount: parsePgNumber(doc.amount) ?? doc.amount,
        currency: doc.currency,
        partner_reversal: {
          conversion_id: doc.partner_reversal_conversion_id,
          ...(doc.partner_reversal_final !== null &&
          doc.partner_reversal_final !== undefined
            ? { final: doc.partner_reversal_final }
            : {}),
        },
      };
      out.set(
        `${String(doc.user_id).toLowerCase()}|${String(doc.idempotency_key)}`,
        mapped,
      );
    }
    return out;
  }

  private async readVoidedPayoutKeysPg(rows: PgRow[]): Promise<Set<string>> {
    const keys = rows
      .map((b) => b.referral_bonus_payout_key)
      .filter((k): k is string => typeof k === 'string' && k.length > 0);
    if (keys.length === 0) return new Set();
    const found = await this.db.query<{ idempotency_key: string }>(
      pgSql`SELECT idempotency_key
            FROM ${this.referralPayoutsTable}
            WHERE idempotency_key = ANY(${keys}::text[])
              AND voided_at IS NOT NULL`,
    );
    return new Set(found.map((r) => String(r.idempotency_key)));
  }

  private async writeClawbackLinePg(input: {
    kind: 'take_back' | 'restore';
    bonusIdHex: string;
    inviterHex: string;
    order: PgRow;
    episode: number;
    amount: number;
    currency: 'THB' | 'USD';
    partnerStatus: string;
    reason: string;
    final: boolean;
    key: string;
    nowIso: string;
  }): Promise<boolean> {
    const effectHash = lineEffectHash({
      amount: input.amount,
      currency: input.currency,
      episode: input.episode,
      kind: input.kind,
      conversion: input.bonusIdHex,
    });
    const sourceStr =
      typeof input.order.source === 'string' && input.order.source.trim()
        ? input.order.source.trim().toLowerCase().slice(0, 32)
        : 'involve';
    const finalCol = input.kind === 'take_back' ? input.final : null;
    const inserted = await this.db.queryOne<{ id: string }>(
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
              ${input.inviterHex},
              ${input.kind === 'take_back' ? 'debit' : 'credit'},
              ${String(input.amount)}::numeric,
              ${input.currency},
              ${input.reason},
              ${input.kind},
              'referral_bonus',
              ${String(input.order._id).toLowerCase()},
              ${input.bonusIdHex},
              ${String(input.order.conversion_id)},
              ${sourceStr},
              ${input.episode},
              ${input.partnerStatus},
              ${CLAWBACK_BRAND},
              ${finalCol},
              ${CLAWBACK_ADMIN_ID},
              ${CLAWBACK_ADMIN_NAME},
              ${input.key},
              ${effectHash},
              ${input.nowIso}::timestamptz,
              ${input.nowIso}::timestamptz
            )
            ON CONFLICT (user_id, idempotency_key)
              WHERE (idempotency_key > ''::text)
            DO NOTHING
            RETURNING id`,
    );
    return inserted !== null;
  }

  private async freeClawbackSlotPg(
    bonusKey: string,
    nowIso: string,
  ): Promise<boolean> {
    if (!bonusKey) return false;
    const count = await this.db.execute(
      pgSql`UPDATE ${this.referralPayoutsTable}
            SET voided_at = ${nowIso}::timestamptz,
                updated_at = ${nowIso}::timestamptz
            WHERE idempotency_key = ${bonusKey}
              AND voided_at IS NULL`,
    );
    return count > 0;
  }

  private async markTakenBackPg(
    bonus: PgRow,
    bonusIdHex: string,
    episode: number,
    final: boolean,
    nowIso: string,
    report: ReferralBonusClawbackReport,
  ): Promise<void> {
    if (final) {
      const bonusKey = String(bonus.referral_bonus_payout_key ?? '');
      if (await this.freeClawbackSlotPg(bonusKey, nowIso)) {
        report.slotsFreed += 1;
      }
    }
    if (await this.openClawbackMarkerPg(bonusIdHex, episode, final, nowIso)) {
      report.tookBack += 1;
    } else {
      report.lost += 1;
    }
  }

  private async openClawbackMarkerPg(
    bonusIdHex: string,
    episode: number,
    final: boolean,
    nowIso: string,
  ): Promise<boolean> {
    const finalAtSql = final ? pgSql`${nowIso}::timestamptz` : pgSql`NULL`;
    const countGuard =
      episode === 1
        ? pgSql`referral_bonus_reversal_count IS NULL`
        : pgSql`referral_bonus_reversal_count = ${episode - 1}`;
    const count = await this.db.execute(
      pgSql`UPDATE ${this.conversionsTable}
            SET referral_bonus_reversal_count = ${episode},
                referral_bonus_reversal_open_at = ${nowIso}::timestamptz,
                referral_bonus_reversal_final_at = ${finalAtSql},
                updated_at = ${nowIso}::timestamptz,
                ${clearConversionMarkersSql([
                  'referral_bonus_reversal_count',
                  'referral_bonus_reversal_open_at',
                  'referral_bonus_reversal_final_at',
                  'updated_at',
                  'updatedAt',
                ])}
            WHERE id = ${bonusIdHex}
              AND referral_bonus_reversal_open_at IS NULL
              AND ${countGuard}`,
    );
    return count > 0;
  }

  private async closeClawbackMarkerPg(
    bonusIdHex: string,
    episode: number,
    nowIso: string,
  ): Promise<boolean> {
    const count = await this.db.execute(
      pgSql`UPDATE ${this.conversionsTable}
            SET referral_bonus_reversal_open_at = NULL,
                updated_at = ${nowIso}::timestamptz,
                ${clearConversionMarkersSql([
                  'referral_bonus_reversal_open_at',
                  'updated_at',
                  'updatedAt',
                ])}
            WHERE id = ${bonusIdHex}
              AND referral_bonus_reversal_open_at IS NOT NULL
              AND referral_bonus_reversal_count = ${episode}`,
    );
    return count > 0;
  }

  private async finalizeClawbackMarkerPg(
    bonusIdHex: string,
    episode: number,
    nowIso: string,
  ): Promise<boolean> {
    const count = await this.db.execute(
      pgSql`UPDATE ${this.conversionsTable}
            SET referral_bonus_reversal_final_at = ${nowIso}::timestamptz,
                updated_at = ${nowIso}::timestamptz,
                ${clearConversionMarkersSql([
                  'referral_bonus_reversal_final_at',
                  'updated_at',
                  'updatedAt',
                ])}
            WHERE id = ${bonusIdHex}
              AND referral_bonus_reversal_open_at IS NOT NULL
              AND referral_bonus_reversal_count = ${episode}
              AND referral_bonus_reversal_final_at IS NULL`,
    );
    return count > 0;
  }

  private async announceClawbackNoticePg(
    callbacks: ReferralBonusClawbackCallbacks,
    kind: 'take_back' | 'restore',
    userId: string,
    idempotencyKey: string,
    notice: { amount: number; currency: 'THB' | 'USD'; reference: string },
    report: ReferralBonusClawbackReport,
  ): Promise<void> {
    if (!callbacks.notify) return;
    try {
      await Promise.resolve(
        callbacks.notify({
          kind,
          userId,
          amount: notice.amount,
          currency: notice.currency,
          reference: notice.reference,
          idempotencyKey,
        }),
      );
    } catch (error) {
      report.notifyFailed += 1;
      callbacks.logger?.warn?.(
        `Referral bonus clawback could not send a notice: ${referralDispatchErrorKind(error)}.`,
      );
    }
  }

  private async announceStoredClawbackLinePg(
    callbacks: ReferralBonusClawbackCallbacks,
    kind: 'take_back' | 'restore',
    inviterHex: string,
    key: string,
    line: PgRow,
    report: ReferralBonusClawbackReport,
  ): Promise<void> {
    const effect = lineEffectOf(line);
    const reference = (line.partner_reversal as PgRow | undefined)
      ?.conversion_id;
    if (effect === null || typeof reference !== 'string' || reference === '') {
      return;
    }
    await this.announceClawbackNoticePg(
      callbacks,
      kind,
      inviterHex,
      key,
      { ...effect, reference },
      report,
    );
  }
}

function clawbackEpisodeOf(bonus: PgRow): number {
  const count = bonus.referral_bonus_reversal_count;
  return typeof count === 'number' && Number.isInteger(count) && count > 0
    ? count
    : 0;
}

function clawbackMemberHexOf(bonus: PgRow): string | null {
  let resolved: string;
  try {
    resolved = resolveConversionUserId(bonus);
  } catch {
    return null;
  }
  if (!resolved) return null;
  const lower = resolved.toLowerCase();
  return HEX_24_RE.test(lower) ? lower : null;
}

function priceClawbackBonusPg(
  bonus: PgRow,
):
  | { amount: number; currency: 'THB' | 'USD'; inviterHex: string }
  | { skip: string } {
  const inviterHex = clawbackMemberHexOf(bonus);
  if (!inviterHex) return { skip: 'no_member' };
  const stored = bonus.currency || 'USD';
  const currency = stored === 'THB' || stored === 'USD' ? stored : null;
  if (currency === null) return { skip: 'currency_unsupported' };
  const amount = parsePgNumber(bonus.payout);
  if (
    amount === null ||
    !Number.isFinite(amount) ||
    amount <= 0 ||
    amount > MAX_CLAWBACK_LINE_AMOUNT
  ) {
    return { skip: 'amount_unreadable' };
  }
  return { amount, currency, inviterHex };
}
