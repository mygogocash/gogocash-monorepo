import type { ClientSession } from 'mongoose';

import { mongoTokenFor } from 'src/data-access/transaction.mongo.adapter';
import type {
  TransactionPort,
  TransactionToken,
} from 'src/data-access/transaction.port';

import {
  recordPayoutSource,
  type PayoutDualWriteDb,
  type PayoutRecordDualWriteResult,
  type PayoutSourceRef,
} from '../payout-record-dual-write';
import { MongoPayoutRecordAdapter } from '../payout-record.mongo.adapter';

/**
 * #6405 Part 7: the forced races of the payout record contract
 * (`payout-record.port.contract.ts`), on a TransactionPort run and on a
 * writer's own `session.withTransaction`, as the dual-write's callers run it
 * (`wallet-adjustment-command.ts`, `withdraw.service.ts`). Every transaction
 * the contract opens on a writer's session is opened here.
 */

export type ForcedRace<T> = {
  firstAnswer: T;
  secondAnswer: T;
  /** How many times the second transaction's work ran (2 or more: it retried). */
  secondAttempts: number;
};

/**
 * Two transactions on one row, forced to meet: the first makes its write and
 * holds its commit until the second has tried its own write once. The second
 * fails as a write conflict while the first is open and runs again after the
 * first commits.
 *
 * When the second cannot start (its session or run rejects before its work
 * runs), the first is released with that error, so it aborts instead of
 * waiting; both runs settle before the race rejects with the second's error.
 */
async function forcedRace<S, T>(
  open: (work: (scope: S) => Promise<T>) => Promise<T>,
  first: (scope: S) => Promise<T>,
  second: (scope: S) => Promise<T>,
): Promise<ForcedRace<T>> {
  let staged!: () => void;
  const firstStaged = new Promise<void>((resolve) => (staged = resolve));
  let tried!: () => void;
  const secondTried = new Promise<void>((resolve) => (tried = resolve));
  let secondAttempts = 0;
  let secondFailure: { error: unknown } | undefined;
  const a = open(async (scope) => {
    const answer = await first(scope);
    staged();
    await secondTried;
    if (secondFailure) throw secondFailure.error;
    return answer;
  });
  await Promise.race([firstStaged, a]);
  const b = open(async (scope) => {
    secondAttempts += 1;
    try {
      return await second(scope);
    } finally {
      tried();
    }
  }).catch((error: unknown) => {
    if (secondAttempts === 0) secondFailure = { error };
    tried();
    throw error;
  });
  const [firstRun, secondRun] = await Promise.allSettled([a, b]);
  if (secondRun.status === 'rejected') throw secondRun.reason;
  if (firstRun.status === 'rejected') throw firstRun.reason;
  return {
    firstAnswer: firstRun.value,
    secondAnswer: secondRun.value,
    secondAttempts,
  };
}

/** `work` inside a writer's own `session.withTransaction`; the session always ends. */
async function inWriterTransaction<T>(
  startSession: () => Promise<ClientSession>,
  work: (session: ClientSession) => Promise<T>,
): Promise<T> {
  const session = await startSession();
  try {
    let answer: T | undefined;
    await session.withTransaction(async () => {
      answer = await work(session);
    });
    return answer as T;
  } finally {
    await session.endSession();
  }
}

/** The forced race on two runs of `transactions`. */
export function raceInRuns<T>(
  transactions: TransactionPort,
  first: (tx: TransactionToken) => Promise<T>,
  second: (tx: TransactionToken) => Promise<T>,
): Promise<ForcedRace<T>> {
  return forcedRace<TransactionToken, T>(
    (work) => transactions.run(work),
    first,
    second,
  );
}

/** A dual-write in apply mode, in a writer transaction on a session of `startSession`. */
export type WriterRecord = {
  startSession: () => Promise<ClientSession>;
  db: PayoutDualWriteDb;
  ref: PayoutSourceRef;
  /** The `_id` of the source row `ref` finds: the origin of its record. */
  originId: PayoutRecordOriginId;
  /**
   * Run in the writer transaction before the dual-write, as the money write
   * it follows (a source row written in that transaction, for one).
   */
  stage?: (session: ClientSession) => Promise<void>;
};

type PayoutRecordOriginId = Parameters<
  MongoPayoutRecordAdapter['findRecord']
>[0]['origin_id'];

/**
 * `writer.stage` (when given), then `recordPayoutSource` (apply, at `now`),
 * in a writer transaction. Then, in the same transaction, reads the record
 * back with a token for its session and pushes the result and that record
 * into `seen`. Then throws `thenFail` when given, so the writer's
 * transaction aborts.
 */
export function recordInWriterTransaction(
  writer: WriterRecord,
  now: Date,
  options: { seen?: unknown[]; thenFail?: Error } = {},
): Promise<PayoutRecordDualWriteResult> {
  return inWriterTransaction(writer.startSession, async (session) => {
    await writer.stage?.(session);
    const result = await recordPayoutSource(writer.db, writer.ref, {
      mode: 'apply',
      now,
      session,
    });
    const inside = await new MongoPayoutRecordAdapter(writer.db).findRecord(
      {
        origin_collection: writer.ref.origin,
        origin_id: writer.originId,
      },
      { tx: mongoTokenFor(session) },
    );
    options.seen?.push(result, inside);
    if (options.thenFail) throw options.thenFail;
    return result;
  });
}

/** The forced race of two writer transactions recording one source. */
export function raceRecordInWriterTransactions(
  writer: WriterRecord,
  firstNow: Date,
  secondNow: Date,
): Promise<ForcedRace<PayoutRecordDualWriteResult>> {
  return forcedRace<ClientSession, PayoutRecordDualWriteResult>(
    (work) => inWriterTransaction(writer.startSession, work),
    (session) =>
      recordPayoutSource(writer.db, writer.ref, {
        mode: 'apply',
        now: firstNow,
        session,
      }),
    (session) =>
      recordPayoutSource(writer.db, writer.ref, {
        mode: 'apply',
        now: secondNow,
        session,
      }),
  );
}
