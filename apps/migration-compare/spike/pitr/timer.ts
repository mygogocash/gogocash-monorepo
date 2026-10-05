// K15 (#3017): the S5 branch-ready timer. It polls connect until the branch
// accepts a session that runs a statement, and reports the milliseconds from
// the first attempt. The founder starts it when the console creates or
// restores the branch (S5 creation time; for S4, the restore time).
//
// Every failure is retried until the timeout; only a SqlError's value-free
// message (`sql-error` and the SQLSTATE) is kept, never another error's
// text, which could quote the connection string.

import { SqlError, type PgConnection } from "../../src/sql/session.ts";

export interface TimerDeps {
  connect(): Promise<PgConnection>;
  nowMs(): number;
  sleep(ms: number): Promise<void>;
}

export interface TimerResult {
  readonly ready: boolean;
  /** From the first attempt to the session's first statement, or to the last attempt. */
  readonly elapsed_ms: number;
  readonly attempts: number;
  /** The last failure, `sql-error[ SQLSTATE]` or `connect-failed`, or null. */
  readonly last_error: string | null;
}

/** Polls every `intervalMs` until a session runs `SELECT 1`, giving up when the next attempt would pass `timeoutMs`. */
export async function timeUntilReady(
  deps: TimerDeps,
  options: { readonly intervalMs: number; readonly timeoutMs: number },
): Promise<TimerResult> {
  const started = deps.nowMs();
  let attempts = 0;
  let lastError: string | null = null;
  for (;;) {
    attempts += 1;
    try {
      const session = await deps.connect();
      try {
        await session.query("SELECT 1");
      } finally {
        await session.end().catch(() => {});
      }
      return { ready: true, elapsed_ms: deps.nowMs() - started, attempts, last_error: lastError };
    } catch (error) {
      lastError = error instanceof SqlError ? error.message : "connect-failed";
    }
    const elapsed = deps.nowMs() - started;
    if (elapsed + options.intervalMs > options.timeoutMs) {
      return { ready: false, elapsed_ms: elapsed, attempts, last_error: lastError };
    }
    await deps.sleep(options.intervalMs);
  }
}
