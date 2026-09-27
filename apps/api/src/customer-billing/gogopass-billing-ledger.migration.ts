import {
  GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES,
  GOGOPASS_BILLING_LEDGER_SUPPORT_INDEXES,
} from './gogopass-billing-ledger.contract';
import { gogopassWaiverMinorUnits } from './gogopass-billing-ledger.money';
import {
  migrateRequiredIndexes,
  type GoGoPassIndexCollection,
  type GoGoPassIndexMigrationRow,
} from './gogopass-index.migration';

/**
 * Expand migration for the GoGoPass billing ledger slice (brief §5.3–§5.4).
 *
 * 1. Ledger indexes on `gogopass_billing_events` (the unique
 *    store/transaction/event-type key is what makes webhook writes
 *    idempotent; the ledger writer refuses to write until it exists), plus
 *    the read-path support indexes for reconciliation, the admin console and
 *    trial-claim lookups by withdrawal.
 * 2. Satang backfill for `gogopass_benefit_redemptions`: integer
 *    `base_fee_minor` / `discount_minor` / `final_fee_minor` derived from the
 *    existing float fields. Expand only: nothing is removed or rewritten, the
 *    float fields stay authoritative, and a row whose amounts are not exact in
 *    satang is quarantined: reported in `needsReview` and left alone, never
 *    rounded.
 *
 * `ready` means "nothing left for apply to do": every index exists and every
 * convertible row carries satang. Quarantined rows do not block it; they are
 * a review list, not a migration failure. Dry-run is the default; apply is
 * resumable and safe to re-run.
 */

const REDEMPTIONS_COLLECTION = 'gogopass_benefit_redemptions';
const BATCH_SIZE = 500;
const MINOR_FIELDS = [
  'base_fee_minor',
  'discount_minor',
  'final_fee_minor',
] as const;

type RedemptionMoneyRow = {
  _id: unknown;
  base_fee?: unknown;
  base_fee_minor?: unknown;
  discount_amount?: unknown;
  discount_minor?: unknown;
  final_fee?: unknown;
  final_fee_minor?: unknown;
};

type BackfillCollection = GoGoPassIndexCollection & {
  bulkWrite(
    operations: Array<Record<string, unknown>>,
    options: { ordered: false },
  ): Promise<{ modifiedCount: number }>;
  find(
    filter: Record<string, unknown>,
    options: {
      limit: number;
      projection: Record<string, 1>;
      sort: Record<string, 1>;
    },
  ): { toArray(): Promise<RedemptionMoneyRow[]> };
};

export type GoGoPassBillingLedgerMigrationDatabase = {
  collection(name: string): BackfillCollection;
};

export type GoGoPassSatangBackfillRow = {
  /**
   * - `ready`: nothing to convert (at most quarantined rows remain).
   * - `pending`: dry-run found convertible rows; apply would write them.
   * - `backfilled`: apply wrote them and none convertible remain.
   * - `blocked`: apply finished but a convertible row still lacks satang (for
   *   example a concurrent write); re-run.
   */
  action: 'backfilled' | 'blocked' | 'pending' | 'ready';
  /** Rows whose existing satang disagrees with their float fields; never overwritten. */
  conflicts: number;
  convertible: number;
  /** Rows whose float amounts are not exact satang or do not add up; never guessed. */
  invalid: number;
  /**
   * Quarantined rows still missing satang after this run (invalid plus
   * conflicts): left untouched for a reviewed repair. Never blocks `ready`.
   */
  needsReview: number;
  /** Rows missing any satang field before this run. */
  pending: number;
  ready: boolean;
  updated: number;
};

const MISSING_SATANG_FILTER = {
  $or: MINOR_FIELDS.map((field) => ({ [field]: { $exists: false } })),
};

function asNumber(value: unknown): number {
  return typeof value === 'number' ? value : Number.NaN;
}

type SatangScan = {
  conflicts: number;
  convertible: number;
  invalid: number;
  updated: number;
};

/**
 * Pages through every row missing a satang field, classifying each one; with
 * `apply` it writes the convertible rows (never the quarantined ones).
 */
async function scanRedemptionSatang(
  collection: BackfillCollection,
  apply: boolean,
): Promise<SatangScan> {
  const scan: SatangScan = {
    conflicts: 0,
    convertible: 0,
    invalid: 0,
    updated: 0,
  };
  let lastId: unknown;
  for (;;) {
    const rows = await collection
      .find(
        lastId === undefined
          ? MISSING_SATANG_FILTER
          : { ...MISSING_SATANG_FILTER, _id: { $gt: lastId } },
        {
          limit: BATCH_SIZE,
          projection: {
            _id: 1,
            base_fee: 1,
            base_fee_minor: 1,
            discount_amount: 1,
            discount_minor: 1,
            final_fee: 1,
            final_fee_minor: 1,
          },
          sort: { _id: 1 },
        },
      )
      .toArray();
    if (rows.length === 0) break;
    lastId = rows[rows.length - 1]._id;
    const operations: Array<Record<string, unknown>> = [];
    for (const row of rows) {
      const minor = gogopassWaiverMinorUnits({
        baseFee: asNumber(row.base_fee),
        discount: asNumber(row.discount_amount),
        finalFee: asNumber(row.final_fee),
      });
      if (!minor) {
        scan.invalid += 1;
        continue;
      }
      const disagrees = MINOR_FIELDS.some(
        (field) => row[field] !== undefined && row[field] !== minor[field],
      );
      if (disagrees) {
        scan.conflicts += 1;
        continue;
      }
      scan.convertible += 1;
      operations.push({
        updateOne: {
          filter: { _id: row._id, ...MISSING_SATANG_FILTER },
          update: { $set: minor },
        },
      });
    }
    if (apply && operations.length > 0) {
      scan.updated += (
        await collection.bulkWrite(operations, { ordered: false })
      ).modifiedCount;
    }
    if (rows.length < BATCH_SIZE) break;
  }
  return scan;
}

async function backfillRedemptionSatang(
  collection: BackfillCollection,
  apply: boolean,
): Promise<GoGoPassSatangBackfillRow> {
  const pending = await collection.countDocuments(MISSING_SATANG_FILTER);
  if (pending === 0) {
    return {
      action: 'ready',
      conflicts: 0,
      convertible: 0,
      invalid: 0,
      needsReview: 0,
      pending,
      ready: true,
      updated: 0,
    };
  }
  const scan = await scanRedemptionSatang(collection, apply);
  // The final state is what an operator acts on: after apply, re-read what is
  // still missing satang (quarantined rows, plus anything a concurrent write
  // left behind) without writing.
  const after =
    apply && scan.convertible > 0
      ? await scanRedemptionSatang(collection, false)
      : scan;
  const needsReview = after.invalid + after.conflicts;
  const convertibleLeft = after.convertible;
  let action: GoGoPassSatangBackfillRow['action'];
  if (!apply) action = convertibleLeft === 0 ? 'ready' : 'pending';
  else if (convertibleLeft > 0) action = 'blocked';
  else action = scan.convertible > 0 ? 'backfilled' : 'ready';
  return {
    action,
    conflicts: scan.conflicts,
    convertible: scan.convertible,
    invalid: scan.invalid,
    needsReview,
    pending,
    ready: convertibleLeft === 0,
    updated: scan.updated,
  };
}

export async function migrateGoGoPassBillingLedger(
  database: GoGoPassBillingLedgerMigrationDatabase,
  options: { apply: boolean },
): Promise<{
  indexes: GoGoPassIndexMigrationRow[];
  ready: boolean;
  satang: GoGoPassSatangBackfillRow;
}> {
  const indexes = await migrateRequiredIndexes(
    database,
    [
      ...GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES,
      ...GOGOPASS_BILLING_LEDGER_SUPPORT_INDEXES,
    ],
    options,
  );
  const satang = await backfillRedemptionSatang(
    database.collection(REDEMPTIONS_COLLECTION),
    options.apply,
  );
  return {
    indexes,
    ready: indexes.every((row) => row.ready) && satang.ready,
    satang,
  };
}
