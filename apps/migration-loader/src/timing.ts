// The D3 timing budget (zero-loss plan section 6, step 4): one budget used
// everywhere, T_etl + T_verify <= 1/3 of the freeze window. Route A's W7
// window and route B's T+15-45 slot are both 30 minutes, so the default
// budget is 10 minutes.

/** The 30-minute freeze window of plan section 6, step 4. */
export const FREEZE_WINDOW_MS = 1_800_000;

export interface Timings {
  readonly t_etl_ms: number;
  readonly t_verify_ms: number;
}

export interface BudgetResult {
  /** floor(freeze window / 3). */
  readonly budget_ms: number;
  readonly total_ms: number;
  readonly result: "PASS" | "FAIL";
}

/** A millisecond clock; tests pass a fake one. */
export type Clock = () => number;

function duration(name: string, value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be a finite, non-negative number of ms`);
  }
  return value;
}

/**
 * Whether T_etl + T_verify fits in a third of the freeze window. Throws a
 * RangeError for a timing or window that is not a finite, non-negative
 * number, and for an empty window.
 */
export function budgetCheck(
  timings: Timings,
  freezeWindowMs: number = FREEZE_WINDOW_MS,
): BudgetResult {
  const etl = duration("t_etl_ms", timings?.t_etl_ms);
  const verify = duration("t_verify_ms", timings?.t_verify_ms);
  const window = duration("freezeWindowMs", freezeWindowMs);
  if (window === 0) throw new RangeError("freezeWindowMs must be positive");
  const budget = Math.floor(window / 3);
  const total = etl + verify;
  return {
    budget_ms: budget,
    total_ms: total,
    result: total <= budget ? "PASS" : "FAIL",
  };
}

/**
 * Runs `fn` once and returns its value with the elapsed clock time. A failure
 * propagates unchanged, so a failed step never yields a timing.
 */
export async function timed<T>(
  clock: Clock,
  fn: () => T | Promise<T>,
): Promise<{ value: T; ms: number }> {
  const start = clock();
  const value = await fn();
  return { value, ms: clock() - start };
}

/** The default clock: monotonic, in milliseconds. */
export const monotonicClock: Clock = () => performance.now();
