/**
 * #3114 S2b, the expand step. Every runtime write of a payout row the S2a sync
 * records (payout-record-sync.ts) also writes that row's `payout_records`
 * record, through the sync's own mapping, plan and write shapes
 * (payout-record.ts). The sync stays the reconciler: whatever this misses, the
 * next sync run records.
 *
 * PAYOUT_RECORD_DUAL_WRITE_ENABLED: exactly `1` writes, exactly `dry-run`
 * reads and logs what it would write, anything else is off and reads nothing.
 * `1` writes only once the sync's apply step has built the unique origin index
 * (`uniq_payout_record_origin`): without it two racing writes could record one
 * payout twice, the sync's own index build would then fail, and the sync never
 * deletes. Until then `1` runs as off and logs why.
 *
 * Logs carry ids only: never an amount, a name or an error's text.
 */
import { Logger } from '@nestjs/common';
import type { ClientSession, Types } from 'mongoose';

import {
  hasOpenMongoTransaction,
  mongoTokenFor,
} from 'src/data-access/transaction.mongo.adapter';

import {
  payoutRecordFromConversion,
  payoutRecordFromWalletAdjustment,
  planPayoutRecord,
  type PayoutRecordOrigin,
  type PayoutSkipReason,
} from './payout-record';
import { MongoPayoutRecordAdapter } from './payout-record.mongo.adapter';
import type { PayoutRecordScope } from './payout-record.port';

const PAYOUT_RECORD_DUAL_WRITE_ENV = 'PAYOUT_RECORD_DUAL_WRITE_ENABLED';

export type PayoutRecordDualWriteMode = 'off' | 'dry-run' | 'apply';

type Row = Record<string, unknown>;

type DualWriteCollection = {
  find(
    filter: Row,
    options: {
      projection?: Readonly<Record<string, 1>>;
      limit: number;
      session?: ClientSession;
    },
  ): { toArray(): Promise<Row[]> };
  updateOne(
    filter: Row,
    update: Row,
    options?: { upsert?: boolean; session?: ClientSession },
  ): Promise<{ upsertedCount?: number; modifiedCount?: number }>;
  listIndexes(): { toArray(): Promise<Row[]> };
};

/** The native database (`connection.db`): the sync's collections by name. */
export type PayoutDualWriteDb = {
  collection(name: string): DualWriteCollection;
};

/** One source row: by `_id`, or by the payout key its writer upserts it on. */
export type PayoutSourceRef = {
  origin: PayoutRecordOrigin;
  match:
    | { _id: Types.ObjectId }
    | { referral_bonus_payout_key: string }
    | { quest_payout_key: string };
};

export type PayoutRecordDualWriteResult =
  | { outcome: 'source_missing' }
  | { outcome: 'not_recorded'; reason: PayoutSkipReason }
  | {
      outcome: 'insert' | 'move' | 'conflict' | 'unchanged';
      written: boolean;
    };

const logger = new Logger('PayoutRecordDualWrite');

/** Rows the sync never records and never counts against parity: no log line. */
const QUIET_SKIPS: ReadonlySet<PayoutSkipReason> = new Set<PayoutSkipReason>([
  'not_a_payout',
  'not_a_credit',
  'no_reward_kind',
  'quarantined',
]);

function errorKind(error: unknown): string {
  return error instanceof Error ? error.name : 'UnknownError';
}

function refTag(ref: PayoutSourceRef): string {
  const [key, value] = Object.entries(ref.match)[0];
  return `origin=${ref.origin} ${key === '_id' ? 'id' : key}=${String(value)}`;
}

/**
 * Where the dual-write's commands run (#6405 Part 7): inside the caller's
 * open transaction (one token per call), on its idle session at once, or on
 * none. Only the adapter reads the session back out of the token.
 */
function scopeOf(session: ClientSession | undefined): PayoutRecordScope {
  if (!session) return { tx: null };
  return hasOpenMongoTransaction(session)
    ? { tx: mongoTokenFor(session) }
    : { tx: null, idleSession: session };
}

/**
 * The mode a payout write runs in now. Off reads nothing. `apply` runs as off,
 * with one warning, while the unique origin index is missing or unreadable.
 * Never throws, so it cannot stop the money write it precedes. A writer that
 * uses a transaction calls it before the transaction starts.
 */
export async function resolvePayoutRecordDualWrite(
  db: PayoutDualWriteDb | undefined,
  env: NodeJS.Dict<string> = process.env,
): Promise<PayoutRecordDualWriteMode> {
  const setting = env[PAYOUT_RECORD_DUAL_WRITE_ENV];
  const mode: PayoutRecordDualWriteMode =
    setting === '1' ? 'apply' : setting === 'dry-run' ? 'dry-run' : 'off';
  if (mode === 'off') return 'off';
  if (!db) {
    logger.warn('payout_record_dual_write_skipped reason=no_database');
    return 'off';
  }
  if (mode === 'dry-run') return 'dry-run';
  try {
    if (await new MongoPayoutRecordAdapter(db).hasOriginIndex()) {
      return 'apply';
    }
    logger.warn('payout_record_dual_write_skipped reason=index_missing');
  } catch (error) {
    // A missing collection (NamespaceNotFound) answers false above.
    logger.warn(
      `payout_record_dual_write_skipped reason=index_unreadable error=${errorKind(error)}`,
    );
  }
  return 'off';
}

/**
 * Records one source row exactly as the sync would: inserts a missing record,
 * moves its status and kind by compare-and-set, and reports a record whose
 * money facts differ without overwriting it. Writes only `payout_records`.
 * Reads the record before the source row, so a move is a compare-and-set on a
 * status read before the source was: a racing writer that moved the record
 * meanwhile makes this move miss instead of undoing it. Throws on a database
 * error: inside a transaction that aborts the money write with it.
 */
export async function recordPayoutSource(
  db: PayoutDualWriteDb,
  ref: PayoutSourceRef,
  options: { mode: 'dry-run' | 'apply'; now: Date; session?: ClientSession },
): Promise<PayoutRecordDualWriteResult> {
  const port = new MongoPayoutRecordAdapter(db);
  const scope = scopeOf(options.session);
  const id =
    '_id' in ref.match
      ? ref.match._id
      : ((await port.findSourceId(ref.origin, ref.match, scope)) as
          Types.ObjectId | undefined);
  if (!id) {
    logger.warn(
      `payout_record_dual_write_skipped ${refTag(ref)} reason=source_missing`,
    );
    return { outcome: 'source_missing' };
  }
  const origin = { origin_collection: ref.origin, origin_id: id };
  const tag = `origin=${ref.origin} id=${String(id)}`;
  const record = await port.findRecord(origin, scope);
  const row = await port.findSourceRow(ref.origin, id, scope);
  if (!row) {
    logger.warn(
      `payout_record_dual_write_skipped ${tag} reason=source_missing`,
    );
    return { outcome: 'source_missing' };
  }
  const plan = planPayoutRecord(
    ref.origin === 'conversions'
      ? payoutRecordFromConversion(row)
      : payoutRecordFromWalletAdjustment(row),
    record,
  );
  if (plan.action === 'none') {
    if (!QUIET_SKIPS.has(plan.reason)) {
      logger.warn(
        `payout_record_dual_write_skipped ${tag} reason=${plan.reason}`,
      );
    }
    return { outcome: 'not_recorded', reason: plan.reason };
  }
  if (plan.action === 'conflict') {
    logger.warn(`payout_record_dual_write_conflict ${tag}`);
    return { outcome: 'conflict', written: false };
  }
  if (plan.action === 'unchanged') {
    return { outcome: 'unchanged', written: false };
  }
  if (options.mode === 'dry-run') {
    logger.log(
      plan.action === 'insert'
        ? `payout_record_dual_write (dry-run) would insert ${tag} record_type=${plan.draft.record_type} kind=${plan.draft.kind} status=${plan.draft.status}`
        : `payout_record_dual_write (dry-run) would move ${tag}` +
            (plan.status
              ? ` status=${plan.status.from}->${plan.status.to}`
              : '') +
            (plan.kind ? ` kind=${plan.kind.from}->${plan.kind.to}` : ''),
    );
    return { outcome: plan.action, written: false };
  }
  if (plan.action === 'insert') {
    const inserted = await port.insertRecord(plan.draft, options.now, scope);
    return { outcome: 'insert', written: inserted };
  }
  let written = false;
  if (plan.status) {
    const moved = await port.moveRecordStatus(
      origin,
      plan.status.from,
      plan.status.to,
      options.now,
      scope,
    );
    if (moved) written = true;
    else logger.log(`payout_record_dual_write_cas_lost ${tag} field=status`);
  }
  if (plan.kind) {
    const moved = await port.moveRecordKind(
      origin,
      plan.kind.from,
      plan.kind.to,
      options.now,
      scope,
    );
    if (moved) written = true;
    else logger.log(`payout_record_dual_write_cas_lost ${tag} field=kind`);
  }
  return { outcome: 'move', written };
}

/**
 * For a payout write that is not in a transaction, called after the money
 * write has landed: never throws and never undoes it. A failure logs one
 * warning with ids and the error's kind only; the next sync run records the
 * payout. `mode` is passed only by a transactional writer's dry run, which runs
 * after its commit. It can only be `dry-run` (#3114 L1): a passed mode skips
 * resolvePayoutRecordDualWrite, so a passed `apply` could write before the
 * sync has built `uniq_payout_record_origin`.
 */
export async function recordPayoutAfterWrite(
  db: PayoutDualWriteDb | undefined,
  ref: PayoutSourceRef,
  mode?: 'dry-run',
): Promise<void> {
  try {
    const resolved = mode ?? (await resolvePayoutRecordDualWrite(db));
    if (resolved === 'off' || !db) return;
    await recordPayoutSource(db, ref, { mode: resolved, now: new Date() });
  } catch (error) {
    logger.warn(
      `payout_record_dual_write_failed ${refTag(ref)} error=${errorKind(error)}`,
    );
  }
}

/** The native database behind a Mongoose model (`model.db.db`); undefined for a test double. */
export function payoutRecordsDbOfModel(
  model: unknown,
): PayoutDualWriteDb | undefined {
  return (model as { db?: { db?: PayoutDualWriteDb } } | null | undefined)?.db
    ?.db;
}
