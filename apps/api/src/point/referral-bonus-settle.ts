import type { Model } from 'mongoose';
import type { Conversion } from 'src/withdraw/schemas/conversion.schema';
import type { ReferralPayout } from './schemas/referral-payout.schema';
import {
  CANONICAL_APPROVED_CONVERSION_STATUS,
  canonicalConversionStatus,
  isRejectedConversionStatus,
} from 'src/common/conversion-status';
import { isPartnerPaidConversion } from 'src/common/partner-paid';
import { REFERRAL_BONUS_OFFER_NAME } from 'src/withdraw/synthetic-payout-conversion';
import { referralBonusSourcePayoutKey } from './referral-bonus';
import type { ReferralBonusNotifyHook } from './referral-bonus-hook';

/**
 * #3484 S2a: the nightly settle step for a referral bonus minted pending.
 *
 * A bonus minted at or after the partner-paid cut-over waits as `pending`: it is
 * not withdrawable, and the inviter is not told it was credited. Each night this
 * step looks at every pending bonus against the purchase that earned it:
 *
 *  - it promotes the bonus (`approved`, and the credit notice goes out) only when
 *    the friend's order is partner-paid and still reads approved;
 *  - it voids the bonus when the friend's order was rejected, reversed, cancelled
 *    or declined: the bonus becomes `rejected`, and its payout row stops counting
 *    toward the friend's ten;
 *  - it leaves the bonus pending otherwise, including a quarantined order.
 *
 * Forward-only and idempotent. Every write is a compare-and-set on the bonus's
 * `pending` status, so a second run changes nothing the first run did not.
 */

/** How many pending bonuses one nightly pass settles, oldest first. */
const REFERRAL_BONUS_SETTLE_BATCH = 200;

export type ReferralBonusSettleMode = 'off' | 'dry-run' | 'apply';

/**
 * `REFERRAL_BONUS_SETTLE_ENABLED`, read on every run. Exactly `1` applies, exactly
 * `dry-run` reports what it would do and writes nothing, and anything else is
 * off. The step also needs the stack to own the crons (`CRON_ENABLED`), as the
 * other worker crons do.
 */
export function referralBonusSettleMode(input: {
  cronEnabled: boolean;
  setting?: string;
}): ReferralBonusSettleMode {
  if (!input.cronEnabled) return 'off';
  if (input.setting === '1') return 'apply';
  if (input.setting === 'dry-run') return 'dry-run';
  return 'off';
}

type SettleVerdict =
  | { action: 'promote' }
  | { action: 'void'; reason: string }
  | { action: 'hold' };

/**
 * What the friend's purchase says about its bonus. Pure, so the rule can be
 * pinned without a database. Rejection is judged first, so a partner-paid order
 * that was later rejected is voided and never promoted (S1 review L3).
 */
function settleVerdictFor(source: Record<string, unknown>): SettleVerdict {
  if (isRejectedConversionStatus(source.conversion_status)) {
    const word = String(source.conversion_status).trim().toLowerCase();
    return { action: 'void', reason: `source_${word}` };
  }
  // A `quarantined` status is not approved, so it holds below as well. The
  // reconciliation planner's quarantine marker is a separate hold of its own.
  const reconciliationHold =
    source.legacy_point_reconciliation_status === 'quarantined';
  const approved =
    canonicalConversionStatus(source.conversion_status) ===
    CANONICAL_APPROVED_CONVERSION_STATUS;
  if (!reconciliationHold && approved && isPartnerPaidConversion(source)) {
    return { action: 'promote' };
  }
  return { action: 'hold' };
}

type SettleConversionModel = Pick<Model<Conversion>, 'find' | 'updateOne'>;
type SettlePayoutModel = Pick<Model<ReferralPayout>, 'updateOne'>;

/**
 * The purchase that earned a bonus, found by its network id AND its payout key.
 * The id alone is not unique across networks, so it never selects a row by
 * itself. Null unless exactly one row matches.
 */
async function findSourcePurchase(
  conversionModel: SettleConversionModel,
  bonus: Record<string, unknown>,
): Promise<Record<string, unknown> | null> {
  const sourceKey = referralBonusSourcePayoutKey(
    String(bonus.referral_bonus_payout_key ?? ''),
  );
  const sourceConversionId = bonus.referral_bonus_source_conversion_id;
  if (sourceKey === null || typeof sourceConversionId !== 'number') return null;
  const matches = (await conversionModel
    .find(
      { conversion_id: sourceConversionId, legacy_point_payout_key: sourceKey },
      null,
      { limit: 2 },
    )
    .lean()) as unknown as Record<string, unknown>[];
  return matches.length === 1 ? matches[0] : null;
}

export type ReferralBonusSettleReport = {
  /** Pending bonuses read in this pass. */
  scanned: number;
  promoted: number;
  voided: number;
  /** Left pending: the friend's order does not settle them yet. */
  held: number;
  /** A write whose bonus had already moved on, so it changed nothing. */
  lost: number;
  /** A bonus whose settlement threw. The rest of the batch still ran. */
  failed: number;
  /** Dry run only: what a write run would promote. */
  wouldPromote: number;
  /** Dry run only: what a write run would void. */
  wouldVoid: number;
};

export type ReferralBonusSettleDeps = {
  conversionModel: SettleConversionModel;
  referralPayoutModel: SettlePayoutModel;
  /** The credit notice. Sent once per bonus, at promotion, never at mint. */
  notify?: ReferralBonusNotifyHook;
  logger?: { log(message: string): void; error(message: string): void };
};

/** The kind of a failure, never its text: the text can carry member data. */
function errorKind(error: unknown): string {
  return error instanceof Error ? error.name : 'UnknownError';
}

/** A compare-and-set that matched and changed its bonus. */
function wonCompareAndSet(write: unknown): boolean {
  return (write as { modifiedCount?: number } | null)?.modifiedCount === 1;
}

async function promoteBonus(
  deps: ReferralBonusSettleDeps,
  bonus: Record<string, unknown>,
  now: Date,
  report: ReferralBonusSettleReport,
): Promise<void> {
  const write = await deps.conversionModel.updateOne(
    { _id: bonus._id, conversion_status: 'pending' },
    {
      $set: {
        conversion_status: CANONICAL_APPROVED_CONVERSION_STATUS,
        referral_bonus_settled_at: now,
      },
    },
  );
  if (!wonCompareAndSet(write)) {
    report.lost += 1;
    return;
  }
  report.promoted += 1;
  if (!deps.notify) return;
  try {
    await deps.notify({
      userId: String(bonus.user_id),
      amount: Number(bonus.payout),
      currency: String(bonus.currency),
      idempotencyKey: String(bonus.referral_bonus_payout_key),
    });
  } catch {
    // Intentionally silent. The bonus is promoted already, so a retry would find
    // nothing to do, and mail must not turn a promotion into a failure.
  }
}

async function voidBonus(
  deps: ReferralBonusSettleDeps,
  bonus: Record<string, unknown>,
  reason: string,
  now: Date,
  report: ReferralBonusSettleReport,
): Promise<void> {
  // The payout row goes first. A crash between the two writes leaves the bonus
  // pending, so the next pass repeats both, and `voided_at` keeps its first time.
  await deps.referralPayoutModel.updateOne(
    {
      idempotency_key: String(bonus.referral_bonus_payout_key),
      voided_at: null,
    },
    { $set: { voided_at: now } },
  );
  const write = await deps.conversionModel.updateOne(
    { _id: bonus._id, conversion_status: 'pending' },
    {
      $set: {
        conversion_status: 'rejected',
        referral_bonus_void_reason: reason,
      },
    },
  );
  if (!wonCompareAndSet(write)) {
    report.lost += 1;
    return;
  }
  report.voided += 1;
}

/**
 * One nightly pass over the pending bonuses. `off` reads nothing and writes
 * nothing. `dry-run` reads, logs what a write run would do, and writes nothing.
 * A bonus whose settlement throws is counted and the pass goes on.
 */
export async function settleReferralBonuses(
  deps: ReferralBonusSettleDeps,
  input: { mode: ReferralBonusSettleMode; now: Date; batchSize?: number },
): Promise<ReferralBonusSettleReport> {
  const report: ReferralBonusSettleReport = {
    scanned: 0,
    promoted: 0,
    voided: 0,
    held: 0,
    lost: 0,
    failed: 0,
    wouldPromote: 0,
    wouldVoid: 0,
  };
  if (input.mode === 'off') return report;

  let pending: Record<string, unknown>[];
  try {
    pending = (await deps.conversionModel
      .find(
        {
          // Every bonus row carries its payout key, and this predicate matches the
          // partial unique index on it (`uniq_referral_bonus_payout`), so the nightly
          // scan reads bonus rows only, not the whole conversions collection.
          referral_bonus_payout_key: { $type: 'string' },
          offer_name: REFERRAL_BONUS_OFFER_NAME,
          conversion_status: 'pending',
        },
        null,
        {
          limit: input.batchSize ?? REFERRAL_BONUS_SETTLE_BATCH,
          sort: { datetime_conversion: 1, _id: 1 },
        },
      )
      .lean()) as unknown as Record<string, unknown>[];
  } catch (error) {
    report.failed += 1;
    deps.logger?.error(
      `Referral bonus settle could not read the pending bonuses: ${errorKind(error)}.`,
    );
    return report;
  }
  report.scanned = pending.length;

  for (const bonus of pending) {
    try {
      const source = await findSourcePurchase(deps.conversionModel, bonus);
      const verdict: SettleVerdict = source
        ? settleVerdictFor(source)
        : { action: 'hold' };
      if (verdict.action === 'hold') {
        report.held += 1;
      } else if (input.mode === 'dry-run') {
        const id = String(bonus._id);
        if (verdict.action === 'promote') {
          report.wouldPromote += 1;
          deps.logger?.log(
            `Referral bonus settle (dry-run) would promote ${id}.`,
          );
        } else {
          report.wouldVoid += 1;
          deps.logger?.log(`Referral bonus settle (dry-run) would void ${id}.`);
        }
      } else if (verdict.action === 'promote') {
        await promoteBonus(deps, bonus, input.now, report);
      } else {
        await voidBonus(deps, bonus, verdict.reason, input.now, report);
      }
    } catch (error) {
      report.failed += 1;
      deps.logger?.error(
        `Referral bonus settle could not settle one bonus: ${errorKind(error)}.`,
      );
    }
  }
  return report;
}
