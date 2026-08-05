import {
  awaitMongoReadiness,
  type MongoReadinessTarget,
} from './quest-provisional-score.mongo-readiness';

function target(
  overrides: Partial<MongoReadinessTarget> = {},
): MongoReadinessTarget & { asPromiseCalls: number } {
  const base = {
    readyState: 1,
    db: {},
    asPromiseCalls: 0,
    asPromise: async () => {
      base.asPromiseCalls += 1;
      return undefined;
    },
    ...overrides,
  };
  return base as MongoReadinessTarget & { asPromiseCalls: number };
}

/*
 * The startup guard reads `connection.db` the instant Nest resolves it. On a
 * cold boot Mongoose has not necessarily opened yet, so `db` is undefined and
 * the guard throws a FATAL bootstrap error — the API does not start.
 *
 * On production that read as "this database cannot support transactions", when
 * the database is a healthy replica set that was still connecting. Waiting is
 * the fix; waiting FOREVER is not, because a connection that never opens has to
 * fail the boot rather than quietly start with scoring off.
 */
describe('awaitMongoReadiness', () => {
  it('given an already-open connection > then returns without waiting', async () => {
    const connection = target({ readyState: 1, db: {} });

    await expect(awaitMongoReadiness(connection, 50)).resolves.toBeUndefined();
    expect(connection.asPromiseCalls).toBe(0);
  });

  it('given a connection still opening > then waits for it', async () => {
    // readyState 2 = connecting. This is the cold-boot case that took the API
    // down: db is absent now, present a moment later.
    const connection = target({
      readyState: 2,
      db: undefined,
      asPromise: async () => {
        connection.asPromiseCalls += 1;
        connection.readyState = 1;
        connection.db = {};
        return undefined;
      },
    });

    await expect(awaitMongoReadiness(connection, 200)).resolves.toBeUndefined();
    expect(connection.asPromiseCalls).toBe(1);
  });

  it('given a connection that never opens > then rejects rather than hanging boot', async () => {
    const connection = target({
      readyState: 2,
      db: undefined,
      asPromise: () => new Promise(() => undefined),
    });

    await expect(awaitMongoReadiness(connection, 40)).rejects.toThrow(
      /readiness/i,
    );
  });

  it('given a connection that opens but exposes no db > then rejects', async () => {
    // Guards the actual precondition rather than a proxy for it: the caller
    // dereferences `.db`, so "connected" without a handle is still not ready.
    const connection = target({
      readyState: 2,
      db: undefined,
      asPromise: async () => {
        connection.readyState = 1;
        return undefined;
      },
    });

    await expect(awaitMongoReadiness(connection, 40)).rejects.toThrow(
      /readiness/i,
    );
  });

  it('given asPromise rejecting > then surfaces the failure', async () => {
    const connection = target({
      readyState: 2,
      db: undefined,
      asPromise: async () => {
        throw new Error('ECONNREFUSED');
      },
    });

    await expect(awaitMongoReadiness(connection, 40)).rejects.toThrow();
  });
});
