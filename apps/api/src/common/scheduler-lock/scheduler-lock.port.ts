import type { HeldSchedulerLock, WriteFence } from './scheduler-fence';

/**
 * The scheduler lock's own port (#6396 Part 4). Not LeasePort.
 *
 * A same owner taking the lock again must not bump `counter`. Release writes
 * `{ $set: { expires_at: new Date(0) } }`, not a pipeline on `$$NOW`. The
 * fence is `{ $inc: { fenced_writes: 1 } }` inside the caller's session, and
 * it does not extend the expiry. The collection stays `scheduler_locks`, and
 * `_id` stays the lock key. LeasePort is a different lease.
 */
export type SchedulerLockSnapshot = {
  owner_token: string;
  counter: number;
  incarnation: string | null;
};

/** One compare, create, or renew. The port mints no owner token. */
export type SchedulerLockWrite = {
  lockKey: string;
  ownerToken: string;
  ttlMs: number;
  callTimeoutMs: number;
};

export abstract class SchedulerLockPort {
  /**
   * Compare-and-set when the record is this owner's or already expired.
   * Null when the record is missing or another owner still holds it.
   * Does not insert.
   */
  abstract compareAndTake(
    input: SchedulerLockWrite,
  ): Promise<SchedulerLockSnapshot | null>;

  /** True when a record with this key exists, held or expired. */
  abstract recordExists(
    lockKey: string,
    callTimeoutMs: number,
  ): Promise<boolean>;

  /**
   * Insert the record when none exists. `'duplicate'` when a concurrent
   * insert won the same key. Null when the write returned no document.
   * Any other store failure throws.
   */
  abstract createIfAbsent(
    input: SchedulerLockWrite,
  ): Promise<SchedulerLockSnapshot | null | 'duplicate'>;

  /** Push the expiry out. False when this owner no longer matches. */
  abstract renew(input: SchedulerLockWrite): Promise<boolean>;

  /**
   * Hand the lock over. False when this owner no longer matches. The
   * record stays.
   */
  abstract release(input: {
    lockKey: string;
    ownerToken: string;
    callTimeoutMs: number;
  }): Promise<boolean>;

  /**
   * The fence for one held counter. The values are fixed at this call.
   * The `$inc` joins the session the caller passes to `assertInSession`.
   */
  abstract heldFence(held: HeldSchedulerLock): WriteFence;
}
