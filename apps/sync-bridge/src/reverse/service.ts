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
// - reverse-clear-halt (founder decision of 2026-10-04: a production reverse
//   clear needs the founder's plan digest and a ledger draft) mirrors the
//   forward clear-halt (src/main.ts): the draft is checked against the
//   ledger's rules before anything connects; the row must be HALTED with
//   exactly --reason (halt-changed otherwise); a cause-persists pre-check
//   re-plans the kept batch in a REPEATABLE READ transaction that is always
//   rolled back, then runs read-only Mongo checks (never a write; Mongo has
//   no dry-run write, so a rule reads cannot decide is printed as
//   unchecked); the plan and its digest are printed, and production clears
//   only with --confirm-plan-digest equal to the live plan's; then V3's
//   compare-and-set clears it, in a transaction that also checks the halt's
//   kind and time against the approved plan, pages halt-cleared and prints
//   the draft. There is no skip (plan §15): the kept rows drain in order on
//   the next reverse-run. Every halt kind takes this path; a lighter one for
//   transient halts is a founder question (ADR-0002, Limits V3).
//
// Output is value-free: codes, kinds, namespaces, counts and durations, never
// a document value, a doc_id, a connection string, a URL, the echo key or its
// path, or a driver message.

import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";

import { BSON, type CollationOptions, type Document, type Filter, type MongoClient } from "mongodb";

import { ConfigError, parseReverseConfig, type ReverseConfig } from "../config.ts";
import {
  formatAppliedAt,
  renderReverseClearHaltDraft,
  reverseClearHaltDraftProblems,
  type ReverseClearHaltDraftInput,
  type ReverseProbeOutcome,
} from "../ledger-draft.ts";
import { EXIT, planDigestOf, type Writer } from "../main.ts";
import type { AlertKind, AlertSink, Heartbeat } from "../ops/types.ts";
import type { SqlClient, SqlQueryable } from "../sql/client.ts";
import { createReverseConsumer, ReverseSpecError, type ReverseNamespace } from "./consumer.ts";
import { applyMirrorWritesSchema } from "./echo/ledger.ts";
import { createPathsHasher, type PathsHasher } from "./echo/paths-hash.ts";
import { createMongoReverseTarget, type ReverseTarget } from "./mongo-writer.ts";
import { ReverseError, type MongoOp } from "./project.ts";
import { createReverseRunner, type ReverseRunnerOptions } from "./runner.ts";
import { applyReverseSchema } from "./schema.ts";
import { clearReverseHalt, loadReverseState, ReverseStateError, type ReverseStateRow } from "./state.ts";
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
  /** reverse-clear-halt's read-only Mongo checks on the same client; absent for reverse-init. */
  readonly checks?: ReverseMongoChecks;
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
    if (mongo === null) return { sql, intents: intents ?? sql, target: null, close };
    const target = createMongoReverseTarget(mongo, { timeoutMS: parts.writeTimeoutMS });
    return { sql, intents: intents ?? sql, target, checks: createMongoChecks(mongo), close };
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
  /** The wall clock, for a ledger draft's applied_at; `new Date()` by default. */
  readonly now?: () => Date;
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

/** A halt's reason, printable: each part is under a CHECK of its shape in the row, and the whole is checked again here. */
function printableReason(row: ReverseStateRow): string {
  const reason = reasonOf(row);
  return /^[a-z][a-z0-9-]{0,63}(?:\.[A-Za-z0-9][A-Za-z0-9._-]{0,63})?$/.test(reason) ? reason : "reason not printable";
}

/** A halt's reason, namespace and kind, printable. */
function haltText(row: ReverseStateRow): string {
  const ns = row.haltNs !== null && NAMESPACE.test(row.haltNs) ? ` in ${row.haltNs}` : "";
  return `${printableReason(row)}${ns}, kind ${row.haltKind ?? "not recorded"}`;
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
 * `reverse-init`, `reverse-run` or `reverse-clear-halt`. Returns the exit
 * code: 0, 2 for a refused configuration or echo key (nothing connected), 4
 * for a failed connect, a failed reverse-init, or a HALTED reverse mirror
 * (marked by this run, found at start, or marked by another consumer during
 * it), 5 for a reverse schema reverse-init has not installed; for
 * reverse-clear-halt also 2 for a refusal that clears nothing and 4 for a
 * cause that persists. The README's table is the reference.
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

  const now = deps.now ?? (() => new Date());
  if (config.clearHalt !== null) {
    // A draft the ledger would refuse is refused before anything is touched,
    // because one refused after the clear is too late (as clear-halt does).
    const problems = reverseClearHaltDraftProblems(plannedDraft(config.clearHalt, now()));
    if (problems.length > 0) {
      err(`refusing reverse-clear-halt (ledger-draft): ${problems.join("; ")}; nothing was written`);
      return EXIT.USAGE;
    }
  }

  let hasher: PathsHasher | null = null;
  let namespaces: readonly ReverseNamespace[] = [];
  if (config.command !== "reverse-init") {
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
    if (config.command === "reverse-clear-halt") return await reverseClearHalt(context, config, namespaces, hasher!, now);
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

// ------------------------------------------------------- reverse-clear-halt

/** What a read-only Mongo check showed: the cause is gone, it persists, or reads cannot tell. */
export type CheckOutcome = "clear" | "persists" | "unchecked";

/**
 * reverse-clear-halt's read-only Mongo checks (createMongoChecks). None
 * writes: Mongo has no dry-run write, so each check reads what it can and
 * answers unchecked where reads cannot decide; a check's own failure to read
 * (an Unauthorized listIndexes, say) is unchecked too, never persists.
 */
export interface ReverseMongoChecks {
  /**
   * connectionStatus with its privileges: rejects when Mongo cannot be
   * reached. Resolves with the namespaces among `needs` on which the
   * authenticated user lacks one of the listed actions, or null when no user
   * is authenticated (access control off, or a URI without credentials).
   */
  missingWrites(needs: ReadonlyMap<string, readonly string[]>): Promise<readonly string[] | null>;
  /**
   * E11000: for each op's image, whether a document outside `window` holds a
   * value one of the collection's unique indexes needs. `window` holds the
   * documents of the first maxBatchSize kept rows (docKeyOf), which the
   * consumer's batch growth reaches, so a holder there may yet move; such a
   * holder makes the outcome unchecked rather than persists.
   */
  uniqueHolders(ops: readonly MongoOp[], window: ReadonlySet<string>): Promise<CheckOutcome>;
  /** BSONObjectTooLarge (10334) and an upsert image too large (17420): whether an op's image is over 16 MiB. */
  imageSizes(ops: readonly MongoOp[]): Promise<CheckOutcome>;
}

/** A document of a namespace as `${ns}\0${hex of the BSON of {_id}}`: the key of the re-plan's window. */
export const docKeyOf = (ns: string, key: unknown) => `${ns}\u0000${Buffer.from(BSON.serialize({ _id: key })).toString("hex")}`;

/** Mongo's largest document. */
const MAX_DOCUMENT_BYTES = 16 * 1024 * 1024;
/** Every value as its BSON wrapper, so an image and an _id read back keep their types (as ./project.ts reads). */
const RAW_READ = { promoteValues: false, promoteBuffers: false, promoteLongs: false, bsonRegExp: true } as const;
/** NamespaceNotFound: no collection, so no index. */
const NAMESPACE_NOT_FOUND = 26;
/** The actions each write needs: an upsert inserts or updates, a delete removes. */
const WRITE_ACTIONS: Readonly<Record<MongoOp["kind"], readonly string[]>> = {
  update: ["insert", "update"],
  replace: ["insert", "update"],
  delete: ["remove"],
};

function collectionOf(client: MongoClient, ns: string) {
  const dot = ns.indexOf(".");
  return client.db(ns.slice(0, dot)).collection(ns.slice(dot + 1));
}

/** An own, enumerable property even for a name like __proto__. */
function own(target: Document, name: string, value: unknown): void {
  Object.defineProperty(target, name, { value, enumerable: true, writable: true, configurable: true });
}

/** The document `op` would leave: a replace's document, or the stored one (or { _id }) with the update's $set and $unset applied; null for a delete. */
async function imageOf(client: MongoClient, op: MongoOp): Promise<Document | null> {
  if (op.kind === "delete") return null;
  if (op.kind === "replace") return op.document;
  const stored = await collectionOf(client, op.ns).findOne({ _id: op.key } as Filter<Document>, RAW_READ);
  const image: Document = {};
  for (const [name, value] of Object.entries(stored ?? { _id: op.key })) own(image, name, value);
  for (const [name, value] of Object.entries(op.update.$set ?? {})) own(image, name, value);
  for (const name of Object.keys(op.update.$unset ?? {})) delete image[name];
  return image;
}

/** A subdocument the walk descends into: a plain object, not a BSON value, a date or bytes. */
function isSubdocument(value: unknown): value is Document {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    !("_bsontype" in value) &&
    !(value instanceof Date) &&
    !(value instanceof Uint8Array)
  );
}

type Found = { readonly kind: "absent" } | { readonly kind: "value"; readonly value: unknown } | { readonly kind: "unreadable" };

/** The value at a dotted path. An array on the way or at the end, or a null, is unreadable: a unique index's multikey and null rules are not decided here. */
function valueAt(doc: Document, path: string): Found {
  let current: unknown = doc;
  for (const part of path.split(".")) {
    if (Array.isArray(current)) return { kind: "unreadable" };
    if (!isSubdocument(current) || !Object.hasOwn(current, part)) return { kind: "absent" };
    current = current[part];
  }
  if (Array.isArray(current) || current === null) return { kind: "unreadable" };
  return { kind: "value", value: current };
}

/**
 * The filter that finds another holder of `image`'s key under `index`, or
 * why there is none to look for: not indexed (a sparse index and every field
 * absent), or unreadable (a partial, compound-with-_id or non-ascending
 * index, an array or a null, or some fields absent).
 */
function holderFilter(index: Document, image: Document): Document | "not-indexed" | "unreadable" {
  if (index.partialFilterExpression !== undefined || typeof index.key !== "object" || index.key === null) return "unreadable";
  const fields = Object.entries(index.key as Record<string, unknown>);
  if (fields.length === 0 || fields.some(([field, direction]) => field === "_id" || (direction !== 1 && direction !== -1))) return "unreadable";
  const filter: Document = {};
  let absent = 0;
  for (const [field] of fields) {
    const found = valueAt(image, field);
    if (found.kind === "unreadable") return "unreadable";
    if (found.kind === "absent") absent += 1;
    // $eq, so a subdocument whose names start with $ is a value, not an operator.
    else own(filter, field, { $eq: found.value });
  }
  if (absent === fields.length && index.sparse === true) return "not-indexed";
  return absent > 0 ? "unreadable" : filter;
}

function errorCodeOf(error: unknown): unknown {
  return field(error, "code");
}

/** The real checks on bridge_reverse's own client: reads only. */
export function createMongoChecks(client: MongoClient): ReverseMongoChecks {
  return {
    async missingWrites(needs) {
      const status = await client.db("admin").command({ connectionStatus: 1, showPrivileges: true });
      const info = status.authInfo as { authenticatedUsers?: unknown; authenticatedUserPrivileges?: unknown } | undefined;
      if (!Array.isArray(info?.authenticatedUsers) || info.authenticatedUsers.length === 0) return null;
      const privileges = Array.isArray(info.authenticatedUserPrivileges) ? (info.authenticatedUserPrivileges as unknown[]) : [];
      const covers = (privilege: unknown, ns: string, action: string): boolean => {
        const resource = field(privilege, "resource");
        const actions = field(privilege, "actions");
        if (!Array.isArray(actions) || !actions.includes(action)) return false;
        if (field(resource, "anyResource") === true) return true;
        const db = field(resource, "db");
        const collection = field(resource, "collection");
        if (typeof db !== "string" || typeof collection !== "string") return false;
        const dot = ns.indexOf(".");
        const name = ns.slice(dot + 1);
        return (db === "" || db === ns.slice(0, dot)) && (collection === "" ? !name.startsWith("system.") : collection === name);
      };
      return [...needs].filter(([ns, actions]) => !actions.every((action) => privileges.some((p) => covers(p, ns, action)))).map(([ns]) => ns);
    },

    async uniqueHolders(ops, window) {
      let unchecked = false;
      const byNs = new Map<string, MongoOp[]>();
      for (const op of ops) if (op.kind !== "delete") byNs.set(op.ns, [...(byNs.get(op.ns) ?? []), op]);
      for (const [ns, nsOps] of byNs) {
        const collection = collectionOf(client, ns);
        let indexes: Document[];
        try {
          indexes = await collection.listIndexes().toArray();
        } catch (error) {
          if (errorCodeOf(error) !== NAMESPACE_NOT_FOUND) unchecked = true;
          continue;
        }
        const unique = indexes.filter((index) => index.unique === true && index.name !== "_id_");
        for (const op of unique.length === 0 ? [] : nsOps) {
          let image: Document | null;
          try {
            image = await imageOf(client, op);
          } catch {
            unchecked = true;
            continue;
          }
          for (const index of unique) {
            const filter = holderFilter(index, image!);
            if (filter === "not-indexed") continue;
            if (filter === "unreadable") {
              unchecked = true;
              continue;
            }
            let holders: Document[];
            try {
              holders = await collection
                .find({ ...filter, _id: { $ne: op.key } } as Filter<Document>, {
                  ...RAW_READ,
                  projection: { _id: 1 },
                  limit: 100,
                  collation: (index.collation as CollationOptions | undefined) ?? { locale: "simple" },
                })
                .toArray();
            } catch {
              unchecked = true;
              continue;
            }
            if (holders.some((holder) => !window.has(docKeyOf(ns, holder._id)))) return "persists";
            // Held inside the window only: the batch's own order may move it.
            if (holders.length > 0) unchecked = true;
          }
        }
      }
      return unchecked ? "unchecked" : "clear";
    },

    async imageSizes(ops) {
      let unchecked = false;
      for (const op of ops) {
        if (op.kind === "delete") continue;
        let size: number;
        try {
          size = BSON.calculateObjectSize((await imageOf(client, op))!);
        } catch {
          unchecked = true;
          continue;
        }
        if (size > MAX_DOCUMENT_BYTES) return "persists";
      }
      return unchecked ? "unchecked" : "clear";
    },
  };
}

/** The draft as reverse-clear-halt would print it now, before the row is read: the row's fields at placeholder values. */
function plannedDraft(args: NonNullable<ReverseConfig["clearHalt"]>, at: Date): ReverseClearHaltDraftInput {
  return {
    environment: args.environment,
    operator: args.operator,
    reason: args.reason,
    ns: null,
    haltKind: null,
    probe: "planned",
    appliedAt: formatAppliedAt(at),
    planDigest: args.confirmPlanDigest ?? null,
  };
}

/** What the rolled-back re-plan saw. */
interface Replan {
  /** The writes the kept batch would send, in the consumer's order. */
  readonly ops: readonly MongoOp[];
  /** Kept rows the batch read. */
  readonly rows: number;
  /** The documents of the first maxBatchSize kept rows (docKeyOf). */
  readonly window: ReadonlySet<string>;
}

/** Thrown to roll the re-plan's transaction back; never leaves replanHalted. */
class Rollback extends Error {
  constructor() {
    super("rollback");
    this.name = "Rollback";
  }
}

/** The re-plan's intents session: statements go nowhere, so the re-plan records no row in sync.mirror_writes. */
const DISCARD: SqlClient = {
  query: async () => ({ rows: [], rowCount: 0 }),
  transaction: (fn) => fn(DISCARD),
};

/** A SqlClient whose transaction is `tx` itself, so a module that opens one runs inside the caller's. */
const within = (tx: SqlQueryable): SqlClient => ({ query: (text, params) => tx.query(text, params), transaction: (fn) => fn(tx) });

/** The documents of the first `limit` kept rows; a doc_id a codec cannot read is left out (the re-plan refuses it in its batch). */
async function windowOf(tx: SqlQueryable, namespaces: readonly ReverseNamespace[], limit: number): Promise<Set<string>> {
  const codecs = new Map(namespaces.map((namespace) => [namespace.mirror.ns, namespace.codec]));
  const { rows } = await tx.query<{ ns: string; doc_id: string }>("SELECT ns, doc_id FROM sync.mirror_outbox ORDER BY xid, seq LIMIT $1", [limit]);
  const keys = new Set<string>();
  for (const row of rows) {
    const codec = codecs.get(row.ns);
    if (codec === undefined) continue;
    try {
      keys.add(docKeyOf(row.ns, codec.key(row.doc_id)));
    } catch {
      // Not a key this codec builds.
    }
  }
  return keys;
}

const DEFAULT_BATCH_SIZE = 100;
const DEFAULT_MAX_BATCH_SIZE = 1_000;

/**
 * Re-plans the kept batch exactly as the consumer would plan it, in one
 * REPEATABLE READ transaction that is always rolled back: it first sets the
 * row back to RUNNING (a compare-and-set on the whole halt the plan names, so
 * a changed halt is halt-changed), then runs the consumer itself with a
 * target that only records each write and an intents session that discards
 * them. Every planning refusal surfaces as its ReverseError. Nothing is
 * written: the row, the outbox and the ledger are as they were.
 */
async function replanHalted(
  ports: ReversePorts,
  namespaces: readonly ReverseNamespace[],
  hasher: PathsHasher,
  row: ReverseStateRow,
  tuning: ReverseTuning,
): Promise<Replan> {
  const batchSize = tuning.batchSize ?? DEFAULT_BATCH_SIZE;
  const maxBatchSize = tuning.maxBatchSize ?? Math.max(DEFAULT_MAX_BATCH_SIZE, batchSize);
  let replan: Replan | null = null;
  try {
    await ports.sql.transaction(async (tx) => {
      // The consumer sets the same level again, which Postgres allows once a
      // snapshot is taken only when the level does not change.
      await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
      await tx.query("SET LOCAL lock_timeout = '5s'");
      const reset = await tx.query(
        `UPDATE sync.mirror_consumer SET
           state = 'RUNNING', halt_code = NULL, halt_kind = NULL, halt_ns = NULL, halt_detail = NULL, halted_at = NULL
         WHERE id = 1 AND state = 'HALTED' AND halt_code = $1::text AND halt_detail IS NOT DISTINCT FROM $2::text
           AND halt_ns IS NOT DISTINCT FROM $3::text AND halt_kind = $4::text
           AND floor(extract(epoch FROM halted_at) * 1000)::int8 = $5::int8
         RETURNING id`,
        [row.haltCode, row.haltDetail, row.haltNs, row.haltKind, BigInt(row.haltedAt!.getTime())],
      );
      if (reset.rows.length !== 1) throw new ReverseStateError("halt-changed");
      // Before the consumer's delete, which this transaction would see.
      const window = await windowOf(tx, namespaces, maxBatchSize);
      const ops: MongoOp[] = [];
      const consumer = createReverseConsumer({
        sql: within(tx),
        target: {
          async write(op) {
            ops.push(op);
            return op.kind === "delete" ? { kind: "delete", deleted: 0 } : { kind: op.kind, matched: 0, upserted: false };
          },
        },
        namespaces,
        intents: { sql: DISCARD, hasher },
        batchSize,
        maxBatchSize: batchSize,
      });
      const counts = await consumer.consumeBatch();
      replan = { ops, rows: counts.rows, window };
      throw new Rollback();
    });
  } catch (error) {
    if (!(error instanceof Rollback)) throw error;
  }
  return replan!;
}

/**
 * The clear of the approved halt: in one transaction, the row locked and its
 * kind and time compared with the plan (which V3's compare-and-set does not
 * see), then that compare-and-set on the code, the detail and the namespace.
 * Either refusal throws ReverseStateError halt-changed.
 */
async function clearApproved(sql: SqlClient, row: ReverseStateRow, operator: string): Promise<void> {
  await sql.transaction(async (tx) => {
    await tx.query("SET LOCAL lock_timeout = '5s'");
    const { rows } = await tx.query<{ halt_kind: string | null; halted_ms: bigint | null }>(
      `SELECT halt_kind, floor(extract(epoch FROM halted_at) * 1000)::int8 AS halted_ms
       FROM sync.mirror_consumer WHERE id = 1 AND state = 'HALTED' FOR UPDATE`,
    );
    const held = rows[0];
    if (held === undefined || held.halt_kind !== row.haltKind || held.halted_ms !== BigInt(row.haltedAt!.getTime())) {
      throw new ReverseStateError("halt-changed");
    }
    await clearReverseHalt(within(tx), { reason: reasonOf(row), ns: row.haltNs, operator });
  });
}

const isHaltChanged = (error: unknown) => error instanceof ReverseStateError && error.code === "halt-changed";

/** The actions each namespace's planned writes need. */
function actionsOf(ops: readonly MongoOp[]): Map<string, readonly string[]> {
  const needs = new Map<string, Set<string>>();
  for (const op of ops) {
    const actions = needs.get(op.ns) ?? new Set<string>();
    for (const action of WRITE_ACTIONS[op.kind]) actions.add(action);
    needs.set(op.ns, actions);
  }
  return new Map([...needs].map(([ns, actions]) => [ns, [...actions].sort()]));
}

/** The Mongo rule a rejection's detail names: the check that can show it is gone. */
type RejectionRule = "unique-holders" | "image-size" | "write-privileges" | "validator" | "rule";

function rejectionRule(detail: string | null): RejectionRule {
  switch (detail) {
    case "11000":
      return "unique-holders";
    case "10334":
    case "17420":
      return "image-size";
    case "13":
      return "write-privileges";
    case "121":
      // The validator is a collection option bridge_reverse cannot list, and no read evaluates it.
      return "validator";
    default:
      return "rule";
  }
}

const PERSISTS: Readonly<Record<"unique-holders" | "image-size", string>> = {
  "unique-holders": "unique-value-held) in the read-only Mongo check: a document outside the kept rows holds a value a unique index needs",
  "image-size": "image-too-large) in the read-only Mongo check: a planned image is over 16 MiB",
};

/** The page code of a halt's reason: reverse.<reason>, or reverse.<code> when that is over the pager's code shape. */
function pageCodeOfReason(row: ReverseStateRow): string {
  const full = `reverse.${reasonOf(row)}`;
  return CODE.test(full) ? full : `reverse.${row.haltCode}`;
}

/** A re-plan refusal's page code, as the runner pages it: reverse.<code>[.<detail>]. */
function pageCodeOfError(error: ReverseError): string {
  const base = `reverse.${error.code}`;
  const full = error.detail === null ? base : `${base}.${String(error.detail)}`;
  return CODE.test(full) ? full : base;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

async function reverseClearHalt(
  context: Context,
  config: ReverseConfig,
  namespaces: readonly ReverseNamespace[],
  hasher: PathsHasher,
  now: () => Date,
): Promise<number> {
  const { deps, ports, out, err } = context;
  const args = config.clearHalt!;
  const kept = "the reverse mirror stays HALTED and nothing was cleared";
  try {
    const checks = ports.checks;
    if (checks === undefined) throw new TypeError("reverse-clear-halt needs the read-only Mongo checks");
    let row: ReverseStateRow;
    try {
      row = await loadReverseState(ports.sql);
    } catch (error) {
      if (!notInstalled(error)) throw error;
      err(`the reverse schema is not installed (${describe(error)}); run reverse-init as the schema owner; nothing was cleared`);
      return EXIT.NOT_INITIALISED;
    }
    if (row.state !== "HALTED") {
      err(`refusing reverse-clear-halt (halt-changed): the reverse mirror is RUNNING, not HALTED with ${args.reason}; nothing was cleared`);
      return EXIT.USAGE;
    }
    if (reasonOf(row) !== args.reason) {
      err(`refusing reverse-clear-halt (halt-changed): the reverse mirror is HALTED with ${printableReason(row)}, not ${args.reason}; nothing was cleared`);
      return EXIT.USAGE;
    }
    const kind = row.haltKind!;

    // 1. The rolled-back re-plan of the kept batch.
    let replan: Replan;
    try {
      replan = await replanHalted(ports, namespaces, hasher, row, deps.tuning ?? {});
    } catch (error) {
      if (isHaltChanged(error)) {
        err("refusing reverse-clear-halt (halt-changed): the halt changed during the check; nothing was cleared");
        return EXIT.USAGE;
      }
      if (!(error instanceof ReverseError)) throw error;
      err(`refusing reverse-clear-halt: cause-persists (${pageCodeOfError(error)}) in the rolled-back re-plan; ${kept}`);
      return EXIT.HALTED;
    }
    if (replan.rows === 0 && (kind === "rejection" || kind === "refusal")) {
      err(
        `refusing reverse-clear-halt: probe-no-rows; a ${kind} halt keeps the rows of its batch, and the outbox has none, ` +
          `so they were removed outside the bridge, which plan §15 allows only with a ledger entry; ${kept}`,
      );
      return EXIT.HALTED;
    }

    // 2. The read-only Mongo checks: reachability and the write privileges always, and a rejection's own rule.
    const results = ["reachable"];
    let missing: readonly string[] | null;
    try {
      missing = await checks.missingWrites(actionsOf(replan.ops));
    } catch (error) {
      err(`refusing reverse-clear-halt: cause-persists (${errorName(error)}) in the read-only Mongo check: Mongo could not be reached; ${kept}`);
      return EXIT.HALTED;
    }
    if (missing !== null && missing.length > 0) {
      err(
        `refusing reverse-clear-halt: cause-persists (write-privileges-missing) in the read-only Mongo check: ` +
          `${plural(missing.length, "namespace lacks", "namespaces lack")} insert, update or remove for the planned writes; ${kept}`,
      );
      return EXIT.HALTED;
    }
    results.push(missing === null ? "write-privileges (no authenticated user)" : "write-privileges");
    let unchecked = false;
    if (kind === "rejection") {
      const rule = rejectionRule(row.haltDetail);
      const ops = replan.ops.filter((op) => op.kind !== "delete" && (row.haltNs === null || op.ns === row.haltNs));
      if (rule === "unique-holders" || rule === "image-size") {
        let outcome: CheckOutcome;
        try {
          outcome = rule === "unique-holders" ? await checks.uniqueHolders(ops, replan.window) : await checks.imageSizes(ops);
        } catch (error) {
          err(`refusing reverse-clear-halt: cause-persists (${errorName(error)}) in the read-only Mongo check; ${kept}`);
          return EXIT.HALTED;
        }
        if (outcome === "persists") {
          err(`refusing reverse-clear-halt: cause-persists (${PERSISTS[rule]}; ${kept}`);
          return EXIT.HALTED;
        }
        unchecked = outcome === "unchecked";
        results.push(unchecked ? `${rule} unchecked` : rule);
      } else if (rule === "write-privileges") {
        // The privilege check above is this rule's check; with no authenticated user it shows nothing.
        unchecked = missing === null;
      } else {
        unchecked = true;
        results.push(`${rule} unchecked`);
      }
    }
    const probe: ReverseProbeOutcome = replan.rows === 0 ? "no-rows" : unchecked ? "planned-unchecked" : "planned";

    // 3. The plan and its digest; production clears only the plan the founder approved.
    const haltedAt = row.haltedAt!.toISOString();
    const checksText = results.join(", ");
    const planDigest = planDigestOf({
      step: "reverse-clear-halt",
      version: "1",
      environment: args.environment,
      mongo: config.mongo!.fingerprint,
      pg: config.pg.fingerprint,
      reason: args.reason,
      ns: row.haltNs,
      halt_kind: kind,
      halted_at: haltedAt,
      probe,
      checks: checksText,
    });
    const documents = new Set(replan.ops.map((op) => docKeyOf(op.ns, op.key))).size;
    out(
      `reverse-clear-halt plan on ${args.environment}: reason ${args.reason}${row.haltNs === null ? "" : ` in ${row.haltNs}`}, ` +
        `halt kind ${kind}, halted at ${haltedAt}; re-plan ${probe} (${plural(replan.rows, "kept row", "kept rows")}, ` +
        `${plural(documents, "document", "documents")}); Mongo checks: ${checksText}`,
    );
    out(`plan_digest: ${planDigest}`);
    if (args.confirmPlanDigest === undefined && args.environment === "production") {
      err(
        "refusing reverse-clear-halt (confirmation-required): resuming production writes to Mongo needs the founder's approval " +
          "(founder decision of 2026-10-04); once the founder approves this plan_digest, rerun with --confirm-plan-digest <plan_digest>; " +
          kept,
      );
      return EXIT.USAGE;
    }
    if (args.confirmPlanDigest !== undefined && args.confirmPlanDigest !== planDigest) {
      err(
        "refusing reverse-clear-halt (plan-digest-mismatch): the live plan is not the one confirmed; " +
          `read the printed plan again and get it approved; ${kept}`,
      );
      return EXIT.USAGE;
    }

    // 4. The draft with the row's values, checked before the clear.
    const draft: ReverseClearHaltDraftInput = { ...plannedDraft(args, now()), ns: row.haltNs, haltKind: kind, probe };
    const problems = reverseClearHaltDraftProblems(draft);
    if (problems.length > 0) {
      err(`refusing reverse-clear-halt (ledger-draft): ${problems.join("; ")}; nothing was cleared`);
      return EXIT.USAGE;
    }

    // 5. The clear, the page and the draft.
    try {
      await clearApproved(ports.sql, row, args.operator);
    } catch (error) {
      if (!isHaltChanged(error)) throw error;
      err("refusing reverse-clear-halt (halt-changed): the halt changed during the check; nothing was cleared");
      return EXIT.USAGE;
    }
    out(`cleared the reverse halt (${args.reason}); the reverse mirror is RUNNING, and the next reverse-run mirrors the kept outbox rows in order`);
    await context.alert("halt-cleared", pageCodeOfReason(row), row.haltNs);
    try {
      const text = renderReverseClearHaltDraft({ ...draft, appliedAt: formatAppliedAt(now()) });
      out("ledger draft (save under docs/migration/ledger/entries/, then the founder fills the approval fields and signs it):");
      deps.stdout.write(text);
    } catch {
      // The same values passed the check before the clear; the clear stands.
      err("the ledger draft could not be rendered; write the reverse-clear-halt entry by hand");
    }
    return EXIT.OK;
  } catch (error) {
    err(`reverse-clear-halt stopped (${describe(error)}); nothing was cleared`);
    return EXIT.HALTED;
  }
}
