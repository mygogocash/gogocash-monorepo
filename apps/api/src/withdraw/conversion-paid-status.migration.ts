/**
 * Backfill: fold legacy `conversion_status: 'paid'` rows into the single
 * canonical `'approved'` state.
 *
 * Ingest has folded `paid -> approved` since the network normalizers landed, so
 * only rows written BEFORE that still carry `paid`. They mean exactly the same
 * thing — the merchant confirmed the sale — but every money-path predicate that
 * matches `'approved'` had to be widened to `$in: ['approved','paid']` to see
 * them. This migration removes the reason for that widening.
 *
 * Sequencing (per the repo's expand -> backfill -> contract rule):
 *   1. EXPAND   — read paths accept both spellings (already shipped).
 *   2. BACKFILL — this migration.
 *   3. CONTRACT — only once `residual_paid` reads 0, drop `'paid'` from
 *      STORED_APPROVED_CONVERSION_STATUSES and its call sites.
 *
 * Match is case-insensitive on purpose: dashboard.service.ts defensively
 * `$toLower`s the field, so mixed casing ('Paid', 'PAID') is not ruled out.
 *
 * Rollback: re-set `conversion_status: 'paid'` on exactly the `_id` set this
 * report records. A blind reverse update would flip genuinely-approved rows.
 */

/** Case-insensitive, fully-anchored match for the legacy spelling. */
export const LEGACY_PAID_STATUS_FILTER = {
  conversion_status: { $regex: '^paid$', $options: 'i' },
} as const;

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
  /** Rows still stored as `paid` (any casing) when the run started. */
  needs_backfill: number;
  /** `_id`s that were (or would be) rewritten — the rollback set. */
  affected_ids: string[];
  /** Rows actually rewritten. Always 0 on a dry run. */
  modified: number;
  /**
   * Rows still stored as `paid` AFTER the run. The Phase-3 contract gate:
   * this must read 0 before any read path narrows back to `'approved'`.
   */
  residual_paid: number;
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
  const needsBackfill = await collection.countDocuments({
    ...LEGACY_PAID_STATUS_FILTER,
  });

  // Capture the rollback set BEFORE writing — after the update these rows are
  // indistinguishable from rows that were always `approved`.
  const affected = await collection
    .find({ ...LEGACY_PAID_STATUS_FILTER }, { projection: { _id: 1 } })
    .toArray();
  const affectedIds = affected.map((doc) => String(doc._id));

  let modified = 0;
  if (apply && needsBackfill > 0) {
    const result = await collection.updateMany(
      { ...LEGACY_PAID_STATUS_FILTER },
      { $set: { conversion_status: 'approved' } },
    );
    modified = result.modifiedCount;
  }

  const residualPaid = apply
    ? await collection.countDocuments({ ...LEGACY_PAID_STATUS_FILTER })
    : needsBackfill;

  return {
    total,
    needs_backfill: needsBackfill,
    affected_ids: affectedIds,
    modified,
    residual_paid: residualPaid,
    applied: apply,
  };
}
