// The reverse mirror's service (#3016; plan sections 7.5, 8.1 and 11.2,
// ADR-0002): the `reverse-init` and `reverse-run` commands. It runs as a
// command and a service of its own, beside the forward `run`, so it holds only
// its own credentials (bridge_reverse on Mongo, SYNC_BRIDGE_REVERSE_PG_URL on
// Postgres; src/config.ts) and halts on its own: a reverse halt never stops
// the forward bridge, nor a forward halt the reverse mirror.
// bin/sync-bridge.ts dispatches both commands here, before main().
//
// - reverse-init applies the reverse schema (./schema.ts: sync.ownership,
//   sync.mirror_outbox, the TRUNCATE guard, sync.mirror_consumer with V3's
//   state columns and row), the write ledger (V4a, ./echo/ledger.ts) and the
//   stray-write table (V5a, ./stray/schema.ts). Every statement is
//   idempotent, so it is safe to run again; the schema owner runs it, as the
//   forward bridge's owner applies its DDL. It installs no capture trigger:
//   installing them is a Gate 2 step.
// - reverse-run reads the state row first: HALTED stops it at once, with no
//   page (the run that marked it paged) and nothing mirrored. Otherwise it
//   builds the consumer (./consumer.ts) with the write intents (V4b) keyed by
//   the echo key file, and the runner (./runner.ts) with the ops ports, and
//   runs until a halt (exit 4; the runner marked and paged once) or SIGTERM
//   (exit 0, between batches). The Mongo client connects at start-up
//   (connectReversePorts), so a target that cannot be reached is a failed
//   start, not a client the driver has closed, whose every write would fail
//   with MongoTopologyClosedError and halt as a rejection (ADR-0002, Limits
//   V3).
// - After a successful batch, at most every 10 s, the outbox is checked on
//   Postgres's clock: the dead-man is pinged only while the state row is
//   RUNNING and the oldest outbox row is under 60 s old (plan §7.5); an
//   oldest row of 5 minutes or more pages `lag-high` with
//   reverse-lag-high (§7.5, reverse lag over 5 minutes), and of 1 hour or
//   more with reverse-outbox-age-high instead (§11.2, outbox alert over
//   1 hour), each at most once per 5 minutes. A batch that fails, or waits
//   behind another consumer, checks nothing and pings nothing, so a stalled,
//   halted or killed consumer goes silent and the dead-man pages.
//
// Output is value-free: codes, kinds, namespaces, counts and durations, never
// a document value, a doc_id, a connection string, a URL, the echo key or its
// path, or a driver message.

import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";

import type { MongoClient } from "mongodb";

import { ConfigError, parseReverseConfig, type ReverseConfig } from "../config.ts";
import { EXIT, type Writer } from "../main.ts";
import type { AlertKind, AlertSink, Heartbeat } from "../ops/types.ts";
import type { SqlClient } from "../sql/client.ts";
import { createReverseConsumer, ReverseSpecError, type ReverseNamespace } from "./consumer.ts";
import { applyMirrorWritesSchema } from "./echo/ledger.ts";
import { createPathsHasher, type PathsHasher } from "./echo/paths-hash.ts";
import { createMongoReverseTarget, type ReverseTarget } from "./mongo-writer.ts";
import { createReverseRunner, type ReverseRunnerOptions } from "./runner.ts";
import { applyReverseSchema } from "./schema.ts";
import { loadReverseState, type ReverseStateRow } from "./state.ts";
import { applyStrayWritesSchema } from "./stray/schema.ts";

/** The reverse mirror's connections. */
export interface ReversePorts {
  /** The consumer's database: its batches, the state row, the halt mark and the outbox checks. */
  readonly sql: SqlClient;
  /**
   * Where the write intents commit, each statement on its own: the same pool
   * when it has a second connection free, never the batch's own connection
   * (./consumer.ts ReverseIntents).
   */
  readonly intents: SqlClient;
  /** Mongo as bridge_reverse, connected; null for reverse-init, which never connects to Mongo. */
  readonly target: ReverseTarget | null;
  close(): Promise<void>;
}

export interface ReverseTargets {
  /** Created, not yet connected; null for reverse-init. */
  readonly mongo: MongoClient | null;
  readonly sql: SqlClient & { end(): Promise<void> };
  /**
   * The intents' session; the pool itself when absent. A one-session engine
   * (PGlite) needs a database of its own here, since the batch holds its
   * only session.
   */
  readonly intents?: SqlClient;
}

export interface ReverseConnectParts {
  /** Creates the clients without connecting them. */
  targets(config: ReverseConfig): ReverseTargets;
  /** The writer's client-side operation timeout (CSOT) for each write; under the batch's 60 s idle timeout. */
  readonly writeTimeoutMS: number;
}

/**
 * The real ports: Mongo connects here, at start-up, and a failure closes
 * every client before it is rethrown, so nothing keeps the process alive.
 * The intents share the pool, which needs a second connection free for them.
 */
export async function connectReversePorts(config: ReverseConfig, parts: ReverseConnectParts): Promise<ReversePorts> {
  const { mongo, sql, intents } = parts.targets(config);
  const close = async () => {
    await Promise.allSettled([mongo?.close(), sql.end()]);
  };
  try {
    if (mongo !== null) await mongo.connect();
    const target = mongo === null ? null : createMongoReverseTarget(mongo, { timeoutMS: parts.writeTimeoutMS });
    return { sql, intents: intents ?? sql, target, close };
  } catch (error) {
    await close();
    throw error;
  }
}

/** Resolves after `ms`, or at once when `signal` aborts; never rejects. The runner's sleep in production. */
export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    if (signal?.aborted === true) {
      resolve();
      return;
    }
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}

/** What stopOnSignals listens on: the process, in production. */
export interface SignalSource {
  once(signal: "SIGTERM" | "SIGINT", listener: () => void): unknown;
  off(signal: "SIGTERM" | "SIGINT", listener: () => void): unknown;
}

/**
 * A signal that aborts on the first SIGTERM (a Railway stop or redeploy) or
 * SIGINT, so reverse-run stops between batches; `dispose` removes both
 * listeners once the run is over.
 */
export function stopOnSignals(source: SignalSource): { readonly signal: AbortSignal; dispose(): void } {
  const controller = new AbortController();
  const abort = () => controller.abort();
  source.once("SIGTERM", abort);
  source.once("SIGINT", abort);
  return {
    signal: controller.signal,
    dispose() {
      source.off("SIGTERM", abort);
      source.off("SIGINT", abort);
    },
  };
}

export type EchoKeyErrorCode = "echo-key-unreadable" | "echo-key-mode" | "echo-key-invalid";

/** A refused echo key file. The message is the code: never the path or the key. */
export class EchoKeyError extends Error {
  // A plain field, not a parameter property, so Node's type stripping can run
  // this file directly.
  readonly code: EchoKeyErrorCode;

  constructor(code: EchoKeyErrorCode) {
    super(code);
    this.name = "EchoKeyError";
    this.code = code;
  }
}

/** At least the 32 bytes the paths hasher requires (./echo/paths-hash.ts MIN_KEY_BYTES). */
const MIN_KEY_HEX = 64;
const HEX = /^[0-9a-fA-F]+$/;

/**
 * The echo key from its file: a regular file of mode 0600, opened without
 * following a link, holding an even number of hex characters, at least 64
 * (surrounding whitespace ignored), as apps/migration-compare reads its
 * HMAC key. The key's custody is founder item 3016-FD-KEYS: nothing here
 * generates, copies or stores one.
 */
export function readEchoKeyFile(path: string): Uint8Array {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch {
    throw new EchoKeyError("echo-key-unreadable");
  }
  let text: string;
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new EchoKeyError("echo-key-unreadable");
    if ((stat.mode & 0o777) !== 0o600) throw new EchoKeyError("echo-key-mode");
    text = readFileSync(fd, "utf8").trim();
  } finally {
    closeSync(fd);
  }
  if (text.length < MIN_KEY_HEX || text.length % 2 !== 0 || !HEX.test(text)) throw new EchoKeyError("echo-key-invalid");
  return Uint8Array.from(Buffer.from(text, "hex"));
}

/** Test and tuning seams; every default is the production value. */
export interface ReverseTuning {
  /** Outbox rows per batch (the consumer's default, 100). */
  readonly batchSize?: number;
  readonly maxBatchSize?: number;
  /** The runner's sleep after an empty batch and while busy (1 s). */
  readonly idleMs?: number;
  readonly retry?: ReverseRunnerOptions["retry"];
  /** The shortest time between two outbox checks (10 s). */
  readonly checkMs?: number;
}

export interface ReverseDeps {
  /**
   * Read for SYNC_BRIDGE_REVERSE_MONGO_URI, SYNC_BRIDGE_REVERSE_PG_URL,
   * SYNC_BRIDGE_ECHO_KEY_FILE and NODE_TLS_REJECT_UNAUTHORIZED only. Pass
   * the real process environment.
   */
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly stdout: Writer;
  readonly stderr: Writer;
  /** Milliseconds on a clock that only moves forward: the transient budget, the check interval and the page intervals. */
  clock(): number;
  /** Waits `ms`; resolves early, and never rejects, when `signal` aborts. */
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
  /** In [0, 1); the runner's jitter. Math.random by default. */
  readonly random?: () => number;
  /** Reads the echo key file (readEchoKeyFile); throws EchoKeyError. */
  readEchoKey(path: string): Uint8Array;
  /** The mirrored namespaces: each one's capture spec, paths and codec. */
  namespaces(): readonly ReverseNamespace[];
  connect(config: ReverseConfig): Promise<ReversePorts>;
  /** Pages; absent, alerts are only printed to stderr. */
  readonly alerts?: AlertSink;
  /** The reverse mirror's own dead-man (SYNC_BRIDGE_REVERSE_DEADMAN_URL); absent, nothing is pinged. */
  readonly heartbeat?: Heartbeat;
  /** Aborted on SIGTERM: reverse-run stops between batches and exits 0. */
  readonly signal?: AbortSignal;
  readonly tuning?: ReverseTuning;
}

const ERROR_NAME = /^[A-Za-z][A-Za-z0-9]{0,63}$/;
/** The pager's code shape. */
const CODE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const NAMESPACE = /^[A-Za-z0-9_-]{1,63}\.[A-Za-z0-9_.-]{1,200}$/;
const SQLSTATE = /^[0-9A-Z]{5}$/;
const TRANSPORT = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/;
/** SQLSTATEs of a reverse schema that is missing a table or a column: reverse-init has not run. */
const NOT_INSTALLED_STATES: ReadonlySet<string> = new Set(["42P01", "42703"]);
const DEFAULT_CHECK_MS = 10_000;
/** Plan §7.5: the dead-man is pinged only while the oldest outbox row is younger than this. */
const DEADMAN_OUTBOX_MS = 60_000;
/** Plan §7.5: reverse lag over 5 minutes pages. */
const REVERSE_LAG_MS = 5 * 60_000;
/** Plan §11.2: an outbox row older than 1 hour pages. */
const OUTBOX_AGE_MS = 60 * 60_000;
/** At most one page per code per this long, and one stdout outbox line. */
const PAGE_INTERVAL_MS = 5 * 60_000;
export const REVERSE_LAG_CODE = "reverse-lag-high";
export const OUTBOX_AGE_CODE = "reverse-outbox-age-high";

function field(error: unknown, name: string): unknown {
  return typeof error === "object" && error !== null ? (error as Record<string, unknown>)[name] : undefined;
}

function errorName(error: unknown): string {
  const name = field(error, "name");
  return typeof name === "string" && ERROR_NAME.test(name) ? name : "a non-Error value";
}

/** The error's class and, for a SqlError, its SQLSTATE or transport code; for a coded error, its code. Never a message. */
function describe(error: unknown): string {
  const name = errorName(error);
  const state = field(error, "sqlState");
  if (typeof state === "string" && SQLSTATE.test(state)) return `${name} ${state}`;
  const transport = field(error, "transport");
  if (typeof transport === "string" && transport.length <= 64 && TRANSPORT.test(transport)) return `${name} ${transport}`;
  const code = field(error, "code");
  if (name !== "SqlError" && typeof code === "string" && /^[a-z][a-z0-9-]{0,63}$/.test(code)) return `${name} ${code}`;
  return name;
}

function notInstalled(error: unknown): boolean {
  if (field(error, "name") === "ReverseStateError" && field(error, "code") === "not-installed") return true;
  const state = field(error, "sqlState");
  return typeof state === "string" && NOT_INSTALLED_STATES.has(state);
}

/** A halt's reason as reverse-clear-halt takes it: `<code>` or `<code>.<detail>`. */
function reasonOf(row: Pick<ReverseStateRow, "haltCode" | "haltDetail">): string {
  return row.haltDetail === null ? String(row.haltCode) : `${row.haltCode}.${row.haltDetail}`;
}

/** A halt's reason and namespace, printable: every part is under a CHECK of its shape in the row, and checked again here. */
function haltText(row: ReverseStateRow): string {
  const reason = reasonOf(row);
  const shown = CODE.test(reason) || /^[a-z][a-z0-9-]{0,63}\.[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(reason) ? reason : "reason not printable";
  const ns = row.haltNs !== null && NAMESPACE.test(row.haltNs) ? ` in ${row.haltNs}` : "";
  return `${shown}${ns}, kind ${row.haltKind ?? "not recorded"}`;
}

const databaseOf = (ns: string) => ns.slice(0, ns.indexOf("."));

interface Context {
  readonly deps: ReverseDeps;
  readonly ports: ReversePorts;
  out(line: string): void;
  err(line: string): void;
  /** Prints the alert to stderr and sends it to the sink, if any. Never throws or rejects. */
  alert(kind: AlertKind, code: string, ns: string | null, note?: string): Promise<void>;
}

/**
 * `reverse-init` or `reverse-run`. Returns the exit code: 0, 2 for a refused
 * configuration or echo key (nothing connected), 4 for a failed connect, a
 * failed reverse-init, or a HALTED reverse mirror (marked by this run, found
 * at start, or marked by another consumer during it), 5 for a reverse schema
 * reverse-init has not installed. The README's table is the reference.
 */
export async function runReverse(argv: readonly string[], deps: ReverseDeps): Promise<number> {
  const out = (line: string) => deps.stdout.write(`sync-bridge: ${line}\n`);
  const err = (line: string) => deps.stderr.write(`sync-bridge: ${line}\n`);

  let config: ReverseConfig;
  try {
    config = parseReverseConfig(argv, deps.env);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    // ConfigError messages are value-free by construction (src/config.ts).
    err(`${error.code}: ${error.message}`);
    return EXIT.USAGE;
  }

  let hasher: PathsHasher | null = null;
  let namespaces: readonly ReverseNamespace[] = [];
  if (config.command === "reverse-run") {
    try {
      hasher = createPathsHasher(deps.readEchoKey(config.echoKeyFile!));
    } catch (error) {
      const code = error instanceof EchoKeyError ? error.code : "echo-key-invalid";
      err(
        `refusing ${config.command} (${code}): SYNC_BRIDGE_ECHO_KEY_FILE must name a regular file of mode 0600, not a link, ` +
          "holding at least 64 hex characters; nothing was connected",
      );
      return EXIT.USAGE;
    }
    namespaces = deps.namespaces();
    const database = config.mongo!.database;
    const outside = namespaces.filter((namespace) => databaseOf(namespace.mirror.ns) !== database).length;
    if (outside > 0) {
      err(
        `refusing ${config.command} (ns-outside-database): ${outside} configured namespace${outside === 1 ? " is" : "s are"} not in the ` +
          "database SYNC_BRIDGE_REVERSE_MONGO_URI names; nothing was connected",
      );
      return EXIT.USAGE;
    }
  }

  let ports: ReversePorts;
  try {
    ports = await deps.connect(config);
  } catch (error) {
    err(`could not connect or prepare the targets (${errorName(error)}); nothing was read or written`);
    return EXIT.HALTED;
  }

  const alert = async (kind: AlertKind, code: string, ns: string | null, note?: string) => {
    const printed = CODE.test(code) ? code : "unexpected-error";
    const where = ns !== null && NAMESPACE.test(ns) ? ns : null;
    err(`alert ${kind} (${printed})${where === null ? "" : ` in ${where}`}${note === undefined ? "" : `; ${note}`}`);
    if (deps.alerts === undefined) return;
    try {
      await deps.alerts.send({ kind, code: printed, ns: where });
    } catch (error) {
      err(`the alert sink failed (${errorName(error)})`);
    }
  };
  const context: Context = { deps, ports, out, err, alert };
  try {
    if (config.command === "reverse-init") return await reverseInit(context);
    return await reverseRun(context, namespaces, hasher!);
  } finally {
    stopHeartbeat(context);
    await ports.close().catch((error: unknown) => {
      err(`closing the connections failed (${errorName(error)})`);
    });
  }
}

function stopHeartbeat({ deps, err }: Context): void {
  try {
    deps.heartbeat?.stop();
  } catch (error) {
    err(`stopping the heartbeat failed (${errorName(error)})`);
  }
}

async function reverseInit({ ports, out, err }: Context): Promise<number> {
  try {
    await applyReverseSchema(ports.sql);
    await applyMirrorWritesSchema(ports.sql);
    await applyStrayWritesSchema(ports.sql);
    const state = await loadReverseState(ports.sql);
    out(
      "reverse schema ready: sync.ownership, sync.mirror_outbox, sync.mirror_consumer, sync.mirror_writes and sync.stray_writes; " +
        `the reverse mirror is ${state.state === "HALTED" ? `HALTED (${haltText(state)})` : "RUNNING"}; no capture trigger was installed`,
    );
    return EXIT.OK;
  } catch (error) {
    // Each part is its own transaction, so a failure can leave the later
    // ones missing; every statement is idempotent, so a rerun completes it.
    err(`reverse-init failed (${describe(error)}); run it again as the schema owner, which owns sync and may create in it`);
    return EXIT.HALTED;
  }
}

/** One reading of the outbox and the state row, on Postgres's clock. */
interface OutboxReading {
  readonly state: string | null;
  readonly rows: bigint;
  /** The oldest row's age, at least 0; null when the outbox is empty. */
  readonly oldestMs: number | null;
}

/**
 * The outbox's size and its oldest row's age, and the state row, in one
 * statement under a 5 s statement_timeout. Reads only: neither table's
 * locks block it (a batch holds sync.mirror_consumer in EXCLUSIVE mode,
 * which lets reads through).
 */
async function readOutbox(sql: SqlClient): Promise<OutboxReading> {
  return sql.transaction(async (tx) => {
    await tx.query("SET LOCAL statement_timeout = 5000");
    const { rows } = await tx.query<{ state: string | null; rows: bigint; oldest_ms: bigint | null }>(
      `SELECT (SELECT c.state FROM sync.mirror_consumer AS c WHERE c.id = 1) AS state,
         count(*)::int8 AS rows,
         floor(extract(epoch FROM (statement_timestamp() - min(o.enqueued_at))) * 1000)::int8 AS oldest_ms
       FROM sync.mirror_outbox AS o`,
    );
    const row = rows[0]!;
    return { state: row.state, rows: row.rows, oldestMs: row.oldest_ms === null ? null : Math.max(0, Number(row.oldest_ms)) };
  });
}

/** Seconds, whole, for an age line. */
const seconds = (ms: number) => `${Math.floor(ms / 1000)} s`;

/**
 * The checks after a successful batch: at most one per `checkMs`. Pings the
 * dead-man while the state row is RUNNING and the outbox is empty or its
 * oldest row is under 60 s old; pages reverse lag and outbox age without
 * waiting for the page, so a slow pager never delays the next batch.
 */
function outboxMonitor(context: Context, checkMs: number): { after(): Promise<void> } {
  const { deps, ports, out, err } = context;
  let lastCheck: number | null = null;
  let lastLine: number | null = null;
  const lastPage = new Map<string, number>();

  const page = (code: string, at: number, note: string) => {
    const last = lastPage.get(code);
    if (last !== undefined && at - last < PAGE_INTERVAL_MS) return;
    lastPage.set(code, at);
    // alert() catches the sink's failures; this catch covers a stderr that throws.
    context.alert("lag-high", code, null, note).catch(() => undefined);
  };

  return {
    async after() {
      const at = deps.clock();
      if (lastCheck !== null && at - lastCheck < checkMs) return;
      lastCheck = at;
      let reading: OutboxReading;
      try {
        reading = await readOutbox(ports.sql);
      } catch (error) {
        err(`the outbox check failed (${describe(error)}); the dead-man is not pinged until a check succeeds`);
        return;
      }
      const { state, rows, oldestMs } = reading;
      if (state === "RUNNING" && (oldestMs === null || oldestMs < DEADMAN_OUTBOX_MS)) {
        try {
          deps.heartbeat?.beat();
        } catch (error) {
          // The dead-man notices a missing ping; a failed ping must not halt the mirror.
          err(`the heartbeat failed (${errorName(error)})`);
        }
      }
      const note = `${rows} outbox row${rows === 1n ? "" : "s"}, the oldest ${oldestMs === null ? "none" : `${seconds(oldestMs)} old`}`;
      if (oldestMs !== null && oldestMs >= OUTBOX_AGE_MS) page(OUTBOX_AGE_CODE, at, note);
      else if (oldestMs !== null && oldestMs >= REVERSE_LAG_MS) page(REVERSE_LAG_CODE, at, note);
      if (lastLine === null || at - lastLine >= PAGE_INTERVAL_MS) {
        lastLine = at;
        out(`reverse outbox: ${note}`);
      }
    },
  };
}

async function reverseRun(context: Context, namespaces: readonly ReverseNamespace[], hasher: PathsHasher): Promise<number> {
  const { deps, ports, out, err } = context;
  const tuning = deps.tuning ?? {};
  let state: ReverseStateRow;
  try {
    state = await loadReverseState(ports.sql);
  } catch (error) {
    if (notInstalled(error)) {
      err(`the reverse schema is not installed (${describe(error)}); run reverse-init as the schema owner; nothing was mirrored`);
      return EXIT.NOT_INITIALISED;
    }
    err(`could not read the reverse state (${describe(error)}); nothing was mirrored`);
    return EXIT.HALTED;
  }
  if (state.state === "HALTED") {
    err(`the reverse mirror is HALTED (${haltText(state)}); fix the cause, then run reverse-clear-halt; nothing was mirrored or paged`);
    return EXIT.HALTED;
  }

  const target = ports.target!;
  let runner;
  const done = { batches: 0, rows: 0 };
  try {
    const consumer = createReverseConsumer({
      sql: ports.sql,
      target,
      namespaces,
      intents: { sql: ports.intents, hasher },
      ...(tuning.batchSize === undefined ? {} : { batchSize: tuning.batchSize }),
      ...(tuning.maxBatchSize === undefined ? {} : { maxBatchSize: tuning.maxBatchSize }),
    });
    const monitor = outboxMonitor(context, tuning.checkMs ?? DEFAULT_CHECK_MS);
    runner = createReverseRunner({
      consumer: {
        async consumeBatch() {
          const counts = await consumer.consumeBatch();
          done.batches += 1;
          done.rows += counts.rows;
          await monitor.after();
          return counts;
        },
      },
      sql: ports.sql,
      alerts: { send: (alert) => context.alert(alert.kind, alert.code, alert.ns) },
      ...(deps.heartbeat === undefined ? {} : { heartbeat: deps.heartbeat }),
      report: err,
      sleep: (ms, signal) => deps.sleep(ms, signal),
      now: () => deps.clock(),
      ...(deps.random === undefined ? {} : { random: deps.random }),
      ...(tuning.idleMs === undefined ? {} : { idleMs: tuning.idleMs }),
      ...(tuning.retry === undefined ? {} : { retry: tuning.retry }),
    });
  } catch (error) {
    if (!(error instanceof ReverseSpecError)) throw error;
    // The code names the rule; the detail, a namespace and a group, is left out.
    err(`refusing reverse-run (${error.code}): a namespace spec or a setting is not one the consumer accepts; nothing was mirrored`);
    return EXIT.USAGE;
  }

  out(`reverse mirror running: ${namespaces.length} namespace${namespaces.length === 1 ? "" : "s"} configured`);
  const step = await runner.run(deps.signal ?? new AbortController().signal);
  const summary = `after ${done.batches} batch${done.batches === 1 ? "" : "es"}; ${done.rows} outbox row${done.rows === 1 ? "" : "s"} mirrored`;
  if (step.kind === "aborted") {
    stopHeartbeat(context);
    out(`stopped on request ${summary}; the next reverse-run continues from the outbox`);
    return EXIT.OK;
  }
  // The runner has stopped the heartbeat and printed the halt; a halt it
  // marked was paged once, and one found during the run was paged by its marker.
  err(`stopped ${summary}: the reverse mirror is HALTED; fix the cause, then run reverse-clear-halt`);
  return EXIT.HALTED;
}
