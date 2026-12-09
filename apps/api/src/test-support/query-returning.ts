/**
 * A Mongoose query double that resolves to `value` however the caller
 * finishes it: chained `.select()` / `.sort()`, then `await query.lean()`,
 * `query.lean().exec()`, `query.exec()`, or awaiting the query itself.
 *
 * Model doubles that only answered one finishing shape broke whenever service
 * code read the same model a second way. This answers all of them, so a test
 * states WHAT the database holds rather than HOW it is asked.
 */
export function queryReturning<T>(value: T) {
  const settle = () => Promise.resolve(value);
  const finished = {
    exec: settle,
    then: <R1 = T, R2 = never>(
      onFulfilled?: ((result: T) => R1 | PromiseLike<R1>) | null,
      onRejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null,
    ) => settle().then(onFulfilled, onRejected),
  };
  const query: Record<string, unknown> = {
    exec: finished.exec,
    then: finished.then,
    select: () => query,
    sort: () => query,
    lean: () => finished,
  };
  return query;
}
