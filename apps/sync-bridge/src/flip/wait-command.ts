/**
 * `sync-bridge wait-barrier` (#3020 leftover of #3016; plan §8 step 2, §8.1
 * flip step 1, §9.4 T+15): wait until the barrier ops-run's `sync-barrier`
 * step wrote is applied, so lag 0 holds before a T-60 verify or a flip.
 *
 * Read-only. bin/sync-bridge.ts dispatches it before main() and builds no
 * ops for it: it never writes, takes the writer lock, pages or pings the
 * dead-man. It reads SYNC_BRIDGE_PG_URL only. The barrier id and the
 * application database come from argv; neither is printed. Output is
 * value-free: lag 0, the two clusterTimes, waited_ms and polls.
 */
import { ConfigError, parseWaitBarrierConfig, type WaitBarrierConfig } from "../config.ts";
import { EXIT, type Writer } from "../main.ts";
import { BarrierError, waitForBarrier, type BarrierErrorCode } from "./barrier.ts";

export const WAIT_BARRIER_EXIT = {
  OK: EXIT.OK,
  USAGE: EXIT.USAGE,
  RESEED_REQUIRED: EXIT.RESEED_REQUIRED,
  HALTED: EXIT.HALTED,
  NOT_INITIALISED: EXIT.NOT_INITIALISED,
  TIMED_OUT: 7,
} as const;

export interface WaitBarrierPorts {
  readonly sql: Parameters<typeof waitForBarrier>[0];
  close(): Promise<void>;
}

export interface WaitBarrierDeps {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly stdout: Writer;
  readonly stderr: Writer;
  connect(config: WaitBarrierConfig): Promise<WaitBarrierPorts>;
  sleep?(ms: number): Promise<void>;
  now?(): number;
}

const ERROR_NAME = /^[A-Za-z][A-Za-z0-9]{0,63}$/;
const SQLSTATE = /^[0-9A-Z]{5}$/;
const TRANSPORT_CODE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/;

function field(value: unknown, name: string): unknown {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>)[name] : undefined;
}

function errorName(error: unknown): string {
  const name = field(error, "name");
  return typeof name === "string" && ERROR_NAME.test(name) ? name : "a non-Error value";
}

function failureOf(error: unknown): string {
  const name = errorName(error);
  const state = field(error, "sqlState");
  if (typeof state === "string" && SQLSTATE.test(state)) return `${name} ${state}`;
  const transport = field(error, "transport");
  if (typeof transport === "string" && transport.length <= 64 && TRANSPORT_CODE.test(transport)) {
    return `${name} ${transport}`;
  }
  return name;
}

/** 42P01: no sync.checkpoint; 42703: a column `init` adds is missing. */
function notInitialisedState(error: unknown): string | null {
  const state = field(error, "sqlState");
  return state === "42P01" || state === "42703" ? state : null;
}

function formatTs(ts: { readonly t: number; readonly i: number }): string {
  return `Timestamp(${ts.t}, ${ts.i})`;
}

function exitOf(code: BarrierErrorCode): number {
  switch (code) {
    case "barrier-invalid":
      return WAIT_BARRIER_EXIT.USAGE;
    case "barrier-timeout":
      return WAIT_BARRIER_EXIT.TIMED_OUT;
    case "barrier-halted":
      return WAIT_BARRIER_EXIT.HALTED;
    case "barrier-reseed-required":
      return WAIT_BARRIER_EXIT.RESEED_REQUIRED;
    case "barrier-not-initialised":
      return WAIT_BARRIER_EXIT.NOT_INITIALISED;
    default: {
      const exhaustive: never = code;
      return exhaustive;
    }
  }
}

export async function runWaitBarrier(argv: readonly string[], deps: WaitBarrierDeps): Promise<number> {
  const out = (line: string) => deps.stdout.write(`sync-bridge: ${line}\n`);
  const err = (line: string) => deps.stderr.write(`sync-bridge: ${line}\n`);

  let config: WaitBarrierConfig;
  try {
    config = parseWaitBarrierConfig(argv, deps.env);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    err(`${error.code}: ${error.message}`);
    return WAIT_BARRIER_EXIT.USAGE;
  }

  let ports: WaitBarrierPorts;
  try {
    ports = await deps.connect(config);
  } catch (error) {
    err(`could not prepare the target (${errorName(error)}); nothing was read`);
    return WAIT_BARRIER_EXIT.HALTED;
  }

  const args = config.waitBarrier;
  try {
    const result = await waitForBarrier(
      ports.sql,
      { database: args.database, id: args.id, clusterTime: args.clusterTime },
      {
        timeoutMs: args.timeoutSeconds * 1000,
        ...(deps.sleep === undefined ? {} : { sleep: deps.sleep }),
        ...(deps.now === undefined ? {} : { now: deps.now }),
      },
    );
    if (args.json) {
      deps.stdout.write(
        `${JSON.stringify({
          lag: 0,
          applied_at: result.appliedAt,
          checkpoint_at: result.checkpointAt,
          waited_ms: result.waitedMs,
          polls: result.polls,
        })}\n`,
      );
    } else {
      out("wait-barrier: lag 0");
      out(`applied_at ${formatTs(result.appliedAt)}`);
      out(`checkpoint_at ${formatTs(result.checkpointAt)}`);
      out(`waited_ms ${result.waitedMs}`);
      out(`polls ${result.polls}`);
    }
    return WAIT_BARRIER_EXIT.OK;
  } catch (error) {
    if (error instanceof BarrierError) {
      err(`wait-barrier: ${error.code}`);
      return exitOf(error.code);
    }
    const state = notInitialisedState(error);
    if (state !== null) {
      err(
        `not initialised for this bridge (SqlError ${state}): the store has no sync.checkpoint or misses a column ` +
          "`init` adds; run `sync-bridge init --archive-meta <path|->`",
      );
      return WAIT_BARRIER_EXIT.NOT_INITIALISED;
    }
    err(`could not read the checkpoint (${failureOf(error)}); wait-barrier writes nothing`);
    return WAIT_BARRIER_EXIT.HALTED;
  } finally {
    await ports.close();
  }
}
