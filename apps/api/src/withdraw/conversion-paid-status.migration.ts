import {
  anomalousApprovedConversionStatusMongoMatch,
  CANONICAL_APPROVED_CONVERSION_STATUS,
} from 'src/common/conversion-status';
import { partnerPaidWordToKeep } from 'src/common/partner-paid';
import {
  canonicalConversionAddress,
  type CanonicalConversionAddress,
} from 'src/quest-task-engine/conversion-provider-identity';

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
 * STEP 2 MUST PRECEDE STEP 3. This migration writes `conversion_status`
 * directly. `changeConversionPaid()` instead re-ingests each row through
 * `ConversionIngestService.upsertConversion(..., { authoritative: true })`,
 * which records a quest conversion transition and emits the outbox event that
 * carries the purchase into v2 quest progress and rewards.
 *
 * Canonicalise first and that is lost irrecoverably through the normal tooling:
 * the row becomes exactly `'approved'`, so it no longer matches
 * `changeConversionPaid()`'s non-canonical filter and can never be routed
 * through the lifecycle afterwards. The status bytes would look correct while
 * the member quietly loses quest credit.
 *
 * The ordering is ENFORCED PER ROW, not asserted. `--confirm-lifecycle-swept`
 * alone would be worthless: `changeConversionPaid()` reports every ATTEMPTED
 * row as modified, the endpoint discards its result entirely, and
 * `upsertConversion` fails non-throwingly (quarantined / duplicate / stale /
 * null). An operator can therefore run the sweep, see nothing wrong, and still
 * have rows that were never journaled.
 *
 * So each candidate is checked against `quest_conversion_transitions` before it
 * is touched. A row with no transition is skipped and reported under
 * `skipped_missing_lifecycle`; because it is skipped, it keeps
 * `residual_non_canonical` above zero, which blocks the contract phase until it
 * is genuinely reconciled.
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
      ...anomalousApprovedConversionStatusMongoMatch(),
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
    toArray(): Promise<Array<Record<string, unknown> & { _id: unknown }>>;
  };
  updateOne(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
  ): Promise<{ modifiedCount: number }>;
};

/**
 * `quest_conversion_transitions` — the journal the lifecycle sweep writes.
 *
 * Rows are addressed by the persisted TUPLE (`source`, `provider_account`,
 * `provider_conversion_id`), which is also the unique index. There is no
 * `conversion_identity` field on this collection — that lives on
 * `quest_task_conversion_state`, a different collection.
 */
export type PaidStatusLifecycleCollection = {
  find(
    filter: Record<string, unknown>,
    options?: Record<string, unknown>,
  ): {
    toArray(): Promise<
      Array<{
        source?: unknown;
        provider_account?: unknown;
        provider_conversion_id?: unknown;
        transition_version?: unknown;
        to_status?: unknown;
        quarantined?: unknown;
      }>
    >;
  };
};

/**
 * Join key for a transition tuple. NUL-separated because the parts are free
 * text: a space or colon could appear inside a provider_conversion_id and make
 * two distinct tuples collide into one key.
 */
function addressKey(address: {
  source: string;
  provider_account: string;
  provider_conversion_id: string;
}): string {
  return [
    address.source,
    address.provider_account,
    address.provider_conversion_id,
  ].join('\u0000');
}

/** Mongo `$or` is bounded per query; keep each round trip sane. */
const LIFECYCLE_LOOKUP_CHUNK = 500;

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
  /**
   * Rows with NO entry in `quest_conversion_transitions` — the lifecycle sweep
   * either never reached them or failed on them non-throwingly (quarantined,
   * duplicate, stale, or `upsertConversion` returning null).
   *
   * These are left untouched on purpose. Canonicalising them would make them
   * exactly `'approved'`, after which `changeConversionPaid()` can never find
   * them again and the purchase silently loses its quest transition and outbox
   * event forever. Leaving them also keeps `residual_non_canonical` above zero,
   * so the contract phase stays blocked until they are genuinely reconciled.
   */
  skipped_missing_lifecycle: string[];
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

function statusOf(row: Record<string, unknown>): string {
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
  lifecycleTransitions: PaidStatusLifecycleCollection,
  options: { apply: boolean },
): Promise<ConversionPaidStatusMigrationReport> {
  const { apply } = options;

  const total = await collection.countDocuments({});
  const needsBackfill = await collection.countDocuments(
    nonCanonicalApprovedFilter(),
  );

  // Capture ids, preimages AND provider identity before writing: afterwards
  // these rows are indistinguishable from rows that were always canonical.
  const candidates = await collection
    .find(nonCanonicalApprovedFilter(), {
      projection: {
        _id: 1,
        conversion_status: 1,
        source: 1,
        provider_account: 1,
        network_account: 1,
        provider_conversion_id: 1,
        conversion_id: 1,
      },
    })
    .toArray();

  // Machine-verified lifecycle receipt. `changeConversionPaid()` reports every
  // ATTEMPTED row as modified, so its success cannot be taken on trust —
  // `upsertConversion` has non-throwing failure outcomes (quarantined /
  // duplicate / stale / null). Ask the journal directly which of these rows
  // actually landed an approved transition.
  //
  // Addressed by the PERSISTED TUPLE. quest_conversion_transitions has no
  // `conversion_identity` field (that is on quest_task_conversion_state), and
  // querying one would silently match nothing, marking every candidate as
  // unjournaled and making the backfill permanently inapplicable.
  const addressByRow = new Map<number, string>();
  const wanted = new Map<string, CanonicalConversionAddress>();
  candidates.forEach((row, index) => {
    try {
      const address = canonicalConversionAddress(row);
      const key = addressKey(address);
      addressByRow.set(index, key);
      wanted.set(key, address);
    } catch {
      // No derivable provider identity — it can never have been journaled.
    }
  });

  // Proof must be the LATEST transition for the tuple, not merely that an
  // approved one exists somewhere in history. A row that was approved, then
  // reversed, and whose re-sweep then failed or quarantined still has an old
  // approved transition on file; matching that would authorise canonicalising a
  // row whose current lifecycle state is reversed, and the requalified
  // transition + outbox event would never be produced.
  const latestByTuple = new Map<
    string,
    { version: number; approved: boolean }
  >();
  const addresses = [...wanted.values()];
  for (let i = 0; i < addresses.length; i += LIFECYCLE_LOOKUP_CHUNK) {
    const chunk = addresses.slice(i, i + LIFECYCLE_LOOKUP_CHUNK);
    const rows = await lifecycleTransitions
      .find(
        {
          $or: chunk.map((address) => ({
            source: address.source,
            provider_account: address.provider_account,
            provider_conversion_id: address.provider_conversion_id,
          })),
        },
        {
          projection: {
            source: 1,
            provider_account: 1,
            provider_conversion_id: 1,
            transition_version: 1,
            to_status: 1,
            quarantined: 1,
          },
        },
      )
      .toArray();
    for (const row of rows) {
      const key = addressKey({
        source: String(row.source ?? ''),
        provider_account: String(row.provider_account ?? ''),
        provider_conversion_id: String(row.provider_conversion_id ?? ''),
      });
      const version =
        typeof row.transition_version === 'number' ? row.transition_version : 0;
      const current = latestByTuple.get(key);
      if (current !== undefined && current.version >= version) continue;
      latestByTuple.set(key, {
        version,
        approved:
          row.to_status === CANONICAL_APPROVED_CONVERSION_STATUS &&
          row.quarantined !== true,
      });
    }
  }

  const journaled = new Set<string>();
  for (const [key, latest] of latestByTuple) {
    if (latest.approved) journaled.add(key);
  }

  const affected: ConversionPaidStatusPreimage[] = [];
  const skippedChangedUnderfoot: string[] = [];
  const skippedMissingLifecycle: string[] = [];

  for (const [index, row] of candidates.entries()) {
    const key = addressByRow.get(index);
    if (key === undefined || !journaled.has(key)) {
      skippedMissingLifecycle.push(String(row._id));
      continue;
    }

    const previousStatus = statusOf(row);
    if (!apply) {
      affected.push({ _id: String(row._id), previous_status: previousStatus });
      continue;
    }

    const result = await collection.updateOne(
      // Pinned to the observed bytes — if anything moved this row since the
      // scan, this matches nothing and the row is left alone. A legacy paid
      // Involve or no-source row keeps the paid word in the same write (#3484
      // S1 review L7), so the fold does not erase it.
      { _id: row._id, conversion_status: previousStatus },
      {
        $set: {
          conversion_status: CANONICAL_APPROVED_CONVERSION_STATUS,
          ...partnerPaidWordToKeep(row),
        },
      },
    );
    if (result.modifiedCount > 0) {
      affected.push({ _id: String(row._id), previous_status: previousStatus });
    } else {
      skippedChangedUnderfoot.push(String(row._id));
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
    skipped_missing_lifecycle: skippedMissingLifecycle,
    modified: apply ? affected.length : 0,
    residual_non_canonical: residualNonCanonical,
    applied: apply,
  };
}
