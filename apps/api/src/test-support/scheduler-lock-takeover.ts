import type { Model } from 'mongoose';

import { MongoSchedulerLockAdapter } from 'src/common/scheduler-lock/scheduler-lock.mongo.adapter';
import type { SchedulerLock } from 'src/common/scheduler-lock/scheduler-lock.schema';
import {
  SCHEDULER_LOCK_KEY,
  SchedulerLockService,
} from 'src/common/scheduler-lock/scheduler-lock.service';

/** Long enough that no heartbeat renews the lock behind a test. */
const NO_HEARTBEAT_MS = 3_600_000;

/**
 * Takeover specs for the scheduler write fence (#6358 Part 2), on a real
 * replica set. The spec sets `SCHEDULER_LOCK_ENABLED=1` itself.
 *
 * - `hold()` starts an owner the way a booted process does: it takes the lock
 *   and registers as the cron gate's holder and as the fence source, so
 *   `captureSchedulerFence()` answers with its fence. Its heartbeat is held
 *   off, so it never renews behind the test.
 * - `expire()` is that owner pausing past its expiry, on the database clock.
 * - `takeOver()` is what a second process does then: it takes the lock, and
 *   the counter rises by one.
 * - `stopAll()` stops every owner made here; call it in `afterEach`.
 */
export function schedulerLockTakeover(
  lockModel: Model<SchedulerLock>,
  lockKey: string = SCHEDULER_LOCK_KEY,
) {
  const owners: SchedulerLockService[] = [];

  /** An owner that has not taken anything yet. */
  function owner(options: { ttlMs?: number } = {}): SchedulerLockService {
    const made = new SchedulerLockService(
      new MongoSchedulerLockAdapter(lockModel),
      {
        ...options,
        lockKey,
        heartbeatMs: NO_HEARTBEAT_MS,
      },
    );
    owners.push(made);
    return made;
  }

  async function hold(
    options: { ttlMs?: number } = {},
  ): Promise<SchedulerLockService> {
    const holder = owner(options);
    await holder.start();
    if (!holder.isHeld()) {
      throw new Error(
        'hold() took no lock: set SCHEDULER_LOCK_ENABLED=1, and check that no other owner holds it.',
      );
    }
    return holder;
  }

  async function expire(): Promise<void> {
    await lockModel.updateOne(
      { _id: lockKey },
      [{ $set: { expires_at: { $subtract: ['$$NOW', 1_000] } } }],
      { updatePipeline: true },
    );
  }

  async function takeOver(): Promise<SchedulerLockService> {
    await expire();
    const next = owner();
    if (!(await next.tryAcquire())) {
      throw new Error('takeOver() could not take the expired lock.');
    }
    return next;
  }

  async function stopAll(): Promise<void> {
    await Promise.all(owners.splice(0).map((made) => made.stop()));
  }

  return { owner, hold, expire, takeOver, stopAll };
}
