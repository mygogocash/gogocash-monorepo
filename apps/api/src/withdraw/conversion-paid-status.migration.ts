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
 *   2. LIFECYCLE SWEEP — `TasksService.changeConversionPaid()`, via
 *      GET /tasks/update-conversions-paid-to-approved/:id.
 *   3. BACKFILL — this migration, as the sweeper for whatever step 2 could not
 *      upsert.
 *   4. CONTRACT — only once `residual_non_canonical` reads 0, narrow the read
 *      paths to an exact `'approved'` match.
 *
 * STEP 2 MUST PRECEDE STEP 3, and the runner enforces it with
 * `--confirm-lifecycle-swept`. This migration writes `conversion_status`
 * directly. `changeConversionPaid()` instead re-ingests each row through
 * `ConversionIngestService.upsertConversion(..., { authoritative: true })`,
 * which records a quest conversion transition and emits the outbox event that
 * carries the purchase into v2 quest progress and rewards.
 *
 * Run this first and that is lost irrecoverably through the normal tooling: the
 * row becomes exactly `'approved'`, so it no longer matches
 * `changeConversionPaid()`'s non-canonical filter and can never be routed
 * through the lifecycle afterwards. The purchase stays absent from quest
 * progress unless the provider happens to resend it. The status bytes would
 * look correct while the member quietly loses quest credit.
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
 * Rollback: for each entry in the report's `affected`, restore that row's
 * `previous_status`. The preimages are carried per row because they are not
 * uniform — a blind reverse update to `'paid'` would corrupt rows that were
 * spelled `'Approved'`, and a blind reverse over a broad filter would flip rows
 * that were always canonical.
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
  ): {
    toArray(): Promise<Array<{ _id: unknown; conversion_status?: unknown }>>;
  };
  updateOne(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
  ): Promise<{ modifiedCount: number }>;
};

/** One row this run rewrote, with the value it held beforehand. */
export type ConversionPaidStatusPreimage = {
  _id: string;
  previous_status: string;
};

export type ConversionPaidStatusMigrationReport = {
  /** Total conversions in the collection. */
  total: number;
  /**
   * Rows the read paths count as approved but that are not stored canonically
   * when the run started — `paid`, `Paid`, `PAID`, `Approved`, `APPROVED`, …
   */
  needs_backfill: number;
  /**
   * THE ROLLBACK SET. On apply these are the rows this run actually rewrote,
   * each with the exact value it held beforehand — a row is listed only after
   * its compare-and-swap reported a modification. On a dry run these are the
   * candidates and their current values.
   *
   * Carries `previous_status` because the preimages are NOT uniform: a row may
   * have been 'paid', 'Paid', '  PAID  ' or 'Approved'. Reverting them all to
   * 'paid' would corrupt the ones that were never spelled that way.
   */
  affected: ConversionPaidStatusPreimage[];
  /**
   * Rows captured in the scan whose status changed underneath this run (a live
   * postback moved them to rejected/reversed before the write landed). Their
   * compare-and-swap matched nothing, so they were NOT rewritten and are NOT in
   * the rollback set. Non-empty means the collection was live during the run.
   */
  skipped_changed_underfoot: string[];
  /** Rows actually rewritten. Always 0 on a dry run; equals affected.length. */
  modified: number;
  /**
   * Non-canonical approved rows remaining AFTER the run. The contract-phase
   * gate: this must read 0 before any read path narrows to an exact
   * `'approved'` match, or those rows drop out of every balance.
   */
  residual_non_canonical: number;
  applied: boolean;
};

function statusOf(row: { conversion_status?: unknown }): string {
  return typeof row.conversion_status === 'string' ? row.conversion_status : '';
}

/**
 * Count, then (with `apply`) fold. Idempotent: a second run reports
 * `needs_backfill: 0` and modifies nothing.
 *
 * Each row is rewritten with a compare-and-swap pinned to BOTH its `_id` and
 * the exact status bytes the scan observed, rather than by re-running the broad
 * filter in a single `updateMany`.
 *
 * That matters because this may run while authoritative postbacks are live. A
 * captured `paid` row can legitimately transition to `rejected` between the
 * scan and the write. A broad `updateMany` re-evaluates its filter at write
 * time and correctly skips such a row — but the pre-write scan result would
 * still advertise its id as changed, and following the documented rollback
 * would restore a genuinely rejected conversion to `paid`, re-crediting
 * cashback that was deliberately reversed. The CAS makes the receipt describe
 * exactly what was written: a row that moved is reported under
 * `skipped_changed_underfoot` instead.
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

  // Capture ids AND preimages before writing: afterwards these rows are
  // indistinguishable from rows that were always canonical.
  const candidates = await collection
    .find(nonCanonicalApprovedFilter(), {
      projection: { _id: 1, conversion_status: 1 },
    })
    .toArray();

  const affected: ConversionPaidStatusPreimage[] = [];
  const skippedChangedUnderfoot: string[] = [];

  if (apply) {
    for (const row of candidates) {
      const previousStatus = statusOf(row);
      const result = await collection.updateOne(
        // Pinned to the observed bytes — if anything moved this row since the
        // scan, this matches nothing and the row is left alone.
        { _id: row._id, conversion_status: previousStatus },
        { $set: { conversion_status: CANONICAL_APPROVED_CONVERSION_STATUS } },
      );
      if (result.modifiedCount > 0) {
        affected.push({
          _id: String(row._id),
          previous_status: previousStatus,
        });
      } else {
        skippedChangedUnderfoot.push(String(row._id));
      }
    }
  } else {
    for (const row of candidates) {
      affected.push({ _id: String(row._id), previous_status: statusOf(row) });
    }
  }

  const residualNonCanonical = apply
    ? await collection.countDocuments(nonCanonicalApprovedFilter())
    : needsBackfill;

  return {
    total,
    needs_backfill: needsBackfill,
    affected,
    skipped_changed_underfoot: skippedChangedUnderfoot,
    modified: apply ? affected.length : 0,
    residual_non_canonical: residualNonCanonical,
    applied: apply,
  };
}
