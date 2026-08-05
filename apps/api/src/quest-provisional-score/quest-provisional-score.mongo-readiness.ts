/**
 * Wait for the Mongoose connection before asserting anything about it.
 *
 * `QuestProvisionalScoreStartupGuard` runs at `onModuleInit` and immediately
 * reads `connection.db`. Nest resolves providers before the Mongoose connection
 * has necessarily opened, so on a cold boot `db` is `undefined` and the guard
 * throws `"Quest provisional score Mongo readiness is unavailable"` — a fatal
 * bootstrap error that takes the whole API down.
 *
 * That failure is indistinguishable from the real thing it guards against. On
 * production it read as "this database cannot support the feature", when the
 * database is a healthy replica set (`setName: rs0`,
 * `logicalSessionTimeoutMinutes: 30`) that was simply still connecting. A
 * feature can sit switched off for months on a diagnosis like that.
 *
 * So: wait, with a bound. A connection that never opens must still fail the boot
 * — silently starting with scoring disabled would be the same class of bug in
 * the other direction.
 */

/** The slice of `mongoose.Connection` this needs, so tests need no Mongo. */
export type MongoReadinessTarget = {
  /** 0 disconnected, 1 connected, 2 connecting, 3 disconnecting. */
  readyState: number;
  db?: unknown;
  asPromise: () => Promise<unknown>;
};

/**
 * Long enough for a cold Mongo connection, short enough that a genuinely
 * unreachable database fails the boot rather than hanging the deploy.
 */
const QUEST_MONGO_READINESS_TIMEOUT_MS = 30_000;

export async function awaitMongoReadiness(
  connection: MongoReadinessTarget,
  timeoutMs: number = QUEST_MONGO_READINESS_TIMEOUT_MS,
): Promise<void> {
  if (isReady(connection)) return;

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      connection.asPromise(),
      new Promise((_resolve, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error(
                `Quest provisional score Mongo readiness timed out after ${timeoutMs}ms.`,
              ),
            ),
          timeoutMs,
        );
        // Never hold the event loop open on the guard's account.
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }

  // `asPromise()` resolving is not the precondition — the caller dereferences
  // `.db`. Assert the thing actually used, not a proxy for it.
  if (!isReady(connection)) {
    throw new Error(
      'Quest provisional score Mongo readiness resolved without a database handle.',
    );
  }
}

function isReady(connection: MongoReadinessTarget): boolean {
  return connection.readyState === 1 && Boolean(connection.db);
}
