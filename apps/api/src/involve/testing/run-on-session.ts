import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

/**
 * #6465 Part 10: a unit spec's integrity run, on the token. The catalogue
 * sync runs on `withIntegrityMutationWithTx`, so a spec that handed the old
 * session bridge a plain object as the session stands in for the token run
 * with this instead. The real `MongoTransactionAdapter` runs `fn` over a
 * stub connection whose one session is `session` itself, so the session the
 * adapters pass on (`mongoSessionOf(tx)`) is that very object and a spec's
 * `{ session }` assertion still holds.
 *
 * The stub transaction runs `fn` once: what `fn` returns commits, and what
 * it throws leaves the run as `MongoTransactionAdapter.run` hands it on. Its
 * two driver methods are added to `session` as non-enumerable properties, so
 * an equality check on the session sees only the spec's own fields.
 */
export function runOnSession<T>(
  session: object,
  fn: (tx: TransactionToken) => Promise<T>,
): Promise<T> {
  Object.defineProperties(session, {
    withTransaction: {
      configurable: true,
      value: async (body: () => Promise<unknown>) => body(),
    },
    endSession: { configurable: true, value: async () => undefined },
  });
  return new MongoTransactionAdapter({
    startSession: async () => session,
  } as never).run(fn);
}
