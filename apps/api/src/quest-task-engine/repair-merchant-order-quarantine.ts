/**
 * #3093 — clean-up for `quest_conversion_quarantine` rows the old
 * merchant-order fence parked as `merchant_order_identity_conflict`.
 *
 * This NEVER moves money. The archive version re-ingested the parked payload
 * as authoritative; that payload is a months-old snapshot, and an
 * authoritative ingest outranks newer partner state, so an order the partner
 * has since rejected could be paid again. The quarantine schema already says
 * the parked payload "is never promoted on its own". Money moves only through
 * the partner re-read (`reconcile:involve-pending-cohorts`, admin "Refresh
 * from partner"), which reads the partner's current status through the
 * lifecycle with forward-only statuses.
 *
 * What this does:
 *  - dry-run (default): classify every pending row against the FIXED fence and
 *    the conversion's current status, read-only;
 *  - apply: mark `resolved` only rows whose conversion the partner has since
 *    settled (approved or rejected) and whose order the fixed fence no longer
 *    sees as a repeat. A conditional update, so a second run changes nothing.
 *
 * The receipt carries quarantine ids, provider conversion ids, merchant ids and
 * counts only: never an order number, a product name or a member.
 */
import mongoose from 'mongoose';
import { canonicalConversionStatus } from 'src/common/conversion-status';

import {
  canonicalConversionAddress,
  canonicalConversionIdentity,
  type CanonicalConversionAddress,
} from './conversion-provider-identity';
import {
  MERCHANT_ORDER_IDENTITY_CONFLICT_REASON,
  type MerchantOrderIdentityStrategy,
  merchantOrderClaim,
  merchantOrderExistingOwnerFilter,
} from './merchant-order-claim';

export const MERCHANT_ORDER_IDENTITY_CONFLICT =
  MERCHANT_ORDER_IDENTITY_CONFLICT_REASON;

export type MerchantOrderQuarantineRow = {
  _id?: unknown;
  status?: unknown;
  reason?: unknown;
  source?: unknown;
  provider_account?: unknown;
  provider_conversion_id?: unknown;
  payload?: Record<string, unknown> | null;
};

/**
 * - `resolve`: the partner has settled the conversion since; bookkeeping only.
 * - `needs_partner_reread`: still Pending, or never stored. The fixed fence
 *   lets the partner re-read move it; then run this again.
 * - `needs_review`: the fixed fence still sees another conversion on the same
 *   order (a possible true repeat), or the row cannot be read. Never automatic.
 */
export type MerchantOrderRepairAction =
  'resolve' | 'needs_partner_reread' | 'needs_review';

export type MerchantOrderFenceState =
  'skipped' | 'clear' | 'conflict' | 'unreadable';

export type MerchantOrderConversionState =
  'missing' | 'pending' | 'approved' | 'rejected' | 'other';

export type MerchantOrderQuarantinePlan = {
  quarantineId: string;
  source: string;
  providerConversionId: string;
  merchantId: number | null;
  strategy: MerchantOrderIdentityStrategy | 'none';
  fence: MerchantOrderFenceState;
  conversion: MerchantOrderConversionState;
  action: MerchantOrderRepairAction;
  /** The settled conversion's latest lifecycle transition, when it has one. */
  resolutionTransitionId?: string;
};

/** Read-only access the plan needs. */
export type MerchantOrderQuarantineReader = {
  /** One `conversions` row matching the filter, or null. */
  findOne(
    filter: Record<string, unknown>,
  ): Promise<Record<string, unknown> | null>;
  /** The canonical identity that owns a merchant-order claim, or null. */
  claimOwner(claimId: string): Promise<string | null>;
};

export type MerchantOrderQuarantineRepairDeps =
  MerchantOrderQuarantineReader & {
    /**
     * Mark one quarantine row resolved, only while it is still a pending
     * merchant-order conflict. True when this call changed it.
     */
    markResolved(
      quarantineId: unknown,
      resolutionTransitionId?: string,
    ): Promise<boolean>;
  };

export type MerchantOrderQuarantineRepairReport = {
  mode: 'dry-run' | 'apply';
  scanned: number;
  planned: number;
  skipped: number;
  byAction: Record<MerchantOrderRepairAction, number>;
  byStrategy: Record<string, number>;
  resolved: number;
  /** Apply found the row already resolved (or no longer pending). */
  unchanged: number;
  failed: number;
  /** Every `needs_review` row, for a person to adjudicate. */
  review: MerchantOrderQuarantinePlan[];
};

const REJECTED_STATUSES = new Set([
  'rejected',
  'reversed',
  'cancelled',
  'declined',
]);

function conversionState(
  row: Record<string, unknown> | null,
): MerchantOrderConversionState {
  if (!row) return 'missing';
  const status = canonicalConversionStatus(row.conversion_status);
  if (status === 'approved') return 'approved';
  if (status === 'pending') return 'pending';
  return REJECTED_STATUSES.has(status) ? 'rejected' : 'other';
}

/** The conversion this parked payload belongs to, as the lifecycle finds it. */
async function currentConversion(
  payload: Record<string, unknown>,
  address: CanonicalConversionAddress,
  reader: MerchantOrderQuarantineReader,
): Promise<Record<string, unknown> | null> {
  const byAddress = await reader.findOne({ ...address });
  if (byAddress) return byAddress;
  if (
    address.source !== 'involve' ||
    payload.conversion_id === undefined ||
    payload.conversion_id === null
  ) {
    return null;
  }
  // Pre-provider-identity Involve rows carry only the raw conversion id.
  return reader.findOne({
    conversion_id: payload.conversion_id,
    $or: [
      { source: 'involve' },
      { source: mongoose.trusted({ $exists: false }) },
    ],
  });
}

/** What the FIXED fence would decide for this payload today. */
async function fenceState(
  payload: Record<string, unknown>,
  address: CanonicalConversionAddress,
  reader: MerchantOrderQuarantineReader,
): Promise<MerchantOrderFenceState> {
  const claim = merchantOrderClaim(payload, address);
  if (!claim) return 'skipped';
  const filter = merchantOrderExistingOwnerFilter(claim);
  if (filter) {
    const existing = await reader.findOne(filter);
    if (existing) {
      try {
        if (canonicalConversionIdentity(existing) !== claim.canonicalIdentity) {
          return 'conflict';
        }
      } catch {
        // Mirrors the lifecycle: an owner we cannot identify is a conflict.
        return 'conflict';
      }
    }
  }
  const owner = await reader.claimOwner(claim.claimId);
  return owner && owner !== claim.canonicalIdentity ? 'conflict' : 'clear';
}

function isPendingConflict(row: MerchantOrderQuarantineRow): boolean {
  return (
    row.status === 'pending' && row.reason === MERCHANT_ORDER_IDENTITY_CONFLICT
  );
}

export async function planMerchantOrderQuarantineRepair(
  rows: readonly MerchantOrderQuarantineRow[],
  reader: MerchantOrderQuarantineReader,
): Promise<MerchantOrderQuarantinePlan[]> {
  const plans: MerchantOrderQuarantinePlan[] = [];
  for (const row of rows) {
    if (!isPendingConflict(row)) continue;
    const base = {
      quarantineId: String(row._id ?? ''),
      source: String(row.source ?? 'unknown'),
      providerConversionId: String(row.provider_conversion_id ?? ''),
    };
    const payload =
      row.payload &&
      typeof row.payload === 'object' &&
      !Array.isArray(row.payload)
        ? row.payload
        : null;
    let address: CanonicalConversionAddress | null = null;
    try {
      address = payload ? canonicalConversionAddress(payload) : null;
    } catch {
      address = null;
    }
    if (!payload || !address) {
      plans.push({
        ...base,
        merchantId: null,
        strategy: 'none',
        fence: 'unreadable',
        conversion: 'missing',
        action: 'needs_review',
      });
      continue;
    }

    const claim = merchantOrderClaim(payload, address);
    const rawMerchantId = Number(payload.merchant_id);
    const fence = await fenceState(payload, address, reader);
    const current = await currentConversion(payload, address, reader);
    const conversion = conversionState(current);
    const action: MerchantOrderRepairAction =
      fence === 'conflict' || conversion === 'other'
        ? 'needs_review'
        : conversion === 'approved' || conversion === 'rejected'
          ? 'resolve'
          : 'needs_partner_reread';
    const transitionId = current?.lifecycle_transition_id;
    plans.push({
      ...base,
      merchantId:
        claim?.merchantId ??
        (Number.isSafeInteger(rawMerchantId) && rawMerchantId > 0
          ? rawMerchantId
          : null),
      strategy: claim?.strategy ?? 'none',
      fence,
      conversion,
      action,
      ...(action === 'resolve' && typeof transitionId === 'string'
        ? { resolutionTransitionId: transitionId }
        : {}),
    });
  }
  return plans;
}

export async function runMerchantOrderQuarantineRepair(
  rows: readonly MerchantOrderQuarantineRow[],
  options: { apply: boolean },
  deps: MerchantOrderQuarantineRepairDeps,
): Promise<MerchantOrderQuarantineRepairReport> {
  const plans = await planMerchantOrderQuarantineRepair(rows, deps);
  const report: MerchantOrderQuarantineRepairReport = {
    mode: options.apply ? 'apply' : 'dry-run',
    scanned: rows.length,
    planned: plans.length,
    skipped: rows.length - plans.length,
    byAction: { resolve: 0, needs_partner_reread: 0, needs_review: 0 },
    byStrategy: {},
    resolved: 0,
    unchanged: 0,
    failed: 0,
    review: plans.filter((plan) => plan.action === 'needs_review'),
  };
  for (const plan of plans) {
    report.byAction[plan.action] += 1;
    report.byStrategy[plan.strategy] =
      (report.byStrategy[plan.strategy] ?? 0) + 1;
  }
  if (!options.apply) return report;

  const idOf = new Map(
    rows
      .filter(isPendingConflict)
      .map((row) => [String(row._id ?? ''), row._id] as const),
  );
  for (const plan of plans) {
    if (plan.action !== 'resolve') continue;
    try {
      const changed = await deps.markResolved(
        idOf.get(plan.quarantineId),
        plan.resolutionTransitionId,
      );
      if (changed) report.resolved += 1;
      else report.unchanged += 1;
    } catch {
      report.failed += 1;
    }
  }
  return report;
}
