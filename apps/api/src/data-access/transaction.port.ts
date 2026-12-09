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
 *   - A throw from `fn` rolls everything back and reaches the caller (after a
 *     duplicate key, a store error reaches it as the duplicate: below).
 *   - The value `fn` returns on its last, committed run is what `run` returns.
 *   - `fn` never catches a database error: it lets it reach `run` unchanged.
 *     A swallowed error commits a half-done write or makes the retry loop
 *     spin; a wrapped error loses the label that marks it transient.
 *   - A duplicate key ends the run (#6557). Both databases abort the whole
 *     transaction on one, so an adapter method that meets a unique key
 *     inside a run throws `DuplicateKeyError` (`duplicate-key.error.ts`),
 *     never a named result, and `run` rejects with it after one attempt,
 *     with nothing committed. A caller that wants a "duplicate" answer
 *     catches it outside `run`. The token is dead after a duplicate: any
 *     further use of it throws the same error at once, and `run` still
 *     rejects if `fn` swallowed the error and returned. After a duplicate,
 *     a store error from a later write ends the run with the duplicate (on
 *     MongoDB it is transient and would run `fn` again), while `fn`'s own
 *     errors reach the caller unchanged. A raw duplicate
 *     that leaves `fn` (a write a named exception still makes) reaches the
 *     caller as `DuplicateKeyError` too. An insert-if-absent that raises
 *     nothing for an existing key (an upsert on exactly the unique key with
 *     `$setOnInsert`; `ON CONFLICT DO NOTHING`) does not end the run, and
 *     may answer `'exists'`. No savepoints: MongoDB has none.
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

/** True when `value` is an opaque transaction token from any `TransactionPort`. */
export function isTransactionToken(value: unknown): value is TransactionToken {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { kind?: unknown }).kind === 'transaction-token'
  );
}

export abstract class TransactionPort {
  abstract run<T>(fn: (tx: TransactionToken) => Promise<T>): Promise<T>;
}
