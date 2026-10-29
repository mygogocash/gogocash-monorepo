/**
 * #3114 slice 2: records every existing payout in `payout_records` and reports
 * parity. Dry run by default. Apply inserts missing records and moves a
 * record's status and kind to its source's (compare-and-set). It never changes
 * any other money fact, never deletes, and never writes `conversions` or
 * `walletadjustments` (their updatedAt is a clock for the #3110 re-read). Pages
 * by _id, 500 rows a page.
 *
 * The report holds counts and exact sums, with one exception:
 * skippedCountableRows lists the id and skip reason of each payout the cashback
 * balance counts that could not be recorded. While any such row exists, parity
 * reads 'blocked'.
 */
import {
  balanceCountsPayoutStatus,
  DecimalSum,
  PAYOUT_CONVERSION_FILTER,
  PAYOUT_CONVERSION_PROJECTION,
  PAYOUT_RECORDS_COLLECTION,
  PAYOUT_RECORD_INDEXES,
  PAYOUT_WALLET_PROJECTION,
  payoutRecordFromConversion,
  payoutRecordFromWalletAdjustment,
  type PayoutRecordDraft,
  type PayoutRecordOrigin,
  type PayoutSkipReason,
} from './payout-record';

type Row = Record<string, unknown>;

type SyncCollection = {
  find(
    filter: Row,
    options: {
      projection?: Readonly<Record<string, 1>>;
      sort: Record<string, 1>;
      limit: number;
    },
  ): { toArray(): Promise<Row[]> };
  updateOne(
    filter: Row,
    update: Row,
    options?: { upsert?: boolean },
  ): Promise<{ upsertedCount?: number; modifiedCount?: number }>;
  createIndex(
    keys: Record<string, 1>,
    options: { name: string; unique?: boolean },
  ): Promise<string>;
};

export type PayoutSyncDb = { collection(name: string): SyncCollection };

type GroupTotals = Record<string, { count: number; sum: string }>;

export type SkippedCountableRow = {
  origin: PayoutRecordOrigin;
  id: string;
  reason: PayoutSkipReason;
};

export type PayoutSyncReport = {
  mode: 'dry-run' | 'apply';
  source: {
    payouts: number;
    skipped: Record<string, number>;
    walletNotPayout: Record<string, number>;
    totals: GroupTotals;
  };
  records: { before: GroupTotals; after: GroupTotals };
  plan: {
    insert: number;
    statusUpdate: number;
    kindChanged: number;
    unchanged: number;
    conflicts: number;
    extras: number;
  };
  written: { inserted: number; statusUpdated: number; kindChanged: number };
  quarantined: number;
  skippedCountable: number;
  skippedCountableRows: SkippedCountableRow[];
  parity: 'equal' | 'different' | 'blocked';
};

const PAGE = 500;

async function eachPage(
  collection: SyncCollection,
  filter: Row,
  projection: Readonly<Record<string, 1>> | undefined,
  visit: (rows: Row[]) => void,
): Promise<void> {
  let after: unknown;
  for (;;) {
    const page = await collection
      .find(
        after === undefined
          ? filter
          : { $and: [filter, { _id: { $gt: after } }] },
        {
          ...(projection ? { projection } : {}),
          sort: { _id: 1 },
          limit: PAGE,
        },
      )
      .toArray();
    if (page.length === 0) return;
    visit(page);
    after = page[page.length - 1]._id;
    if (page.length < PAGE) return;
  }
}

function originKey(collection: unknown, id: unknown): string {
  return `${String(collection)}:${String(id)}`;
}

function groupKey(row: {
  record_type: unknown;
  currency: unknown;
  status: unknown;
}): string {
  return `${String(row.record_type)} ${String(row.currency)} ${String(row.status)}`;
}

function totals(rows: Iterable<Row | PayoutRecordDraft>): GroupTotals {
  const groups = new Map<string, { count: number; sum: DecimalSum }>();
  for (const row of rows) {
    const key = groupKey(
      row as Row as {
        record_type: unknown;
        currency: unknown;
        status: unknown;
      },
    );
    const entry = groups.get(key) ?? { count: 0, sum: new DecimalSum() };
    entry.count += 1;
    entry.sum.add(String((row as Row).amount));
    groups.set(key, entry);
  }
  return Object.fromEntries(
    [...groups.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => [
        key,
        { count: entry.count, sum: entry.sum.toString() },
      ]),
  );
}

/** Money facts only. Kind and status move by their own compare-and-set. */
function sameMoneyFacts(draft: PayoutRecordDraft, record: Row): boolean {
  return (
    String(record.record_type) === draft.record_type &&
    String(record.currency) === draft.currency &&
    String(record.user_id) === draft.user_id.toHexString() &&
    String(record.amount) === draft.amount.toString() &&
    record.occurred_at instanceof Date &&
    record.occurred_at.getTime() === draft.occurred_at.getTime()
  );
}

async function readRecords(db: PayoutSyncDb): Promise<Map<string, Row>> {
  const records = new Map<string, Row>();
  await eachPage(
    db.collection(PAYOUT_RECORDS_COLLECTION),
    {},
    undefined,
    (rows) => {
      for (const row of rows) {
        records.set(originKey(row.origin_collection, row.origin_id), row);
      }
    },
  );
  return records;
}

/** Records of rows that ingest holds are kept out of the comparison, on both sides. */
function withoutHeld(
  records: Map<string, Row>,
  held: ReadonlySet<string>,
): Map<string, Row> {
  return new Map([...records].filter(([key]) => !held.has(key)));
}

export async function syncPayoutRecords(
  db: PayoutSyncDb,
  options: { apply: boolean; now: Date },
): Promise<PayoutSyncReport> {
  const drafts = new Map<string, PayoutRecordDraft>();
  const heldKeys = new Set<string>();
  const skipped: Record<string, number> = {};
  const skippedCountableRows: SkippedCountableRow[] = [];
  const walletNotPayout: Record<string, number> = {};
  let quarantined = 0;
  const count = (bucket: Record<string, number>, reason: string) => {
    bucket[reason] = (bucket[reason] ?? 0) + 1;
  };

  await eachPage(
    db.collection('conversions'),
    PAYOUT_CONVERSION_FILTER,
    PAYOUT_CONVERSION_PROJECTION,
    (rows) => {
      for (const row of rows) {
        const mapped = payoutRecordFromConversion(row);
        if (mapped.ok === true) {
          drafts.set(
            originKey('conversions', mapped.draft.origin_id),
            mapped.draft,
          );
        } else if (mapped.reason === 'quarantined') {
          quarantined += 1;
          heldKeys.add(originKey('conversions', row._id));
        } else {
          count(skipped, mapped.reason);
          if (
            mapped.reason !== 'not_a_payout' &&
            mapped.reason !== 'no_member' &&
            balanceCountsPayoutStatus(row.conversion_status)
          ) {
            skippedCountableRows.push({
              origin: 'conversions',
              id: String(row._id),
              reason: mapped.reason,
            });
          }
        }
      }
    },
  );
  await eachPage(
    db.collection('walletadjustments'),
    {},
    PAYOUT_WALLET_PROJECTION,
    (rows) => {
      for (const row of rows) {
        const mapped = payoutRecordFromWalletAdjustment(row);
        if (mapped.ok === true) {
          drafts.set(
            originKey('walletadjustments', mapped.draft.origin_id),
            mapped.draft,
          );
        } else if (
          mapped.reason === 'not_a_credit' ||
          mapped.reason === 'no_reward_kind'
        ) {
          count(walletNotPayout, mapped.reason);
        } else {
          count(skipped, mapped.reason);
          // The balance adds every wallet adjustment of a member, whatever its status.
          if (mapped.reason !== 'no_member') {
            skippedCountableRows.push({
              origin: 'walletadjustments',
              id: String(row._id),
              reason: mapped.reason,
            });
          }
        }
      }
    },
  );

  const before = withoutHeld(await readRecords(db), heldKeys);
  const inserts: PayoutRecordDraft[] = [];
  const statusUpdates: Array<{ draft: PayoutRecordDraft; from: string }> = [];
  const kindUpdates: Array<{ draft: PayoutRecordDraft; from: string }> = [];
  let unchanged = 0;
  let conflicts = 0;
  for (const [key, draft] of drafts) {
    const record = before.get(key);
    if (!record) inserts.push(draft);
    else if (!sameMoneyFacts(draft, record)) conflicts += 1;
    else {
      const statusMoves = String(record.status) !== draft.status;
      const kindMoves = String(record.kind) !== draft.kind;
      if (statusMoves) {
        statusUpdates.push({ draft, from: String(record.status) });
      }
      if (kindMoves) kindUpdates.push({ draft, from: String(record.kind) });
      if (!statusMoves && !kindMoves) unchanged += 1;
    }
  }
  const extras = [...before.keys()].filter((key) => !drafts.has(key)).length;

  const written = { inserted: 0, statusUpdated: 0, kindChanged: 0 };
  if (options.apply) {
    const target = db.collection(PAYOUT_RECORDS_COLLECTION);
    for (const index of PAYOUT_RECORD_INDEXES) {
      await target.createIndex(
        { ...index.key },
        { name: index.name, ...(index.unique ? { unique: true } : {}) },
      );
    }
    for (const draft of inserts) {
      const result = await target.updateOne(
        {
          origin_collection: draft.origin_collection,
          origin_id: draft.origin_id,
        },
        {
          $setOnInsert: {
            ...draft,
            first_synced_at: options.now,
            last_synced_at: options.now,
          },
        },
        { upsert: true },
      );
      written.inserted += result.upsertedCount ?? 0;
    }
    for (const { draft, from } of statusUpdates) {
      const result = await target.updateOne(
        {
          origin_collection: draft.origin_collection,
          origin_id: draft.origin_id,
          status: from,
        },
        { $set: { status: draft.status, last_synced_at: options.now } },
      );
      written.statusUpdated += result.modifiedCount ?? 0;
    }
    for (const { draft, from } of kindUpdates) {
      const result = await target.updateOne(
        {
          origin_collection: draft.origin_collection,
          origin_id: draft.origin_id,
          kind: from,
        },
        { $set: { kind: draft.kind, last_synced_at: options.now } },
      );
      written.kindChanged += result.modifiedCount ?? 0;
    }
  }

  const after = options.apply
    ? withoutHeld(await readRecords(db), heldKeys)
    : before;
  const sourceTotals = totals(drafts.values());
  const afterTotals = totals(after.values());
  // Kind is not in the totals, so a kind still to move keeps parity off 'equal'.
  const kindPending = kindUpdates.length - written.kindChanged;
  const inSync =
    conflicts === 0 &&
    extras === 0 &&
    kindPending === 0 &&
    JSON.stringify(sourceTotals) === JSON.stringify(afterTotals);
  return {
    mode: options.apply ? 'apply' : 'dry-run',
    source: {
      payouts: drafts.size,
      skipped,
      walletNotPayout,
      totals: sourceTotals,
    },
    records: { before: totals(before.values()), after: afterTotals },
    plan: {
      insert: inserts.length,
      statusUpdate: statusUpdates.length,
      kindChanged: kindUpdates.length,
      unchanged,
      conflicts,
      extras,
    },
    written,
    quarantined,
    skippedCountable: skippedCountableRows.length,
    skippedCountableRows,
    parity:
      skippedCountableRows.length > 0
        ? 'blocked'
        : inSync
          ? 'equal'
          : 'different',
  };
}

/** `--apply`, `--dry-run` (wins over --apply) and `--confirm-target=<hosts>/<database>`. */
export function parsePayoutSyncOptions(argv: readonly string[]): {
  apply: boolean;
  confirmTarget: string | null;
} {
  let apply = false;
  let dryRun = false;
  let confirmTarget: string | null = null;
  for (const arg of argv) {
    if (arg === '--apply') apply = true;
    else if (arg === '--dry-run') dryRun = true;
    else if (arg.startsWith('--confirm-target=')) {
      confirmTarget = arg.slice('--confirm-target='.length).trim();
    } else throw new Error(`Unknown flag ${arg}.`);
  }
  return { apply: apply && !dryRun, confirmTarget };
}
