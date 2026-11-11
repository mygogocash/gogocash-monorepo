import mongoose from 'mongoose';
import type { Model, Types } from 'mongoose';
import type { Conversion } from 'src/withdraw/schemas/conversion.schema';
import type { ReferralPayout } from './schemas/referral-payout.schema';
import {
  CANONICAL_APPROVED_CONVERSION_STATUS,
  canonicalConversionStatus,
  isRejectedConversionStatus,
} from 'src/common/conversion-status';
import { hasOpenPartnerReversal } from 'src/common/partner-reversal';
import { isPartnerPaidConversion } from 'src/common/partner-paid';
import { REFERRAL_BONUS_OFFER_NAME } from 'src/withdraw/synthetic-payout-conversion';
import {
  payoutRecordsDbOfModel,
  recordPayoutAfterWrite,
} from 'src/withdraw/payout-record-dual-write';
import { referralBonusSourcePayoutKey } from './referral-bonus';
import type {
  ReferralBonusAnalyticsHook,
  ReferralBonusNotifyHook,
} from './referral-bonus-hook';

/**
 * #3484 S2a: the nightly settle step for a referral bonus minted pending.
 *
 * A bonus minted at or after the partner-paid cut-over waits as `pending`: it is
 * not withdrawable, and the inviter is not told it was credited. The cut-over is
 * a fixed instant, 28 Oct 2026 00:00 Asia/Bangkok (`REFERRAL_BONUS_PARTNER_PAID_FROM`
 * in referral-bonus-hook.ts). Each night this step walks every pending bonus,
 * oldest first, and looks at the purchase that earned it:
 *
 *  - it promotes the bonus (`approved`, with the credit notice and the analytics
 *    event) only when the friend's order is partner-paid and still reads approved;
 *  - it voids the bonus when the friend's order was rejected, reversed, cancelled
 *    or declined: the bonus becomes `rejected`, and then its payout row stops
 *    counting toward the friend's ten;
 *  - it leaves the bonus pending otherwise, including a quarantined order and
 *    an order with an open partner take-back (#5862 R-L1: a take-back can be
 *    undone, so it is decided on a later run).
 *
 * Forward-only and idempotent. Every write to a bonus is a compare-and-set on its
 * `pending` status, so a second run changes nothing the first run did not. A void
 * writes the bonus first and frees the friend's slot only when that write wins. A
 * repair at the start of each apply run frees any slot a crash left counted.
 */

/** Bonuses read per page, oldest first. */
const REFERRAL_BONUS_SETTLE_PAGE_SIZE = 200;

/**
 * The most pages one nightly run reads. The pending set is walked to its end
 * unless it is longer than this, and a run that stops here reports `capped`.
 */
const REFERRAL_BONUS_SETTLE_MAX_PAGES = 50;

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
  // #3107 D3-B: a partner reversal after Confirmed keeps the friend's order
  // approved and takes its cashback back as a line. #5862 R-L1: that line can
  // be undone (the partner confirms the order again and the marker is
  // cleared), so the bonus holds while the take-back is open and a later run
  // decides it: promoted once the marker is gone, voided only on a real
  // rejection above. Its slot in the friend's ten stays counted meanwhile.
  if (hasOpenPartnerReversal(source)) {
    return { action: 'hold' };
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
type SettlePayoutModel = Pick<Model<ReferralPayout>, 'find' | 'updateOne'>;

/** The friend order a bonus names: its network id and its purchase payout key. */
type FriendOrderKey = { conversionId: number; payoutKey: string };

function friendOrderKeyOf(
  bonus: Record<string, unknown>,
): FriendOrderKey | null {
  const payoutKey = referralBonusSourcePayoutKey(
    String(bonus.referral_bonus_payout_key ?? ''),
  );
  const conversionId = bonus.referral_bonus_source_conversion_id;
  if (payoutKey === null || typeof conversionId !== 'number') return null;
  return { conversionId, payoutKey };
}

const pairKeyOf = (conversionId: number, payoutKey: string) =>
  JSON.stringify([conversionId, payoutKey]);

/**
 * The friend orders for one page of bonuses. ONE `$in` query reads them by
 * network id and payout key, and they are grouped in memory by BOTH, so a row
 * joins only the bonus it truly belongs to. Network ids are not unique across
 * networks, which is why the id alone never selects an order.
 */
export async function readFriendOrders(
  conversionModel: SettleConversionModel,
  bonuses: Record<string, unknown>[],
): Promise<Map<string, Record<string, unknown>[]>> {
  const orders = new Map<string, Record<string, unknown>[]>();
  const named = bonuses
    .map(friendOrderKeyOf)
    .filter((key): key is FriendOrderKey => key !== null);
  if (named.length === 0) return orders;
  const rows = (await conversionModel
    .find(
      {
        conversion_id: mongoose.trusted({
          $in: [...new Set(named.map((key) => key.conversionId))],
        }),
        legacy_point_payout_key: mongoose.trusted({
          $in: [...new Set(named.map((key) => key.payoutKey))],
        }),
      },
      {
        conversion_id: 1,
        legacy_point_payout_key: 1,
        source: 1,
        conversion_status: 1,
        partner_status: 1,
        partner_paid_at: 1,
        legacy_point_reconciliation_status: 1,
        partner_reversal_open_at: 1,
      },
    )
    .lean()) as unknown as Record<string, unknown>[];
  for (const row of rows) {
    const pair = pairKeyOf(
      Number(row.conversion_id),
      String(row.legacy_point_payout_key),
    );
    orders.set(pair, [...(orders.get(pair) ?? []), row]);
  }
  return orders;
}

/** The one friend order a bonus names, or null when none or several match. */
export function friendOrderFor(
  bonus: Record<string, unknown>,
  orders: Map<string, Record<string, unknown>[]>,
): Record<string, unknown> | null {
  const named = friendOrderKeyOf(bonus);
  if (named === null) return null;
  const candidates =
    orders.get(pairKeyOf(named.conversionId, named.payoutKey)) ?? [];
  return candidates.length === 1 ? candidates[0] : null;
}

type PageCursor = { datetime: Date; _id: unknown };

/**
 * The next page of pending bonuses, oldest first. Keyset pagination on
 * `(datetime_conversion, _id)`: the cursor is the last row read, so a bonus that
 * leaves `pending` on this run never shifts the rows that follow it.
 */
async function readPendingPage(
  conversionModel: SettleConversionModel,
  pageSize: number,
  cursor: PageCursor | null,
): Promise<Record<string, unknown>[]> {
  const pending = {
    // Every bonus row carries its payout key. This predicate is the one the bonus
    // index is declared on (`uniq_referral_bonus_payout`), so MongoDB can use that
    // index when it exists. The index is built only by
    // `migrate:money-collection-indexes`; it was absent in production on
    // 28 Oct 2026 until that migration is applied.
    referral_bonus_payout_key: mongoose.trusted({ $type: 'string' }),
    offer_name: REFERRAL_BONUS_OFFER_NAME,
    conversion_status: 'pending',
  };
  const filter: Record<string, unknown> =
    cursor === null
      ? pending
      : {
          ...pending,
          $or: [
            { datetime_conversion: mongoose.trusted({ $gt: cursor.datetime }) },
            {
              datetime_conversion: cursor.datetime,
              _id: mongoose.trusted({ $gt: cursor._id }),
            },
          ],
        };
  return (await conversionModel
    .find(filter, null, {
      limit: pageSize,
      sort: { datetime_conversion: 1, _id: 1 },
    })
    .lean()) as unknown as Record<string, unknown>[];
}

export type ReferralBonusSettleReport = {
  /** Pending bonuses read across every page of this run. */
  scanned: number;
  promoted: number;
  voided: number;
  /** Left pending: its friend order is found, and does not settle it yet. */
  waiting: number;
  /** Left pending: no single friend order matches it, so nothing is decided. */
  unmatched: number;
  /** A write whose bonus had already moved on, so it changed nothing. */
  lost: number;
  /** A bonus, a page or the repair that threw. The rest of the run still ran. */
  failed: number;
  /** Payout rows whose slot the repair freed. Apply runs only. */
  repaired: number;
  /** True when the page cap ended the walk while more bonuses may follow. */
  capped: boolean;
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
  /** The analytics event for a paid bonus. Sent once per bonus, at promotion. */
  analytics?: ReferralBonusAnalyticsHook;
  logger?: { log(message: string): void; error(message: string): void };
};

/** The kind of a failure, never its text: the text can carry member data. */
function errorKind(error: unknown): string {
  return error instanceof Error ? error.name : 'UnknownError';
}

/** A compare-and-set that matched and changed its bonus. */
export function wonCompareAndSet(write: unknown): boolean {
  return (write as { modifiedCount?: number } | null)?.modifiedCount === 1;
}

function emptyReport(): ReferralBonusSettleReport {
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

/**
 * The credit notice and the analytics event for a promoted bonus, sent once the
 * promotion has won. Neither can fail the bonus: it is promoted already, and a
 * retry would find nothing to do.
 */
async function announcePromotion(
  deps: ReferralBonusSettleDeps,
  bonus: Record<string, unknown>,
): Promise<void> {
  const userId = String(bonus.user_id);
  const amount = Number(bonus.payout);
  const currency = String(bonus.currency);
  const idempotencyKey = String(bonus.referral_bonus_payout_key);
  if (deps.notify) {
    try {
      await deps.notify({ userId, amount, currency, idempotencyKey });
    } catch {
      // Intentionally silent. Mail must not turn a promotion into a failure.
    }
  }
  if (deps.analytics) {
    try {
      await deps.analytics({
        referrerId: userId,
        bonus: amount,
        currency,
        idempotencyKey,
      });
    } catch {
      // Intentionally silent. Analytics must not turn a promotion into a failure.
    }
  }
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
  // #3114 S2b: the bonus's payout record follows it; never throws.
  await recordPayoutAfterWrite(payoutRecordsDbOfModel(deps.conversionModel), {
    origin: 'conversions',
    match: { _id: bonus._id as Types.ObjectId },
  });
  // #3484 S2b (M1): the payout row carries the day it was paid, so the ledger and
  // the insights window a paid bonus by it. A stamped row is not matched again.
  await deps.referralPayoutModel.updateOne(
    { idempotency_key: String(bonus.referral_bonus_payout_key), paid_at: null },
    { $set: { paid_at: now } },
  );
  await announcePromotion(deps, bonus);
}

async function voidBonus(
  deps: ReferralBonusSettleDeps,
  bonus: Record<string, unknown>,
  reason: string,
  now: Date,
  report: ReferralBonusSettleReport,
): Promise<void> {
  // The bonus is the decision. Its compare-and-set comes first, and the friend's
  // slot is freed only when it wins, so a bonus that left pending meanwhile frees
  // nothing.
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
  // #3114 S2b: the bonus's payout record follows it; never throws.
  await recordPayoutAfterWrite(payoutRecordsDbOfModel(deps.conversionModel), {
    origin: 'conversions',
    match: { _id: bonus._id as Types.ObjectId },
  });
  // A crash before this write leaves one slot counted for one night. The repair
  // at the start of the next apply run frees it.
  const key = String(bonus.referral_bonus_payout_key);
  const payoutWrite = await deps.referralPayoutModel.updateOne(
    { idempotency_key: key, voided_at: null },
    { $set: { voided_at: now } },
  );
  // #3484 S2b (L3): the bonus is marked only when its payout row exists and is
  // voided. A row still open after this write means there was no row to free.
  const freed =
    wonCompareAndSet(payoutWrite) || (await payoutRowIsVoided(deps, key));
  if (!freed) return;
  // The mark comes after the slot is freed, so the repair reads only a void whose
  // slot is still counted. A crash before it re-reads the bonus once.
  await deps.conversionModel.updateOne(
    { _id: bonus._id },
    { $set: { referral_bonus_slot_freed_at: now } },
  );
}

/** True when a payout row with this key exists and is already voided (#3484 S2b L3). */
async function payoutRowIsVoided(
  deps: ReferralBonusSettleDeps,
  key: string,
): Promise<boolean> {
  const rows = (await deps.referralPayoutModel
    .find({ idempotency_key: key }, { voided_at: 1 })
    .lean()) as unknown as Record<string, unknown>[];
  return rows.some((row) => Boolean(row.voided_at));
}

/**
 * The slots a crash left counted. A void writes the bonus first and its payout
 * row second, so a crash between the two leaves a bonus rejected with a void
 * reason and a payout row that still counts toward the friend's ten. This finds
 * those payout rows, with one `$in` query on their keys, and frees them.
 *
 * #3484 S2b: the query reads only voided bonuses with no `referral_bonus_slot_freed_at`
 * mark, so its cost follows the crash leftovers, not every void ever made. Each
 * bonus it read is marked once its payout row is freed (or was already), so a
 * later run does not read it again. A crash between the two writes re-reads
 * that bonus once, and the write is then a no-op.
 */
async function repairVoidedSlots(
  deps: ReferralBonusSettleDeps,
  now: Date,
  report: ReferralBonusSettleReport,
): Promise<void> {
  try {
    const voided = (await deps.conversionModel
      .find(
        {
          offer_name: REFERRAL_BONUS_OFFER_NAME,
          conversion_status: 'rejected',
          referral_bonus_void_reason: mongoose.trusted({ $type: 'string' }),
          referral_bonus_payout_key: mongoose.trusted({ $type: 'string' }),
          referral_bonus_slot_freed_at: null,
        },
        { _id: 1, referral_bonus_payout_key: 1 },
      )
      .lean()) as unknown as Record<string, unknown>[];
    const keys = [
      ...new Set(voided.map((row) => String(row.referral_bonus_payout_key))),
    ];
    if (keys.length === 0) return;
    // #3484 S2b (L3): every payout row with one of these keys is read, whatever its
    // voided_at. Only a row still open is freed, and only a bonus whose row exists
    // is marked.
    const found = (await deps.referralPayoutModel
      .find(
        { idempotency_key: mongoose.trusted({ $in: keys }) },
        { idempotency_key: 1, voided_at: 1 },
      )
      .lean()) as unknown as Record<string, unknown>[];
    for (const row of found) {
      const write = await deps.referralPayoutModel.updateOne(
        { _id: row._id, voided_at: null },
        { $set: { voided_at: now } },
      );
      if (wonCompareAndSet(write)) report.repaired += 1;
    }
    const foundKeys = new Set(found.map((row) => String(row.idempotency_key)));
    for (const row of voided) {
      if (!foundKeys.has(String(row.referral_bonus_payout_key))) continue;
      await deps.conversionModel.updateOne(
        { _id: row._id },
        { $set: { referral_bonus_slot_freed_at: now } },
      );
    }
  } catch (error) {
    report.failed += 1;
    deps.logger?.error(
      `Referral bonus settle could not repair the freed slots: ${errorKind(error)}.`,
    );
  }
}

/** Settles one bonus. A throw is counted, and the run goes on. */
async function settleOne(
  deps: ReferralBonusSettleDeps,
  bonus: Record<string, unknown>,
  orders: Map<string, Record<string, unknown>[]>,
  input: { mode: ReferralBonusSettleMode; now: Date },
  report: ReferralBonusSettleReport,
): Promise<void> {
  try {
    const order = friendOrderFor(bonus, orders);
    if (order === null) {
      report.unmatched += 1;
      return;
    }
    const verdict = settleVerdictFor(order);
    if (verdict.action === 'hold') {
      report.waiting += 1;
      return;
    }
    if (input.mode === 'dry-run') {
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
      return;
    }
    if (verdict.action === 'promote') {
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

/**
 * One nightly pass over every pending bonus, oldest first, in pages. `off` reads
 * nothing and writes nothing. `dry-run` reads, logs what a write run would do, and
 * writes nothing. An apply run first repairs the slots a crash left counted. A
 * bonus whose settlement throws is counted, and the pass goes on.
 */
export async function settleReferralBonuses(
  deps: ReferralBonusSettleDeps,
  input: { mode: ReferralBonusSettleMode; now: Date; batchSize?: number },
): Promise<ReferralBonusSettleReport> {
  const report = emptyReport();
  if (input.mode === 'off') return report;
  const pageSize = input.batchSize ?? REFERRAL_BONUS_SETTLE_PAGE_SIZE;

  if (input.mode === 'apply') await repairVoidedSlots(deps, input.now, report);

  let cursor: PageCursor | null = null;
  for (let page = 1; page <= REFERRAL_BONUS_SETTLE_MAX_PAGES; page += 1) {
    let rows: Record<string, unknown>[];
    let orders: Map<string, Record<string, unknown>[]>;
    try {
      rows = await readPendingPage(deps.conversionModel, pageSize, cursor);
      orders = await readFriendOrders(deps.conversionModel, rows);
    } catch (error) {
      report.failed += 1;
      deps.logger?.error(
        `Referral bonus settle could not read a page of pending bonuses: ${errorKind(error)}.`,
      );
      return report;
    }
    report.scanned += rows.length;
    for (const bonus of rows) {
      await settleOne(deps, bonus, orders, input, report);
    }
    // A short page is the end of the pending set.
    if (rows.length < pageSize) return report;
    const last = rows[rows.length - 1];
    cursor = {
      datetime: last.datetime_conversion as Date,
      _id: last._id,
    };
  }
  report.capped = true;
  return report;
}
