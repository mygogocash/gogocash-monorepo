import { canonicalConversionStatus } from 'src/common/conversion-status';
import { canonicalConversionIdentity } from '../quest-task-engine/conversion-provider-identity';
import { resolveConversionUserId } from 'src/withdraw/conversion-user-id.util';
import {
  type ConversionStateModel,
  type MemberStateReader,
  MongoLegacyPurchaseAdapter,
} from './legacy-purchase.mongo.adapter';
import type { LegacyPurchasePort } from './legacy-purchase.port';

/** Reversal identity — deliberately distinct from the payout key so the add
 * and the remove rows can coexist under the unique idempotency index. */
export function legacyPurchaseReversalKey(
  conversion: Record<string, unknown>,
): string {
  return `legacy:purchase:reversal:conversion:${canonicalConversionIdentity(conversion)}`;
}

const REVERSIBLE_STATUSES = new Set(['rejected', 'reversed']);

interface ReversibleConversion {
  _id: unknown;
  conversion_id: number;
  conversion_status?: string;
  add_point?: boolean;
  user_id?: { toString(): string } | string;
  aff_sub1?: string;
  legacy_point_reconciliation_status?: string;
  legacy_point_payout_key?: string;
  legacy_point_amount?: number;
  legacy_point_reversal_key?: string;
}

/*
 * #6403 Part 15b: the reversal reads no member, so the adapter it builds gets
 * no User model. A member read through it is refused, never answered empty.
 */
const NO_MEMBER_READS: MemberStateReader = {
  findById() {
    throw new Error('The purchase reversal reads no member');
  },
};

interface PointReverser {
  removePointsFromUser(
    userId: string,
    points: number,
    conversionId: number,
    action: string | undefined,
    idempotencyKey: string,
  ): Promise<unknown>;
}

/**
 * Undo a legacy purchase cashback whose conversion has since been rejected or
 * reversed by the network.
 *
 * Mirrors `awardReconciledPurchaseConversion`'s CAS discipline
 * (`legacy-purchase-writer.ts`): every money-relevant precondition read from
 * the caller-supplied snapshot — status, the frozen amount, the payout key —
 * is re-asserted atomically in the claim filter, not just checked once
 * up front. The reconciliation planner can rewrite `legacy_point_amount` and
 * `legacy_point_payout_key` on a completed row (`legacy-reward-reconciliation.ts`),
 * and Involve's authoritative re-ingest can flip `conversion_status`
 * (`conversion-lifecycle.service.ts`) between when this function's caller
 * took its snapshot and when the claim runs; none of that may slip through
 * an unpinned filter and debit a stale or disputed amount.
 */
export async function reverseCompletedPurchaseConversion(
  conversion: ReversibleConversion,
  dependencies: {
    conversionModel?: ConversionStateModel;
    purchases?: LegacyPurchasePort;
    pointService: PointReverser;
    now?: Date;
  },
) {
  /*
   * #6403 Part 15b: the purchase row is claimed and read only through
   * `LegacyPurchasePort`. The caller still hands over the Conversion model, so
   * it is wrapped here, as the writer does; building the adapter reads
   * nothing.
   */
  const purchases: LegacyPurchasePort =
    dependencies.purchases ??
    (() => {
      if (!dependencies.conversionModel) {
        throw new Error('LegacyPurchasePort or conversionModel is required');
      }
      return new MongoLegacyPurchaseAdapter(
        dependencies.conversionModel,
        NO_MEMBER_READS,
      );
    })();
  // Canonical (trims as well as lowercases). Neither 'paid' nor 'approved' is
  // reversible, so the paid->approved fold cannot change a branch here — this
  // strictly adds .trim(), so a padded ' rejected ' is still clawed back.
  const status = canonicalConversionStatus(conversion.conversion_status);
  if (!REVERSIBLE_STATUSES.has(status)) {
    throw new Error(
      `Purchase conversion status ${status || '(unset)'} is not reversible`,
    );
  }

  const reversalKey = legacyPurchaseReversalKey(
    conversion as unknown as Record<string, unknown>,
  );

  // A live snapshot already quarantined BY THIS reversal — proven by the key
  // it carries, never by the status alone — is a resumable retry (a prior
  // invocation's claim succeeded but the process crashed before the debit),
  // not a fresh, unpaid conversion.
  const resumingThisReversal =
    conversion.legacy_point_reconciliation_status === 'quarantined' &&
    conversion.legacy_point_reversal_key === reversalKey;

  if (
    !resumingThisReversal &&
    (conversion.legacy_point_reconciliation_status !== 'completed' ||
      conversion.add_point !== true)
  ) {
    throw new Error('Purchase conversion is not reversible: it never paid out');
  }
  const amount = conversion.legacy_point_amount;
  if (!Number.isSafeInteger(amount) || Number(amount) < 0) {
    throw new Error('Frozen purchase Point amount is invalid or missing');
  }
  // Every other claim pin fails closed on absence. This one does not: BSON's
  // default ignoreUndefined strips an `undefined` filter value before the
  // wire, so an unpinned/missing payout key would silently vanish from the
  // CAS filter instead of blocking the claim — the wrong direction for a
  // debit. Guard it explicitly before the claim is ever attempted.
  if (!conversion.legacy_point_payout_key) {
    throw new Error('Purchase conversion payout key is missing');
  }

  const userId = resolveConversionUserId(conversion);

  // Claim the reversal before mutating the ledger. Pin every precondition —
  // status, frozen amount, and payout key — so a stale snapshot cannot win
  // this CAS: a corrected amount or rewritten payout key from the
  // reconciliation planner, or a status the network flipped back to
  // approved, all lose the match and fall through to the fence-lost check
  // below instead of silently debiting the wrong number or a condemned row.
  const claim = await purchases.claimReversal({
    id: conversion._id,
    payoutKey: conversion.legacy_point_payout_key,
    // The reversible check above proved the snapshot carries a status; the
    // claim pins it exactly as the snapshot holds it.
    conversionStatus: conversion.conversion_status as string,
    amount: Number(amount),
    reversalKey,
    reversedAt: dependencies.now ?? new Date(),
  });
  if (claim === 'lost') {
    // 'quarantined' is the reconciliation planner's shared anomaly marker —
    // it is also written for unrelated data-integrity holds (amount/currency
    // mismatches, lineage conflicts, missing manifests, ...). Only OUR
    // reversal key proves this run's claim (or an earlier, crashed run of
    // this exact reversal) actually won; the status alone must never be
    // trusted as that proof, or a condemned row could be debited anyway.
    const winner = await purchases.purchaseRow(conversion._id);
    if (winner?.legacy_point_reversal_key !== reversalKey) {
      throw new Error('Purchase conversion reversal fence was lost');
    }
  }

  // Idempotent by reversalKey: safe to re-run after a crash, including a
  // resumed retry whose claim already succeeded in a prior invocation.
  await dependencies.pointService.removePointsFromUser(
    userId,
    Number(amount),
    conversion.conversion_id,
    'purchase_reversal',
    reversalKey,
  );

  return { reversal_key: reversalKey, amount: Number(amount) };
}
