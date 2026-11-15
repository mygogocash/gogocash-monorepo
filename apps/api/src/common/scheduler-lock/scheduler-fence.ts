import { AsyncLocalStorage } from 'node:async_hooks';

import type { ClientSession, Model } from 'mongoose';

import { isSchedulerLockEnabled } from '../legacy-cron-gate';
import type { SchedulerLock } from './scheduler-lock.schema';

/**
 * The fence's switch, for a job that builds a fence of its own and must not
 * import the legacy cron gate (the quest score re-pull, #6358 Part 2 A4;
 * `legacy-cron-gate.sweep.spec.ts` keeps independently owned schedules off it).
 */
export { isSchedulerLockEnabled };

/**
 * The write fence for scheduled money jobs (#6358 Part 2). It stops a lock
 * holder that paused (a GC pause, a blocked event loop, a slow job) from
 * finishing a write after another process took the scheduler lock over:
 * `isLegacyCronEnabled()` only stops it from STARTING a run.
 *
 * A job uses it in two places:
 *
 *   // once, at the start of the run, never at the write:
 *   await runWithWriteFence(captureSchedulerFence(), () => this.sweep());
 *   // as the FIRST write of each transaction the run opens:
 *   await currentWriteFence()?.assertInSession(session);
 *
 * The check is a compare-and-set on the lock record, matching the owner token,
 * the counter and the record's `incarnation` held when the run started, that
 * changes the record (`$inc: { fenced_writes: 1 }`). It has to be a write: a
 * read in a transaction never conflicts with a takeover (money-write skill,
 * section 1, "A read is not a lock"). Being a write:
 * - a takeover that commits before it fails the filter, or, when this
 *   transaction already has its snapshot, makes the write conflict: the
 *   driver retries the transaction and the retry fails the filter;
 * - a takeover tried after it waits until this transaction ends, so the lock
 *   was this run's when its writes committed.
 * A miss throws `WriteFenceLostError`, a plain error, so `withTransaction`
 * aborts at once and the run's writes are not committed.
 *
 * `incarnation` is a random id set when the record is created and never
 * changed. A record deleted and made again, even by the same owner at the
 * same counter, refuses every fence captured before. Hand the lock over with
 * `release()`; never delete the record.
 *
 * Keep fenced transactions short and one at a time: the check holds the lock
 * record from the first write to the commit. A renew sent meanwhile waits,
 * and fails when that is longer than `callTimeoutMs` (5 s); a takeover waits
 * within its own 5 s limit and can fail the same way; and two fenced
 * transactions open at once conflict on the record and retry against each
 * other.
 *
 * The fence travels in AsyncLocalStorage, not as a parameter: the jobs share
 * their functions with admin routes and with the member's own cancel, and a
 * parameter would have to cross them. Work outside `runWithWriteFence` sees
 * no fence and writes as it does today.
 *
 * With SCHEDULER_LOCK_ENABLED not exactly `1`, `captureSchedulerFence()` is
 * null and nothing here reads or writes `scheduler_locks`. With it on, a
 * process that holds no lock when the run starts gets a fence that refuses
 * every write.
 */

/** The scheduler lock changed hands since the run started; nothing was written. */
export class WriteFenceLostError extends Error {
  constructor() {
    super(
      'The scheduler lock changed hands since this run started, so its write was refused.',
    );
    this.name = 'WriteFenceLostError';
  }
}

export interface WriteFence {
  /**
   * The first write of a transaction: refuses with `WriteFenceLostError`
   * unless the lock is still the one the run started with.
   */
  assertInSession(session: ClientSession): Promise<void>;
  /** One read, for a write that runs outside a transaction. */
  assertHeld(): Promise<void>;
}

/** What the lock service hands over: the lock as it was held at capture. */
export type HeldSchedulerLock = Readonly<{
  lockKey: string;
  ownerToken: string;
  counter: number;
  incarnation: string;
  callTimeoutMs: number;
}>;

/** Switch on, but no lock was held when the run started. */
const REFUSES_EVERY_WRITE: WriteFence = Object.freeze({
  assertInSession: () => Promise.reject(new WriteFenceLostError()),
  assertHeld: () => Promise.reject(new WriteFenceLostError()),
});

/** The fence for one held counter. The values are fixed when it is made. */
export function schedulerLockFence(
  lockModel: Model<SchedulerLock>,
  held: HeldSchedulerLock,
): WriteFence {
  const filter = Object.freeze({
    _id: held.lockKey,
    owner_token: held.ownerToken,
    counter: held.counter,
    incarnation: held.incarnation,
  });
  const callTimeoutMs = held.callTimeoutMs;
  return Object.freeze({
    async assertInSession(session: ClientSession): Promise<void> {
      if (!session.inTransaction()) {
        throw new Error('A write fence check needs an open transaction.');
      }
      const fenced = await lockModel
        .updateOne({ ...filter }, { $inc: { fenced_writes: 1 } }, { session })
        .maxTimeMS(callTimeoutMs)
        .exec();
      if (fenced.matchedCount !== 1) throw new WriteFenceLostError();
    },
    async assertHeld(): Promise<void> {
      const found = await lockModel
        .exists({ ...filter })
        .maxTimeMS(callTimeoutMs)
        .exec();
      if (found === null) throw new WriteFenceLostError();
    },
  });
}

let fenceSource: (() => WriteFence | null) | null = null;

/**
 * The lock service registers here when it starts: the source answers with
 * the fence of the counter held now, or null when none is held. Returns a
 * function that removes THIS source only. `null` clears it (tests).
 */
export function registerSchedulerFenceSource(
  source: (() => WriteFence | null) | null,
): () => void {
  fenceSource = source;
  return () => {
    if (fenceSource === source) fenceSource = null;
  };
}

/**
 * Call once, at the start of a run. Null when the switch is off; otherwise
 * the fence of the counter held now, or one that refuses every write when
 * none is held (no lock service, not the holder, or a source that throws).
 */
export function captureSchedulerFence(): WriteFence | null {
  if (!isSchedulerLockEnabled()) return null;
  try {
    return fenceSource?.() ?? REFUSES_EVERY_WRITE;
  } catch {
    return REFUSES_EVERY_WRITE;
  }
}

const fenceContext = new AsyncLocalStorage<WriteFence | null>();

/** Runs `work` with `fence` as `currentWriteFence()` for everything it awaits. */
export function runWithWriteFence<T>(
  fence: WriteFence | null,
  work: () => T,
): T {
  return fenceContext.run(fence, work);
}

/** The fence of the run in progress; null outside `runWithWriteFence`. */
export function currentWriteFence(): WriteFence | null {
  return fenceContext.getStore() ?? null;
}
