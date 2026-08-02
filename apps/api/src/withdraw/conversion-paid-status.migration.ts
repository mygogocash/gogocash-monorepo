import {
  approvedConversionStatusMongoMatch,
  CANONICAL_APPROVED_CONVERSION_STATUS,
} from 'src/common/conversion-status';

/**
 * Backfill: fold every NON-CANONICAL spelling of the approved state into the
 * single canonical `'approved'`.
 *
 * Ingest has folded `paid -> approved` since the network normalizers landed, so
 * only rows written BEFORE that still carry `paid`. They mean exactly the same
 * thing — the merchant confirmed the sale — but every money-path predicate that
 * matches `'approved'` had to be widened to see them. This migration removes
 * the reason for that widening.
 *
 * Sequencing (per the repo's expand -> backfill -> contract rule):
 *   1. EXPAND   — read paths accept every spelling (already shipped).
 *   2. BACKFILL — this migration.
 *   3. CONTRACT — only once `residual_non_canonical` reads 0, narrow the read
 *      paths to an exact `'approved'` match.
 *
 * Scope is derived from `approvedConversionStatusMongoMatch()` — the exact
 * matcher the read paths use — minus the canonical literal. This is deliberate
 * and load-bearing: the read matcher is case-insensitive, so it also counts
 * `'Approved'` / `'APPROVED'` as approved money. A migration that folded only
 * `paid` would leave those rows in place, they would pass a `paid`-only
 * residual gate, and then CONTRACTING reads to an exact `'approved'` match
 * would silently drop them out of withdrawable balances, profile aggregates
 * and quest ranks. Deriving one from the other makes that drift impossible.
 *
 * Case-insensitivity is not hypothetical: dashboard.service.ts defensively
 * `$toLower`s this field, so mixed casing is not ruled out in stored data.
 *
 * Rollback: restore the previous value on exactly the `_id` set this report
 * records. A blind reverse update would flip genuinely-approved rows.
 */

/**
 * Every row the read paths treat as approved but that is NOT stored in the
 * canonical form — i.e. exactly the rows contraction would strand.
 * Fresh object per call: mongoose mutates filter objects in place.
 */
function nonCanonicalApprovedFilter(): Record<string, unknown> {
  return {
    conversion_status: {
      ...approvedConversionStatusMongoMatch(),
      $ne: CANONICAL_APPROVED_CONVERSION_STATUS,
    },
  };
}

export type PaidStatusMigrationCollection = {
  countDocuments(filter: Record<string, unknown>): Promise<number>;
  find(
    filter: Record<string, unknown>,
    options?: Record<string, unknown>,
  ): { toArray(): Promise<Array<{ _id: unknown }>> };
  updateMany(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
  ): Promise<{ modifiedCount: number }>;
};

export type ConversionPaidStatusMigrationReport = {
  /** Total conversions in the collection. */
  total: number;
  /**
   * Rows the read paths count as approved but that are not stored canonically
   * when the run started — `paid`, `Paid`, `PAID`, `Approved`, `APPROVED`, …
   */
  needs_backfill: number;
  /** `_id`s that were (or would be) rewritten — the rollback set. */
  affected_ids: string[];
  /** Rows actually rewritten. Always 0 on a dry run. */
  modified: number;
  /**
   * Non-canonical approved rows remaining AFTER the run. The contract-phase
   * gate: this must read 0 before any read path narrows to an exact
   * `'approved'` match, or those rows drop out of every balance.
   */
  residual_non_canonical: number;
  applied: boolean;
};

/**
 * Count, then (with `apply`) fold. Idempotent: a second run reports
 * `needs_backfill: 0` and modifies nothing.
 */
export async function migrateConversionPaidStatus(
  collection: PaidStatusMigrationCollection,
  options: { apply: boolean },
): Promise<ConversionPaidStatusMigrationReport> {
  const { apply } = options;

  const total = await collection.countDocuments({});
  const needsBackfill = await collection.countDocuments(
    nonCanonicalApprovedFilter(),
  );

  // Capture the rollback set BEFORE writing — after the update these rows are
  // indistinguishable from rows that were always `approved`.
  const affected = await collection
    .find(nonCanonicalApprovedFilter(), { projection: { _id: 1 } })
    .toArray();
  const affectedIds = affected.map((doc) => String(doc._id));

  let modified = 0;
  if (apply && needsBackfill > 0) {
    const result = await collection.updateMany(nonCanonicalApprovedFilter(), {
      $set: { conversion_status: CANONICAL_APPROVED_CONVERSION_STATUS },
    });
    modified = result.modifiedCount;
  }

  const residualNonCanonical = apply
    ? await collection.countDocuments(nonCanonicalApprovedFilter())
    : needsBackfill;

  return {
    total,
    needs_backfill: needsBackfill,
    affected_ids: affectedIds,
    modified,
    residual_non_canonical: residualNonCanonical,
    applied: apply,
  };
}
