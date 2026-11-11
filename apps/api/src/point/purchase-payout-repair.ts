import mongoose from 'mongoose';
import { approvedConversionStatusMongoMatch } from '../common/conversion-status';
import { legacyPurchasePointKey } from '../tasks/legacy-reward-identity';
import { SYNTHETIC_PAYOUT_OFFER_NAMES } from '../withdraw/synthetic-payout-conversion';

/**
 * Repair for the nightly purchase payout, which grants a member's cashback
 * points, their inviter's referral bonus and the confirmation notice.
 *
 * Audited 2026-09-18: that scan has been finding nothing to pay, for two
 * independent reasons.
 *
 *  1. It only considers conversions stamped `ready`. The one piece of code that
 *     writes that value sits behind `runLegacyRewardReconciliation`, whose only
 *     caller is `scripts/reconcile-legacy-quest-rewards.ts` — a file with no
 *     schedule, no route and not even an npm alias. Unless an operator ran it by
 *     hand, nothing is ever ready and the scan reports success over an empty
 *     list.
 *  2. Its window looked back 10 days from `datetime_conversion`, the day the
 *     member SHOPPED. A network confirms a purchase weeks later, so by the time
 *     the money is real the row has already left the window, and nothing ever
 *     looks at it again.
 *
 * `ready` is not an approval step — `assertReadyIdentity` recomputes the payout
 * key and refuses to pay unless the stored one matches. It is an idempotency
 * fence, frozen ahead of the write so a re-run cannot mint a second identity for
 * the same purchase. So the repair is to stamp that fence on a schedule, not to
 * run the legacy quest migration nightly.
 *
 * OFF BY DEFAULT. Fixing both at once can make a backlog of genuinely-owed
 * payments become payable in a single night, and money that has never moved
 * should not start moving as a side effect of a merge. Same three states as the
 * referral reconciler: report first, write only on the literal word.
 */

export type PurchasePayoutRepairMode = 'off' | 'dry' | 'apply';

/**
 * How far back the repaired scan looks, anchored on APPROVAL rather than the
 * shopping date. Affiliate networks confirm weeks after the purchase, and the
 * old 10-day shopping-date window put most real approvals permanently out of
 * reach. Ninety days covers the slow networks with room to spare while still
 * bounding the nightly query.
 */
export const PURCHASE_PAYOUT_REPAIR_WINDOW_DAYS = 90;

/**
 * The version `assertReadyIdentity` demands; a stamp at any other is refused.
 *
 * Not exported: nothing outside this module should be choosing a stamp version,
 * and the dead-code gate fails on an export no caller consumes.
 */
const PURCHASE_PAYOUT_RECONCILIATION_VERSION = 1;

export function purchasePayoutRepairMode(input: {
  cronEnabled: boolean;
  repair?: string;
}): PurchasePayoutRepairMode {
  // An unset flag keeps the pre-repair behaviour exactly, so merging this
  // changes nothing until somebody decides otherwise.
  const raw = input.repair?.trim().toLowerCase();
  if (!input.cronEnabled || !raw) return 'off';
  return raw === 'apply' ? 'apply' : 'dry';
}

/**
 * Which purchases the nightly scan should consider.
 *
 * Anchored on the lifecycle transition — the moment the network told us the
 * purchase was approved — because that is when the money became real. The
 * fallback covers rows ingested before lifecycle tracking existed, which still
 * carry only their shopping date.
 *
 * Both branches stay bounded at `now`: a provider clock running fast must not
 * let a future-dated row jump the queue.
 */
export function purchaseAwardWindow(input: {
  now: Date;
  windowDays: number;
}): Record<string, unknown> {
  const days = Math.max(1, Math.floor(input.windowDays));
  const cutoff = new Date(input.now.getTime() - days * 24 * 60 * 60 * 1000);
  const span = mongoose.trusted({ $gte: cutoff, $lt: input.now });
  return {
    $or: [
      { lifecycle_occurred_at: span },
      {
        lifecycle_occurred_at: mongoose.trusted({ $exists: false }),
        datetime_conversion: span,
      },
    ],
  };
}

/**
 * #3100: the money conditions every "still owed points" read shares with the
 * nightly scan (approved, points never added, a payout to pay). A fresh object
 * per call, because Mongoose mutates filters in place.
 */
export function purchasePointsUnpaidFilter(): Record<string, unknown> {
  return {
    conversion_status: approvedConversionStatusMongoMatch(),
    add_point: mongoose.trusted({ $ne: true }),
    payout: mongoose.trusted({ $gt: 0 }),
  };
}

/**
 * #3100: a MEMBER's purchase still owed its points. The owner's list rule
 * (2 Oct 2026): members only, never a GoGoCash payout row, and never a row a
 * person quarantined. A guest click (`user_id:guest`) has nobody to pay.
 */
export function memberPurchasePointsOwedFilter(): Record<string, unknown> {
  return {
    $and: [
      purchasePointsUnpaidFilter(),
      { quest_synthetic_reward: mongoose.trusted({ $ne: true }) },
      {
        offer_name: mongoose.trusted({
          $nin: [...SYNTHETIC_PAYOUT_OFFER_NAMES],
        }),
      },
      {
        legacy_point_reconciliation_status: mongoose.trusted({
          $ne: 'quarantined',
        }),
      },
      {
        $or: [
          { user_id: mongoose.trusted({ $exists: true, $ne: null }) },
          {
            aff_sub1: mongoose.trusted({ $regex: '^user_id:[0-9a-fA-F]{24}$' }),
          },
        ],
      },
    ],
  };
}

export type PurchasePayoutStampPlan =
  | { ok: true; payoutKey: string; update: Record<string, unknown> }
  | { ok: false; reason: string };

/**
 * Whether one conversion should be stamped payable, and with what.
 *
 * Pure so the refusals can be proved without a database. The key is derived
 * with the SAME function the writer uses to check it — a stamp that computed it
 * any other way would lock that purchase out of payment permanently.
 */
export function planPurchasePayoutStamp(
  conversion: Record<string, unknown>,
  now: Date,
): PurchasePayoutStampPlan {
  // Settled first: a paid row must never be re-opened by a repair.
  if (conversion.add_point === true)
    return { ok: false, reason: 'already_paid' };

  const status = conversion.legacy_point_reconciliation_status;
  // Quarantine is a human deciding this row is wrong. Stamping it would
  // overrule that decision silently, which is exactly what a repair must not do.
  if (status === 'quarantined') return { ok: false, reason: 'quarantined' };

  const payoutKey = legacyPurchasePointKey(conversion);
  if (
    status === 'ready' &&
    conversion.legacy_point_reconciliation_version ===
      PURCHASE_PAYOUT_RECONCILIATION_VERSION &&
    conversion.legacy_point_payout_key === payoutKey
  ) {
    return { ok: false, reason: 'already_ready' };
  }

  const payout = Number(conversion.payout ?? 0);
  if (!Number.isFinite(payout) || payout <= 0) {
    return { ok: false, reason: 'no_payout' };
  }

  return {
    ok: true,
    payoutKey,
    update: {
      legacy_point_reconciliation_status: 'ready',
      legacy_point_reconciliation_version:
        PURCHASE_PAYOUT_RECONCILIATION_VERSION,
      legacy_point_payout_key: payoutKey,
      legacy_point_reconciled_at: now,
      // #3100 slice 3: closed leaderboard months stay frozen (founder, 2 and
      // 30 Oct 2026), so every purchase this repair makes payable is credited
      // to the balance only. Written with the stamp, and the stamp is written
      // in `apply` only, so nothing changes while the switch is `dry`.
      legacy_point_balance_only: true,
    },
  };
}
