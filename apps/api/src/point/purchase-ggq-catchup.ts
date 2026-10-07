/**
 * #3100 — one-time catch-up for approved purchases that still owe GGQ points.
 *
 * The nightly `PURCHASE_PAYOUT_REPAIR` job only looks back 90 days from
 * approval. Rows older than that age out of the report forever even though
 * the member is still owed. This catch-up has no approval-date window: it
 * finds every approved, unpaid, member-owned purchase and (on apply) stamps
 * it payable then credits GGQ points — without touching the referral bonus.
 *
 * Dry-run by default. Points and referral are separate payouts (#3101); this
 * path never wires a referral hook. Closed leaderboard months stay frozen
 * because `addPointsToUser` credits the points balance only.
 *
 * Never run --apply against production from an agent. Founder/ops only after
 * dry-run review — see docs/runbooks/3100-purchase-ggq-points-catchup.md.
 */

import { approvedConversionStatusMongoMatch } from 'src/common/conversion-status';
import { legacyPurchasePointKey } from 'src/tasks/legacy-reward-identity';
import {
  awardReconciledPurchaseConversion,
  type ReferralBonusHook,
} from 'src/tasks/legacy-purchase-writer';
import { notASyntheticPayoutFilter } from 'src/withdraw/synthetic-payout-conversion';
import {
  isGuestAffSub,
  parseUserIdFromAffSub1,
  resolveConversionUserId,
} from 'src/withdraw/conversion-user-id.util';
import { conversionApprovedAt } from './referral-bonus-launch';
import { planPurchasePayoutStamp } from './purchase-payout-repair';

export type PurchaseGgqCatchupMode = 'dry-run' | 'apply';

export type PurchaseGgqCatchupRow = {
  conversionMongoId: string;
  conversionId: number;
  memberUserId: string;
  shop: string;
  approvedAt: string | null;
  pointsDue: number;
  payoutKey: string;
  needsStamp: boolean;
  olderThanRepairWindow: boolean;
};

export type PurchaseGgqCatchupSkip = {
  conversionMongoId: string;
  conversionId: number;
  reason: string;
};

export type PurchaseGgqCatchupReport = {
  mode: PurchaseGgqCatchupMode;
  scanned: number;
  owed: number;
  olderThanRepairWindow: number;
  stamped: number;
  awarded: number;
  skipped: number;
  failed: number;
  skips: PurchaseGgqCatchupSkip[];
  rows: PurchaseGgqCatchupRow[];
};

/**
 * Mongo filter for the catch-up cohort.
 *
 * No approval-date window — that is the whole reason this exists beside the
 * 90-day nightly repair. Members only; synthetic payouts and guest clicks out.
 */
export function purchaseGgqCatchupCandidateFilter(): Record<string, unknown> {
  return {
    $and: [
      { conversion_status: approvedConversionStatusMongoMatch() },
      { add_point: { $ne: true } },
      { payout: { $gt: 0 } },
      notASyntheticPayoutFilter,
      {
        $or: [
          { user_id: { $exists: true, $ne: null } },
          { aff_sub1: { $regex: '^user_id:[0-9a-fA-F]{24}$' } },
        ],
      },
      { aff_sub1: { $ne: 'user_id:guest' } },
    ],
  };
}

export function estimatePurchaseGgqPoints(
  conversion: Record<string, unknown>,
  thbPerUsd: number,
): number {
  const frozen = Number(conversion.legacy_point_amount);
  if (Number.isSafeInteger(frozen) && frozen >= 0) return frozen;

  const sale = Number(conversion.sale_amount);
  if (!Number.isFinite(sale) || sale < 0) return 0;
  const currency = String(conversion.currency || 'THB').toUpperCase();
  const amount =
    currency === 'USD' ? Math.floor(sale * thbPerUsd) : Math.floor(sale);
  return Number.isSafeInteger(amount) && amount >= 0 ? amount : 0;
}

function shopLabel(conversion: Record<string, unknown>): string {
  const name = String(conversion.offer_name ?? '').trim();
  if (name) return name;
  const id = conversion.offer_id;
  if (id !== undefined && id !== null && String(id).trim()) {
    return `offer:${String(id)}`;
  }
  return 'unknown';
}

function tryMemberUserId(conversion: Record<string, unknown>): string | null {
  if (isGuestAffSub(conversion.aff_sub1 as string | undefined)) return null;
  try {
    return resolveConversionUserId(
      conversion as {
        user_id?: { toString(): string } | string;
        aff_sub1?: string;
      },
    );
  } catch {
    const direct = conversion.user_id?.toString().trim() ?? '';
    const affiliate = parseUserIdFromAffSub1(
      conversion.aff_sub1 as string | undefined,
    );
    return direct || affiliate || null;
  }
}

/**
 * Plan one conversion for the catch-up list.
 *
 * Pure so refusals can be proved without a database. A row already stamped
 * `ready` still owes points until `add_point` is true — the nightly award
 * window may have left it behind.
 */
export function planPurchaseGgqCatchupRow(
  conversion: Record<string, unknown>,
  input: { now: Date; thbPerUsd: number; repairWindowDays?: number },
):
  | { ok: true; row: PurchaseGgqCatchupRow }
  | { ok: false; skip: PurchaseGgqCatchupSkip } {
  const conversionMongoId = String(conversion._id ?? '');
  const conversionId = Number(conversion.conversion_id ?? 0);
  const baseSkip = {
    conversionMongoId,
    conversionId: Number.isFinite(conversionId) ? conversionId : 0,
  };

  if (conversion.add_point === true) {
    return { ok: false, skip: { ...baseSkip, reason: 'already_paid' } };
  }

  const memberUserId = tryMemberUserId(conversion);
  if (!memberUserId) {
    return { ok: false, skip: { ...baseSkip, reason: 'no_member' } };
  }

  const stamp = planPurchasePayoutStamp(conversion, input.now);
  let needsStamp = false;
  let payoutKey: string;
  // TS 7: narrow with `in` — boolean discriminants alone do not.
  if ('payoutKey' in stamp && stamp.ok) {
    needsStamp = true;
    payoutKey = stamp.payoutKey;
  } else if ('reason' in stamp && stamp.reason === 'already_ready') {
    payoutKey = legacyPurchasePointKey(conversion);
  } else if ('reason' in stamp) {
    return { ok: false, skip: { ...baseSkip, reason: stamp.reason } };
  } else {
    return { ok: false, skip: { ...baseSkip, reason: 'unknown' } };
  }
  const pointsDue = estimatePurchaseGgqPoints(conversion, input.thbPerUsd);
  if (pointsDue <= 0) {
    return { ok: false, skip: { ...baseSkip, reason: 'no_points' } };
  }

  const approved = conversionApprovedAt(conversion);
  const windowDays = input.repairWindowDays ?? 90;
  const cutoff = new Date(
    input.now.getTime() - windowDays * 24 * 60 * 60 * 1000,
  );
  const olderThanRepairWindow = !approved || approved < cutoff;

  return {
    ok: true,
    row: {
      conversionMongoId,
      conversionId,
      memberUserId,
      shop: shopLabel(conversion),
      approvedAt: approved ? approved.toISOString() : null,
      pointsDue,
      payoutKey,
      needsStamp,
      olderThanRepairWindow,
    },
  };
}

export function planPurchaseGgqCatchup(
  conversions: readonly Record<string, unknown>[],
  input: { now: Date; thbPerUsd: number; repairWindowDays?: number },
): {
  rows: PurchaseGgqCatchupRow[];
  skips: PurchaseGgqCatchupSkip[];
} {
  const rows: PurchaseGgqCatchupRow[] = [];
  const skips: PurchaseGgqCatchupSkip[] = [];
  for (const conversion of conversions) {
    const planned = planPurchaseGgqCatchupRow(conversion, input);
    // TS 7: narrow with `in` — boolean discriminants alone do not.
    if ('row' in planned && planned.ok) {
      rows.push(planned.row);
    } else if ('skip' in planned) {
      skips.push(planned.skip);
    }
  }
  return { rows, skips };
}

export type PurchaseGgqCatchupDeps = {
  now: Date;
  thbPerUsd: number;
  repairWindowDays?: number;
  stamp: (
    conversionId: unknown,
    update: Record<string, unknown>,
  ) => Promise<boolean>;
  award: (
    conversion: Record<string, unknown>,
  ) => Promise<{ ok: true } | { ok: false; reason: string }>;
  /**
   * Test seam: prove the award path never receives a referral hook.
   * Production always passes undefined.
   */
  referralBonus?: ReferralBonusHook;
};

/**
 * Run the catch-up. Dry-run returns the full owed list and writes nothing.
 * Apply stamps then awards points only — never the referral bonus.
 */
export async function runPurchaseGgqCatchup(
  conversions: readonly Record<string, unknown>[],
  options: { apply: boolean },
  deps: PurchaseGgqCatchupDeps,
): Promise<PurchaseGgqCatchupReport> {
  const { rows, skips } = planPurchaseGgqCatchup(conversions, {
    now: deps.now,
    thbPerUsd: deps.thbPerUsd,
    repairWindowDays: deps.repairWindowDays,
  });

  const report: PurchaseGgqCatchupReport = {
    mode: options.apply ? 'apply' : 'dry-run',
    scanned: conversions.length,
    owed: rows.length,
    olderThanRepairWindow: rows.filter((row) => row.olderThanRepairWindow)
      .length,
    stamped: 0,
    awarded: 0,
    skipped: skips.length,
    failed: 0,
    skips: options.apply ? [] : skips,
    rows: options.apply ? [] : rows,
  };

  if (!options.apply) return report;

  // Catch-up must never pay referral — the writer only marks referral owed
  // when a hook is wired. Leave it undefined even if a test seam is present.
  if (deps.referralBonus) {
    throw new Error(
      'Purchase GGQ catch-up refuses a referral bonus hook; points and referral are separate payouts',
    );
  }

  const byId = new Map(
    conversions.map((row) => [String(row._id ?? ''), row] as const),
  );

  for (const plan of rows) {
    const conversion = byId.get(plan.conversionMongoId);
    if (!conversion) {
      report.failed += 1;
      continue;
    }
    try {
      if (plan.needsStamp) {
        const stamp = planPurchasePayoutStamp(conversion, deps.now);
        if (!stamp.ok) {
          report.failed += 1;
          continue;
        }
        const stamped = await deps.stamp(
          (conversion as { _id: unknown })._id,
          stamp.update,
        );
        if (!stamped) {
          report.failed += 1;
          continue;
        }
        report.stamped += 1;
        Object.assign(conversion, stamp.update);
      }

      const awarded = await deps.award(conversion);
      if (awarded.ok) report.awarded += 1;
      else report.failed += 1;
    } catch {
      report.failed += 1;
    }
  }

  return report;
}

/**
 * Award helper for the apply path: points only, no referral, no notify.
 * Reuses the same writer the nightly job uses so idempotency keys match.
 */
export async function awardPurchaseGgqCatchupConversion(
  conversion: Record<string, unknown>,
  deps: {
    conversionModel: {
      updateOne(
        filter: Record<string, unknown>,
        update: Record<string, unknown>,
      ): Promise<{ modifiedCount?: number; matchedCount?: number }>;
      findOne(filter: Record<string, unknown>): {
        lean(): Promise<Record<string, unknown> | null>;
      };
    };
    pointService: {
      addPointsToUser(
        userId: string,
        points: number,
        conversionId: number,
        action?: string,
        idempotencyKey?: string,
      ): Promise<unknown>;
    };
    thbPerUsd: number;
    now: Date;
  },
): Promise<{ ok: true } | { ok: false; reason: string }> {
  try {
    await awardReconciledPurchaseConversion(conversion as never, {
      conversionModel: deps.conversionModel as never,
      pointService: deps.pointService,
      thbPerUsd: deps.thbPerUsd,
      now: deps.now,
      // Deliberately omit referralBonus and notify — points-only catch-up.
    });
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.name : 'AwardFailed',
    };
  }
}
