import type { TransactionToken } from './transaction.port';

/**
 * A named lease: one record that says which holder may run a job (#6557 Q3).
 *
 * Expiry is the database clock. On MongoDB that is `$$NOW`, fixed per
 * command. On Postgres the adapter uses `clock_timestamp()`. `now()` is the
 * start of the transaction, so a renew inside a long run would compute
 * expiry from when the run began and the two stores would disagree by the
 * length of the run.
 *
 * Every take mints a new `ownerToken`, and that token is the fence. `acquire`
 * is not re-entrant: a holder that calls it again gets `null` and must
 * `renew` with the handle it kept. The scheduler lock still re-takes with
 * one token per process. It adopts this port later, in its own money Part,
 * and only after a design note. It is not a user of this port.
 *
 * Only `assertInRun` protects a write. It always writes a changed value (it
 * raises `fenced_writes`), so on MongoDB the update takes a write intent and
 * a takeover collides with it until the run commits. An update that changed
 * nothing would not. On Postgres any update locks the row. `assertHeld` is
 * one read and cannot fence anything that follows it. A job with an effect
 * outside the database (a payment call, a message) is protected only as far
 * as its own idempotency key goes.
 *
 * Release sets the expiry to the database clock and keeps the record.
 * Nothing deletes a lease. "Already taken", including a lost race to create
 * the record, is `null`.
 *
 * `storageReady` is false until the unique key exists. It throws when the
 * database cannot answer. On Postgres the adapter reads the catalog once at
 * start (the constraint exists, by name), caches that answer, and a
 * schema-migration test still proves the constraint. A constant `true` would
 * hide a process that started before the migration.
 */
export class LeaseLostError extends Error {
  constructor() {
    super('Lease lost.');
    this.name = 'LeaseLostError';
  }
}

/**
 * The handle from a take. Callers pass it back. `ownerToken` fences job
 * state that still lives on the same record; the port does not grow
 * job-specific filters. `ttlMs` stays on the handle so any adapter instance
 * can fence it in `assertInRun` without per-instance memory.
 */
export class Lease {
  constructor(
    readonly key: string,
    readonly ownerToken: string,
    public ttlMs?: number,
  ) {}
}

export abstract class LeasePort {
  /** Free, or expired by the database clock. `null` when another holder has it. */
  abstract acquire(key: string, ttlMs: number): Promise<Lease | null>;

  /** Extends it from the database clock. False when another holder took it. */
  abstract renew(lease: Lease, ttlMs: number): Promise<boolean>;

  /** Lets the next holder in now. False when this handle was already lost. Keeps the record. */
  abstract release(lease: Lease): Promise<boolean>;

  /** One read. Throws `LeaseLostError` when another holder took it. */
  abstract assertHeld(lease: Lease): Promise<void>;

  /**
   * The first write of a run. Always raises the fence counter and extends
   * the expiry from the database clock. Throws `LeaseLostError`, so nothing
   * in the run commits, when another holder took it.
   */
  abstract assertInRun(lease: Lease, tx: TransactionToken): Promise<void>;

  /** Whether the store holds the unique lease key. Never true on a guess. */
  abstract storageReady(options: { maxTimeMS: number }): Promise<boolean>;
}
