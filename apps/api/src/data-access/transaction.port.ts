/**
 * The transaction port of the data-access layer (Neon move, S1.5, #6395).
 *
 * A service that needs several writes to land together asks this port to run a
 * function in one transaction. It never sees a database session: the function
 * receives an opaque token, and only adapters can turn that token back into
 * what their database needs (`mongoSessionOf` for the MongoDB adapter).
 * Outside an adapter, `mongoSessionOf` is refused by
 * `scripts/lint-model-injection.mjs` unless a named exception allows it: the
 * floating widget hands the session to `AdminActivityService.appendRequired`
 * until that service moves behind the layer (#6402).
 *
 * The rules for `fn`, which every adapter keeps (the contract suite checks
 * them):
 *   - `fn` may run more than once. A database may retry the whole transaction
 *     after a transient error, so `fn` must be safe to run again: no counter
 *     outside the database, no message sent, no call to another service.
 *   - A throw from `fn` rolls everything back and reaches the caller.
 *   - The value `fn` returns on its last, committed run is what `run` returns.
 *   - `fn` never catches a database error: it lets it reach `run` unchanged.
 *     A swallowed error commits a half-done write or makes the retry loop
 *     spin; a wrapped error loses the label that marks it transient.
 *   - Every write inside `fn` goes through the token (for MongoDB, the session
 *     from `mongoSessionOf`), and any Mongoose document `fn` saves is created
 *     inside `fn`, so a retry starts from a clean document. Mongoose's
 *     `Model.create(doc, { session })` with a single document, not an array,
 *     does not use the session: pass an array.
 *   - A `run` inside another `run` opens a second, separate transaction. Do
 *     not nest them.
 *   - `fn` never commits or aborts the transaction itself; `run` does.
 */
export interface TransactionToken {
  /** Opaque. Only adapters read it. */
  readonly kind: 'transaction-token';
}

export abstract class TransactionPort {
  abstract run<T>(fn: (tx: TransactionToken) => Promise<T>): Promise<T>;
}
