/**
 * `sync-bridge status` (#3020; runbook sections 6.1 and 8): where the bridge
 * stands, read-only, and two waits that hold the runbook's gates.
 *
 * The report: the state, the halt code and kind, the writer epoch, the
 * checkpoint's clusterTime (the last committed group's) and its age, the lag
 * against Mongo's operationTime, the Route C stale mark, the last
 * checkpoint_history seq and the stream-count totals.
 *
 * The lag is measured from the source, not from the checkpoint alone. On an
 * idle source the checkpoint stays at the last group while operationTime
 * moves on (the server's periodic no-op writes), so "operationTime minus the
 * checkpoint" would grow for ever on a bridge that has applied everything.
 * Instead the source probe (src/status/ports.ts) opens the bridge's own
 * change stream at the stored resume token, or just after T0 before the
 * first group, and reads one event:
 *
 * - an event: the lag is operationTime minus that first uncommitted event's
 *   clusterTime, in whole seconds, as the run loop's lag line counts it;
 * - none, once the stream's postBatchResumeToken has reached the
 *   operationTime of its first reply: every change event up to there is
 *   committed, and the lag is 0 s;
 * - neither within the probe's limit, or a failure: the lag is unknown, by a
 *   value-free code.
 *
 * `--wait-lag-zero` exits 0 once the lag is 0 s. `--wait-past <clusterTime>`
 * exits 0 once every change event at or before it is committed and the
 * source has reached it, which is how the loader and the verify hold the
 * empty-oplog rule (no unique constraint and no verify until the checkpoint
 * passes the dump's end time). Both need --timeout; a timeout exits 7, and a
 * store that is or becomes HALTED (4) or RESEED_REQUIRED (3) stops the wait
 * at once, because the bridge applies nothing until a person acts.
 *
 * Status never writes, runs DDL, takes the writer lock, pages or pings the
 * dead-man: bin/sync-bridge.ts dispatches it before main() and builds no ops
 * for it. Output is value-free: states, codes, kinds, counts, clusterTimes,
 * UTC times and the writer epoch, never a connection string, a host, a
 * resume token or a document value.
 */
import { compareTs, type OplogTs } from "../../../../packages/data-model/src/archive/oplog.ts";
import type { StreamStart } from "../capture/stream.ts";
import { ConfigError, parseStatusConfig, type StatusArgs, type StatusConfig } from "../config.ts";
import { EXIT, type Writer } from "../main.ts";
import type { BridgeState, HaltKind, StartMode } from "../state/store.ts";

export const STATUS_EXIT = {
  /** The report was printed, or a wait's condition holds. */
  OK: EXIT.OK,
  /** A usage or configuration refusal; nothing was read. */
  USAGE: EXIT.USAGE,
  /** A wait stopped: the store is RESEED_REQUIRED. */
  RESEED_REQUIRED: EXIT.RESEED_REQUIRED,
  /** The checkpoint could not be read, or a wait stopped: the store is HALTED. */
  HALTED: EXIT.HALTED,
  /** No checkpoint row, or no sync schema. */
  NOT_INITIALISED: EXIT.NOT_INITIALISED,
  /** A wait whose condition did not hold before --timeout. */
  TIMED_OUT: 7,
} as const;

/** One read of the bridge's state (src/status/ports.ts readCheckpoint). */
export interface CheckpointSnapshot {
  readonly state: BridgeState;
  readonly reason: string | null;
  readonly haltKind: HaltKind | null;
  readonly writerEpoch: bigint;
  readonly startMode: StartMode;
  readonly startAt: OplogTs;
  readonly t0: OplogTs;
  /** The stored resume token: handed to the source probe only, never printed. */
  readonly token: Uint8Array | null;
  /** The last checkpoint_history row; null before the first group. */
  readonly last: { readonly seq: bigint; readonly clusterTime: OplogTs; readonly committedAt: Date } | null;
  readonly routeCStaleSince: Date | null;
  /** sync.stream_counts summed per operation, and how many namespaces it names. */
  readonly streamCounts: {
    readonly namespaces: bigint;
    readonly insert: bigint;
    readonly update: bigint;
    readonly replace: bigint;
    readonly delete: bigint;
  };
}

/** What the source probe found after the checkpoint (src/status/ports.ts probeSource). */
export type SourceVerdict =
  /** The first change event after the checkpoint, uncommitted. */
  | { readonly kind: "pending"; readonly operationTime: OplogTs; readonly firstPending: OplogTs }
  /** No change event after the checkpoint up to `scannedTo`, a postBatchResumeToken's clusterTime. */
  | { readonly kind: "caught-up"; readonly operationTime: OplogTs; readonly scannedTo: OplogTs }
  | { readonly kind: "unknown"; readonly code: string };

export interface StatusPorts {
  /** Null when the store has never been initialised. */
  readCheckpoint(): Promise<CheckpointSnapshot | null>;
  /** Never rejects: a failure is an unknown verdict. */
  probeSource(start: StreamStart): Promise<SourceVerdict>;
  close(): Promise<void>;
}

export interface StatusDeps {
  /** Read for SYNC_BRIDGE_MONGO_URI, SYNC_BRIDGE_PG_URL and NODE_TLS_REJECT_UNAUTHORIZED only. */
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly stdout: Writer;
  readonly stderr: Writer;
  now(): Date;
  sleep(ms: number): Promise<void>;
  /** Creates the ports without connecting; the first read connects. */
  connect(config: StatusConfig): Promise<StatusPorts>;
  /** Between two reads while waiting; 5 s by default. */
  readonly pollMs?: number;
}

const DEFAULT_POLL_MS = 5_000;
/** stderr reports a wait's progress at its first read and then at most once a minute. */
const PROGRESS_EVERY_MS = 60_000;
const CODE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const ERROR_NAME = /^[A-Za-z][A-Za-z0-9]{0,63}$/;
const SQLSTATE = /^[0-9A-Z]{5}$/;
const TRANSPORT_CODE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/;
const UINT32_MAX = 0xffff_ffff;

function field(value: unknown, name: string): unknown {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>)[name] : undefined;
}

function errorName(error: unknown): string {
  const name = field(error, "name");
  return typeof name === "string" && ERROR_NAME.test(name) ? name : "a non-Error value";
}

/** A failed read as its name and, when value-free, its SQLSTATE, transport code or store code. */
function failureOf(error: unknown): string {
  const name = errorName(error);
  const state = field(error, "sqlState");
  if (typeof state === "string" && SQLSTATE.test(state)) return `${name} ${state}`;
  const transport = field(error, "transport");
  if (typeof transport === "string" && transport.length <= 64 && TRANSPORT_CODE.test(transport)) return `${name} ${transport}`;
  const code = field(error, "code");
  if (name === "StoreError" && typeof code === "string" && CODE.test(code)) return `${name} ${code}`;
  return name;
}

/** 42P01: no sync.checkpoint; 42703: a column `init` adds is missing. */
function notInitialisedState(error: unknown): string | null {
  const state = field(error, "sqlState");
  return state === "42P01" || state === "42703" ? state : null;
}

const formatTs = (ts: OplogTs) => `Timestamp(${ts.t}, ${ts.i})`;
const printableReason = (reason: string) => (CODE.test(reason) ? reason : "(reason not printable)");
const safeCode = (code: string) => (CODE.test(code) ? code : "unexpected-error");

/** The bridge's counts are far below 2^53; a larger one is not a row the bridge wrote. */
function count(value: bigint): number {
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError("count out of range");
  return Number(value);
}

/**
 * Where the probe opens the stream: after the stored token, exactly as `run`
 * resumes, or, before the first group, just after T0. A group at or before T0
 * is never applied (plan §6.1), so the events from the archive start to T0
 * are not pending; a group that straddles T0 has an event after it.
 */
function probeStart(snapshot: CheckpointSnapshot): StreamStart {
  if (snapshot.token !== null) return { kind: "resume", token: snapshot.token };
  const { t, i } = snapshot.t0;
  return { kind: "archive", startAt: i < UINT32_MAX ? { t, i: i + 1 } : { t: t + 1, i: 0 } };
}

function lagOf(verdict: SourceVerdict): number | null {
  if (verdict.kind === "pending") return Math.max(0, verdict.operationTime.t - verdict.firstPending.t);
  return verdict.kind === "caught-up" ? 0 : null;
}

/** Whether every change event at or before `ts` is committed and the source has reached it; null when unknown. */
function pastOf(verdict: SourceVerdict, ts: OplogTs): boolean | null {
  if (verdict.kind === "pending") return compareTs(verdict.firstPending, ts) > 0;
  return verdict.kind === "caught-up" ? compareTs(verdict.scannedTo, ts) >= 0 : null;
}

interface Poll {
  readonly snapshot: CheckpointSnapshot;
  readonly verdict: SourceVerdict;
  readonly lag: number | null;
  readonly past: boolean | null;
  /** When the poll was read, on the status clock. */
  readonly at: Date;
}

type Outcome = "met" | "timed-out" | "halted" | "reseed-required";

function conditions(args: StatusArgs): string {
  const parts: string[] = [];
  if (args.waitLagZero) parts.push("the lag is 0 s");
  if (args.waitPast !== null) parts.push(`every change event at or before ${formatTs(args.waitPast)} is committed`);
  return parts.join(" and ");
}

function reportLines(poll: Poll): string[] {
  const { snapshot, verdict, lag, at } = poll;
  const lines = [
    `status: ${snapshot.state}, writer epoch ${snapshot.writerEpoch}, start mode ${snapshot.startMode} ` +
      `(start ${formatTs(snapshot.startAt)}, T0 ${formatTs(snapshot.t0)})`,
  ];
  if (snapshot.state === "STREAMING") lines.push("halt: none");
  else {
    const reason = snapshot.reason === null ? "no reason recorded" : printableReason(snapshot.reason);
    const kind = snapshot.state === "HALTED" ? ` (kind ${snapshot.haltKind ?? "not recorded"})` : "";
    lines.push(`halt: ${snapshot.state} with ${reason}${kind}`);
  }
  if (snapshot.last === null) lines.push("checkpoint: no group committed yet");
  else {
    const age = Math.max(0, Math.floor(at.getTime() / 1000) - snapshot.last.clusterTime.t);
    lines.push(
      `checkpoint: ${formatTs(snapshot.last.clusterTime)}, ${age} s old, committed at ${snapshot.last.committedAt.toISOString()}, ` +
        `history seq ${snapshot.last.seq}`,
    );
  }
  if (verdict.kind === "pending") {
    lines.push(
      `lag: ${lag} s behind operationTime ${formatTs(verdict.operationTime)}; ` +
        `the first change event after the checkpoint is at ${formatTs(verdict.firstPending)}`,
    );
  } else if (verdict.kind === "caught-up") {
    lines.push(
      `lag: 0 s (operationTime ${formatTs(verdict.operationTime)}); no change event after the checkpoint up to ${formatTs(verdict.scannedTo)}`,
    );
  } else {
    lines.push(`lag: unknown (${safeCode(verdict.code)}); status could not read the source's position`);
  }
  lines.push(`route C stale: ${snapshot.routeCStaleSince === null ? "no" : `since ${snapshot.routeCStaleSince.toISOString()}`}`);
  const counts = snapshot.streamCounts;
  const events = counts.insert + counts.update + counts.replace + counts.delete;
  lines.push(
    `stream counts: ${events} events in ${counts.namespaces} namespaces ` +
      `(insert ${counts.insert}, update ${counts.update}, replace ${counts.replace}, delete ${counts.delete})`,
  );
  return lines;
}

function reportJson(poll: Poll, wait: { readonly args: StatusArgs; readonly outcome: Outcome } | null): string {
  const { snapshot, verdict, lag, at } = poll;
  const counts = snapshot.streamCounts;
  const report: Record<string, unknown> = {
    schema: "sync-bridge-status/v1",
    state: snapshot.state,
    reason: snapshot.reason === null ? null : printableReason(snapshot.reason),
    halt_kind: snapshot.haltKind,
    writer_epoch: count(snapshot.writerEpoch),
    start_mode: snapshot.startMode,
    start_at: snapshot.startAt,
    t0: snapshot.t0,
    checkpoint:
      snapshot.last === null
        ? { cluster_time: null, age_seconds: null, committed_at: null, history_seq: null }
        : {
            cluster_time: snapshot.last.clusterTime,
            age_seconds: Math.max(0, Math.floor(at.getTime() / 1000) - snapshot.last.clusterTime.t),
            committed_at: snapshot.last.committedAt.toISOString(),
            history_seq: count(snapshot.last.seq),
          },
    source: {
      operation_time: verdict.kind === "unknown" ? null : verdict.operationTime,
      lag_seconds: lag,
      first_pending: verdict.kind === "pending" ? verdict.firstPending : null,
      scanned_to: verdict.kind === "caught-up" ? verdict.scannedTo : null,
      code: verdict.kind === "unknown" ? safeCode(verdict.code) : null,
    },
    route_c_stale_since: snapshot.routeCStaleSince === null ? null : snapshot.routeCStaleSince.toISOString(),
    stream_counts: {
      events: count(counts.insert + counts.update + counts.replace + counts.delete),
      namespaces: count(counts.namespaces),
      insert: count(counts.insert),
      update: count(counts.update),
      replace: count(counts.replace),
      delete: count(counts.delete),
    },
  };
  if (wait !== null) {
    report.wait = {
      lag_zero: wait.args.waitLagZero,
      past: wait.args.waitPast,
      past_reached: wait.args.waitPast === null ? null : poll.past,
      timeout_seconds: wait.args.timeoutSeconds,
      outcome: wait.outcome,
    };
  }
  return JSON.stringify(report);
}

export async function runStatus(argv: readonly string[], deps: StatusDeps): Promise<number> {
  const out = (line: string) => deps.stdout.write(`sync-bridge: ${line}\n`);
  const err = (line: string) => deps.stderr.write(`sync-bridge: ${line}\n`);

  let config: StatusConfig;
  try {
    config = parseStatusConfig(argv, deps.env);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    // ConfigError messages are value-free by construction (src/config.ts).
    err(`${error.code}: ${error.message}`);
    return STATUS_EXIT.USAGE;
  }
  const args = config.status;

  let ports: StatusPorts;
  try {
    ports = await deps.connect(config);
  } catch (error) {
    err(`could not prepare the targets (${errorName(error)}); nothing was read`);
    return STATUS_EXIT.HALTED;
  }

  /** Prints the report: text lines on stdout, or one JSON object on stdout with every other line on stderr. */
  const print = (poll: Poll, outcome: Outcome | null) => {
    if (args.json) deps.stdout.write(`${reportJson(poll, outcome === null ? null : { args, outcome })}\n`);
    else for (const line of reportLines(poll)) out(line);
  };
  /** A wait's last line: on stdout in text mode when met, on stderr otherwise. */
  const ending = (line: string, met: boolean) => (met && !args.json ? out(line) : err(line));
  const timedOut = () => `timed out after ${args.timeoutSeconds} s waiting until ${conditions(args)}`;

  try {
    const waiting = args.timeoutSeconds !== null;
    const startedAt = deps.now().getTime();
    const deadline = startedAt + (args.timeoutSeconds ?? 0) * 1000;
    const pollMs = deps.pollMs ?? DEFAULT_POLL_MS;
    let lastProgressAt: number | null = null;
    let lastPoll: Poll | null = null;
    for (let reads = 1; ; reads += 1) {
      let snapshot: CheckpointSnapshot | null;
      try {
        snapshot = await ports.readCheckpoint();
      } catch (error) {
        const state = notInitialisedState(error);
        if (state !== null) {
          err(
            `not initialised for this bridge (SqlError ${state}): the store has no sync.checkpoint or misses a column ` +
              "`init` adds; run `sync-bridge init --archive-meta <path|->`",
          );
          return STATUS_EXIT.NOT_INITIALISED;
        }
        // A wait outlives a failover: only its first read must succeed.
        if (!waiting || reads === 1) {
          err(`could not read the checkpoint (${failureOf(error)}); status writes nothing`);
          return STATUS_EXIT.HALTED;
        }
        err(`could not read the checkpoint (${failureOf(error)}); retrying`);
        await deps.sleep(Math.max(0, Math.min(pollMs, deadline - deps.now().getTime())));
        if (deps.now().getTime() >= deadline) {
          // The last report that was read, since this read failed.
          if (lastPoll !== null) print(lastPoll, "timed-out");
          ending(timedOut(), false);
          return STATUS_EXIT.TIMED_OUT;
        }
        continue;
      }
      if (snapshot === null) {
        err("not initialised: run `sync-bridge init --archive-meta <path|->` first");
        return STATUS_EXIT.NOT_INITIALISED;
      }
      const verdict = await ports.probeSource(probeStart(snapshot));
      const at = deps.now();
      const poll: Poll = {
        snapshot,
        verdict,
        lag: lagOf(verdict),
        past: args.waitPast === null ? null : pastOf(verdict, args.waitPast),
        at,
      };
      if (!waiting) {
        print(poll, null);
        return STATUS_EXIT.OK;
      }
      lastPoll = poll;

      if (snapshot.state === "RESEED_REQUIRED") {
        print(poll, "reseed-required");
        err(
          `the store is RESEED_REQUIRED (${snapshot.reason === null ? "no reason recorded" : printableReason(snapshot.reason)}): ` +
            "re-seed from a fresh archive (plan §7.3), so the wait stops",
        );
        return STATUS_EXIT.RESEED_REQUIRED;
      }
      if (snapshot.state === "HALTED") {
        print(poll, "halted");
        err(
          `the store is HALTED (${snapshot.reason === null ? "no reason recorded" : printableReason(snapshot.reason)}): ` +
            "the bridge applies nothing until clear-halt, so the wait stops",
        );
        return STATUS_EXIT.HALTED;
      }
      const met = (!args.waitLagZero || poll.lag === 0) && (args.waitPast === null || poll.past === true);
      if (met) {
        print(poll, "met");
        ending(`wait met: ${conditions(args)}`, true);
        return STATUS_EXIT.OK;
      }
      const now = at.getTime();
      if (now >= deadline) {
        print(poll, "timed-out");
        ending(timedOut(), false);
        return STATUS_EXIT.TIMED_OUT;
      }
      if (lastProgressAt === null || now - lastProgressAt >= PROGRESS_EVERY_MS) {
        lastProgressAt = now;
        const lag = verdict.kind === "unknown" ? `lag unknown (${safeCode(verdict.code)})` : `lag ${poll.lag} s`;
        const past =
          args.waitPast === null ? "" : `; past ${formatTs(args.waitPast)}: ${poll.past === null ? "unknown" : poll.past ? "yes" : "no"}`;
        err(`waiting (${Math.floor((now - startedAt) / 1000)} s of ${args.timeoutSeconds} s): ${lag}${past}`);
      }
      await deps.sleep(Math.max(0, Math.min(pollMs, deadline - now)));
    }
  } finally {
    await ports.close().catch((error: unknown) => {
      err(`closing the connections failed (${errorName(error)})`);
    });
  }
}
