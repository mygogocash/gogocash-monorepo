// The reverse mirror's runner (#3016 V3; plan sections 7.5 and 8.1, ADR-0002
// "Rejections and the HALTED state"): it calls the consumer one batch at a
// time and decides, through ./classify.ts, what each rejection means.
//
// - A successful batch resets the transient budget. An empty one sleeps
//   idleMs (1 s by default, at least 50 ms).
// - busy: another consumer holds the lock. Sleep idleMs and try again: no
//   page, and the budget clock pauses (each busy step's time moves the
//   streak's start forward; the streak is not reset, so two consumers that
//   take turns failing in one outage still page). One report line when
//   standing by starts and one when it ends, at most once a minute; the
//   next line counts the busy periods it did not report.
// - retry: full-jitter backoff, random() * min(capMs, baseMs * 2^n), from
//   500 ms to 10 s by default, and at least inFlightMs (1 s by default)
//   after a failure that may leave its write in flight on the server (a
//   client-side timeout or a dropped connection), so that the retry is less
//   likely to be overtaken by the write it replaces. A failure 60 s or more
//   of non-busy time after the first of an unbroken streak halts instead,
//   with kind transient (founder decision, 2026-10-04).
// - halt: stop the heartbeat (no ping may follow a halt), mark the state row
//   HALTED (./state.ts), then send exactly one page { kind: 'halt', code:
//   'reverse.<code>[.<detail>]', ns }. A failed mark is reported and the page
//   still goes out; a failed page is reported. The runner then stops.
// - halted-elsewhere: the row is already HALTED. Stop the heartbeat and stop,
//   with no mark and no page. The dead-man covers a crash between a mark and
//   its page, as for the forward bridge (plan §7.5).
//
// The consumer keeps every row of a rejected batch, so nothing here skips,
// dead-letters or deletes. Report lines carry codes, kinds, namespaces,
// counts and delays only. Nothing is wired into main.ts yet; the wiring
// slice builds a runner from the ops ports and adds clear-halt.

import type { AlertSink, Heartbeat, Report } from "../ops/types.ts";
import type { SqlClient } from "../sql/client.ts";
import { classifyReverseError, mayLeaveWriteInFlight, type ReverseHaltKind } from "./classify.ts";
import { ReverseSpecError, type ReverseConsumer } from "./consumer.ts";
import { ReverseError, type ReverseErrorCode } from "./project.ts";
import { markReverseHalted, type ReverseHalt } from "./state.ts";

/** Where a halt is recorded: markReverseHalted on the consumer's database, or a double. */
export interface ReverseHaltPort {
  /** Resolves true when it marked, false when the row was already HALTED; rejects when it could not mark. */
  markHalted(halt: ReverseHalt): Promise<boolean>;
}

type StateSource =
  | { readonly sql: SqlClient; readonly state?: never }
  | { readonly state: ReverseHaltPort; readonly sql?: never };

export type ReverseRunnerOptions = StateSource & {
  readonly consumer: Pick<ReverseConsumer, "consumeBatch">;
  readonly alerts?: AlertSink;
  readonly heartbeat?: Heartbeat;
  readonly report: Report;
  /** Waits `ms`; resolves early, and should never reject, when `signal` aborts. */
  readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Milliseconds on a clock that only moves forward; it measures the transient budget. */
  readonly now: () => number;
  /** In [0, 1); Math.random by default. */
  readonly random?: () => number;
  readonly retry?: {
    /** The first backoff bound (default 500 ms). */
    readonly baseMs?: number;
    /** The largest backoff bound (default 10 s). */
    readonly capMs?: number;
    /** How long an unbroken streak of transient failures may last, busy time excluded, before it halts (default 60 s). */
    readonly budgetMs?: number;
    /**
     * The shortest delay after a failure that may leave its write in flight
     * on the server (MongoOperationTimeoutError, MongoNetworkTimeoutError,
     * MongoNetworkError; default 1 s). The wiring slice may raise it toward
     * the writer's timeoutMS: that narrows, and cannot close, the window in
     * which the timed-out write lands after its retry (V4 and V5 detect it).
     */
    readonly inFlightMs?: number;
  };
  /**
   * The sleep after an empty batch and while busy (default 1 s), an integer
   * from 50 ms to 1 h, or ReverseSpecError idle-ms: a busy batch fails at
   * once on the lock's NOWAIT, so a shorter sleep would spin on it.
   */
  readonly idleMs?: number;
};

export type ReverseStep =
  | { readonly kind: "batch"; readonly rows: number }
  | { readonly kind: "idle" }
  | { readonly kind: "busy" }
  | { readonly kind: "retry"; readonly attempt: number; readonly delayMs: number }
  | {
      readonly kind: "halted";
      readonly code: ReverseErrorCode;
      /** The page's code: reverse.<code>[.<detail>]. */
      readonly page: string;
      readonly haltKind: ReverseHaltKind;
      /** true: marked; false: already HALTED (the first cause kept); null: the mark failed. */
      readonly marked: boolean | null;
    }
  | { readonly kind: "halted-elsewhere" }
  | { readonly kind: "aborted" };

export interface ReverseRunner {
  /** One batch and what follows it (a sleep, a mark and a page). A stopped runner returns its last step. */
  step(): Promise<ReverseStep>;
  /** Steps until the runner stops (its halt step) or `signal` aborts between steps ({ kind: 'aborted' }). */
  run(signal: AbortSignal): Promise<ReverseStep>;
}

const DEFAULT_BASE_MS = 500;
const DEFAULT_CAP_MS = 10_000;
const DEFAULT_BUDGET_MS = 60_000;
const DEFAULT_IDLE_MS = 1_000;
/** The shortest idleMs: the floor between two busy attempts on the batch lock. */
const MIN_IDLE_MS = 50;
const DEFAULT_IN_FLIGHT_MS = 1_000;
/** At most one standing-by line (and its end) per this many milliseconds. */
const BUSY_REPORT_MS = 60_000;
const MAX_MS = 3_600_000;
/** The pager's code shape. */
const PAGE_CODE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** The pager's namespace shape. */
const NAMESPACE = /^[A-Za-z0-9_-]{1,63}\.[A-Za-z0-9_.-]{1,200}$/;
const ERROR_NAME = /^[A-Za-z][A-Za-z0-9]{0,63}$/;

function errorName(error: unknown): string {
  const name = typeof error === "object" && error !== null ? (error as { name?: unknown }).name : undefined;
  return typeof name === "string" && ERROR_NAME.test(name) ? name : "unexpected-error";
}

/** A ReverseError as it is; anything else, value-free, as consumer-failed with its class name. */
function reverseErrorOf(error: unknown): ReverseError {
  if (error instanceof ReverseError) return error;
  const name = errorName(error);
  return new ReverseError("consumer-failed", null, name === "unexpected-error" ? null : name);
}

/** reverse.<code>.<detail> when that fits the pager's code shape, else reverse.<code>. */
function pageCodeOf(error: ReverseError): string {
  const base = `reverse.${error.code}`;
  if (error.detail === null) return base;
  const withDetail = `${base}.${String(error.detail)}`;
  return PAGE_CODE.test(withDetail) ? withDetail : base;
}

const nsOf = (error: ReverseError) => (typeof error.ns === "string" && NAMESPACE.test(error.ns) ? error.ns : null);

function boundedMs(value: number, min: number, name: string): number {
  if (!Number.isInteger(value) || value < min || value > MAX_MS) throw new RangeError(`${name} must be an integer from ${min} to ${MAX_MS}`);
  return value;
}

export function createReverseRunner(options: ReverseRunnerOptions): ReverseRunner {
  const { consumer, alerts, heartbeat, report, sleep, now } = options;
  const random = options.random ?? Math.random;
  const baseMs = boundedMs(options.retry?.baseMs ?? DEFAULT_BASE_MS, 1, "retry.baseMs");
  const capMs = boundedMs(options.retry?.capMs ?? DEFAULT_CAP_MS, 1, "retry.capMs");
  if (capMs < baseMs) throw new RangeError("retry.capMs must be at least retry.baseMs");
  const budgetMs = boundedMs(options.retry?.budgetMs ?? DEFAULT_BUDGET_MS, 1, "retry.budgetMs");
  const inFlightMs = boundedMs(options.retry?.inFlightMs ?? DEFAULT_IN_FLIGHT_MS, 0, "retry.inFlightMs");
  const idleMs = options.idleMs ?? DEFAULT_IDLE_MS;
  if (!Number.isInteger(idleMs) || idleMs < MIN_IDLE_MS || idleMs > MAX_MS) throw new ReverseSpecError("idle-ms", String(idleMs));
  const port: ReverseHaltPort =
    options.state ?? { markHalted: (halt) => markReverseHalted(options.sql as SqlClient, halt) };

  let stopped: ReverseStep | null = null;
  let busy = false;
  /** Whether the current busy period's standing-by line was printed, and so its end is. */
  let busyReported = false;
  /** The clock at the last standing-by line. */
  let busyLineAt: number | null = null;
  /** Busy periods since that line that printed nothing. */
  let unreportedBusy = 0;
  /** The clock at the first failure of the current transient streak, moved forward by every busy step since. */
  let streakStart: number | null = null;
  let attempt = 0;
  let signal: AbortSignal | undefined;

  const say = (line: string): void => {
    try {
      report(line);
    } catch {
      // A broken reporter must not turn a halt into a crash.
    }
  };

  async function pause(ms: number): Promise<void> {
    try {
      await sleep(ms, signal);
    } catch {
      // An aborted sleep ends early; run() checks the signal next.
    }
  }

  function enterBusy(at: number): void {
    if (busy) return;
    busy = true;
    busyReported = busyLineAt === null || at - busyLineAt >= BUSY_REPORT_MS;
    if (!busyReported) {
      unreportedBusy += 1;
      return;
    }
    const more = unreportedBusy === 0 ? "" : `; ${unreportedBusy} more busy periods since the last report`;
    say(`reverse consumer busy: another consumer holds sync.mirror_consumer; standing by${more}`);
    busyLineAt = at;
    unreportedBusy = 0;
  }

  function leaveBusy(): void {
    if (!busy) return;
    busy = false;
    if (busyReported) say("reverse consumer no longer busy");
  }

  function backoffMs(n: number): number {
    const bound = Math.min(capMs, baseMs * 2 ** Math.min(n, 52));
    const r = random();
    const unit = Number.isFinite(r) ? Math.min(Math.max(r, 0), 1) : 1;
    return Math.floor(unit * bound);
  }

  async function halt(error: ReverseError, kind: ReverseHaltKind, why: string): Promise<ReverseStep> {
    const page = pageCodeOf(error);
    const ns = nsOf(error);
    const where = ns === null ? "" : ` in ${ns}`;
    // No ping may follow a halt, so the dead-man stops before the mark.
    try {
      heartbeat?.stop();
    } catch {
      // Heartbeat.stop never throws by contract; a broken one must not block the page.
    }
    let marked: boolean | null;
    try {
      marked = await port.markHalted({ code: error.code, kind, ns: error.ns, detail: error.detail });
      say(`reverse halted (${page})${where}, ${kind}${why}; ${marked ? "marked HALTED" : "already HALTED, the first cause kept"}`);
    } catch (markError) {
      marked = null;
      say(`reverse halted (${page})${where}, ${kind}${why}; marking HALTED failed (${errorName(markError)})`);
    }
    try {
      await alerts?.send({ kind: "halt", code: page, ns });
    } catch (sendError) {
      say(`reverse page not delivered (${errorName(sendError)})`);
    }
    stopped = { kind: "halted", code: error.code, page, haltKind: kind, marked };
    return stopped;
  }

  async function step(): Promise<ReverseStep> {
    if (stopped !== null) return stopped;
    const startedAt = now();
    let rows: number;
    try {
      rows = (await consumer.consumeBatch()).rows;
    } catch (thrown) {
      const error = reverseErrorOf(thrown);
      const { disposition, kind } = classifyReverseError(error);
      switch (disposition) {
        case "busy":
          enterBusy(now());
          await pause(idleMs);
          // The budget clock pauses while busy: this step's time, its call
          // and its sleep, does not count against the streak.
          if (streakStart !== null) streakStart += now() - startedAt;
          return { kind: "busy" };
        case "halted-elsewhere": {
          leaveBusy();
          try {
            heartbeat?.stop();
          } catch {
            // As in halt().
          }
          const code = typeof error.detail === "string" && PAGE_CODE.test(error.detail) ? error.detail : "unknown";
          say(`reverse consumer is HALTED (${code}); stopping without a mark or a page`);
          stopped = { kind: "halted-elsewhere" };
          return stopped;
        }
        case "retry": {
          leaveBusy();
          const at = now();
          streakStart ??= at;
          const failingMs = at - streakStart;
          if (!(failingMs < budgetMs)) return halt(error, "transient", `: failing for ${failingMs} ms, busy time excluded`);
          const jitterMs = backoffMs(attempt);
          const delayMs = mayLeaveWriteInFlight(error) ? Math.max(jitterMs, inFlightMs) : jitterMs;
          attempt += 1;
          say(`reverse batch failed (${pageCodeOf(error)}), transient; retry ${attempt} in ${delayMs} ms`);
          await pause(delayMs);
          return { kind: "retry", attempt, delayMs };
        }
        case "halt":
          leaveBusy();
          return halt(error, kind, "");
      }
    }
    leaveBusy();
    streakStart = null;
    attempt = 0;
    if (rows === 0) {
      await pause(idleMs);
      return { kind: "idle" };
    }
    return { kind: "batch", rows };
  }

  return {
    step,
    async run(abort) {
      signal = abort;
      try {
        while (!abort.aborted) {
          const outcome = await step();
          if (outcome.kind === "halted" || outcome.kind === "halted-elsewhere") return outcome;
        }
        return { kind: "aborted" };
      } finally {
        signal = undefined;
      }
    },
  };
}
