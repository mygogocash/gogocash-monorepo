/**
 * A unique key refused a write inside a transaction (#6557). The transaction
 * is over: nothing in it commits, and `TransactionPort.run` rejects with this
 * error. A caller that wants a "duplicate" answer catches it outside `run`.
 *
 * Adapters throw it; services only catch it. It carries no store error code,
 * so no service reads MongoDB's 11000 or Postgres's 23505: the store's own
 * error is kept as `cause`, for logs. Outside a transaction a duplicate is a
 * named result instead (`'duplicate'`), as each port states.
 */
export class DuplicateKeyError extends Error {
  /** The store's own error. Not enumerable, as a native `cause` is. */
  declare readonly cause?: unknown;

  constructor(
    message = 'A unique key refused the write, so the transaction is over.',
    options?: { cause?: unknown },
  ) {
    super(message);
    this.name = 'DuplicateKeyError';
    // The API targets ES2021, whose Error constructor takes no options.
    if (options && 'cause' in options) {
      Object.defineProperty(this, 'cause', {
        value: options.cause,
        writable: true,
        configurable: true,
        enumerable: false,
      });
    }
  }
}
