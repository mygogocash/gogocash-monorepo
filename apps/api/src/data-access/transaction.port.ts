/**
 * The transaction port of the data-access layer (Neon move, S1.5, #6395).
 *
 * A service that needs several writes to land together asks this port to run a
 * function in one transaction. It never sees a database session: the function
 * receives an opaque token, and only adapters can turn that token back into
 * what their database needs (`mongoSessionOf` for the MongoDB adapter).
 *
 * The rules for `fn`, which every adapter keeps (the contract suite checks
 * them):
 *   - `fn` may run more than once. A database may retry the whole transaction
 *     after a transient error, so `fn` must be safe to run again: no counter
 *     outside the database, no message sent, no call to another service.
 *   - A throw from `fn` rolls everything back and reaches the caller.
 *   - The value `fn` returns on its last, committed run is what `run` returns.
 */
export interface TransactionToken {
  /** Opaque. Only adapters read it. */
  readonly kind: 'transaction-token';
}

export abstract class TransactionPort {
  abstract run<T>(fn: (tx: TransactionToken) => Promise<T>): Promise<T>;
}
