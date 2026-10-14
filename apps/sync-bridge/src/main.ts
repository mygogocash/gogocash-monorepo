/**
 * sync-bridge: `init` records the stream bounds from the seeding archive;
 * `run` takes the single-writer lock (claiming a writer epoch), resumes from
 * the stored token (or starts at the archive start), checks the source before
 * opening the stream, then applies each closed group in stream order through
 * one applier (plan §6.1, §7 and §7.1; the lock and the fences: #3020,
 * #3012). A lost lock, or a group a fence refuses, is not an exit: `run`
 * stops applying, takes the lock again in the same process and resumes from
 * the stored checkpoint;
 * `clear-halt` returns a HALTED store to STREAMING once a read-only check
 * and a rolled-back probe show the cause is gone (plan §7 errors, §7.3), and,
 * on production, only with the plan digest the founder approved.
 *
 * While it applies, `run` pings the dead-man only when caught up to Mongo's
 * operationTime, pages `lag-high` on the apply-lag p99 and prints a lag line
 * every 5 minutes (plan §7.5; src/ops/lag.ts). While it is caught up within a
 * cluster second, on evidence at most a second old, it also writes the
 * caught-up heartbeat at most once a second (W1 S4a): sync.checkpoint
 * attests, on the database clock, that this writer is caught up, which the
 * admin API's freshness gate ages. Every 5 minutes it also checks
 * every namespace's image option and the oplog and image windows at the
 * stored resume point, off the apply path, paging `images-missing` and
 * `margin-low` (plan §7; src/ops/checks.ts). A resume from a stored token
 * passes the stored resume point to the pre-open check, as clear-halt does,
 * so a resume point the windows no longer cover is a re-seed before the
 * stream opens.
 *
 * Everything the run touches is injected through `Deps`, and the ports are
 * declared here structurally, so the capture, state, apply and ops modules
 * can be built and tested apart. The real ports are composed only in
 * bin/sync-bridge.ts.
 *
 * Output is value-free by construction: codes, namespaces, counts, operator
 * names and the archive timestamps. Never a document value, a connection
 * string, an archive key, a paging or dead-man URL, a register path, a canary
 * plan path, an HMAC key, or an error message, which can quote a document
 * value (E11000 does).
 */
import { createHash } from "node:crypto";

import type { OplogTs } from "../../../packages/data-model/src/archive/oplog.ts";
import { DispositionInputError } from "./apply/disposition-input.ts";
import { CanaryWithholdError } from "./canary/withhold.ts";
import {
  ConfigError,
  parseArchiveMeta,
  parseConfig,
  type ArchiveBounds,
  type BridgeConfig,
  type ClearHaltArgs,
  type StartMode,
} from "./config.ts";
import { clearHaltDraftProblems, formatAppliedAt, renderClearHaltDraft, type ClearHaltDraftInput } from "./ledger-draft.ts";
import { OwnershipConfigError, OwnershipNotReady } from "./reverse/stray/forward-sink.ts";
import { SourceChecks, type CheckReads, type WindowResult } from "./ops/checks.ts";
import { CAUGHT_UP_LIMITS, LagMonitor, lagHighNote, lagReportLine } from "./ops/lag.ts";
import type { HaltKind, WriterFence } from "./state/store.ts";
import {
  EPOCH_FENCED,
  fatalTransport,
  FENCED,
  WriterLockError,
  type FatalTransport,
  type LockWaitCause,
} from "./state/writer-lock.ts";

export const EXIT = {
  OK: 0,
  /** Usage, configuration or archive-meta refusal, or init on an initialised store. Nothing was written. */
  USAGE: 2,
  /** The store is (or was just marked) RESEED_REQUIRED. */
  RESEED_REQUIRED: 3,
  /**
   * The store is (or was just marked) HALTED, or the run could not connect;
   * for clear-halt, the cause persists and the store stays HALTED.
   */
  HALTED: 4,
  /**
   * `run` or `clear-halt` before `init`; for `run`, also a store whose schema
   * has no sync.checkpoint or no writer_epoch column (init adds it).
   */
  NOT_INITIALISED: 5,
  /**
   * `run` cannot be the single writer, and no wait fixes it: the writer lock
   * was granted but its claim does not show the lock or the owner marker on
   * the bridge's own session (writer-lock-unconfirmed: a connection pooler),
   * or a HALTED or RESEED_REQUIRED mark was refused by the writer epoch after
   * the dead-man had been stopped for it. It marked and paged nothing. A lost
   * lock or a fenced group is not this exit: run takes the lock again.
   */
  NOT_WRITER: 6,
} as const;

export type StreamStart =
  | { readonly kind: "resume"; readonly token: Uint8Array }
  | { readonly kind: "archive"; readonly startAt: OplogTs };

export type PreOpenResult =
  /** marginLow: the resume point is inside both windows but under the 24 h margin. */
  | { readonly ok: true; readonly marginLow?: boolean }
  /** missing: with CONTRACTED_COLLECTION_MISSING, how many contracted collections the source lacks (a count, never a name). */
  | { readonly ok: false; readonly code: string; readonly reseed: boolean; readonly missing?: number };

/** What the clear-halt probe showed: whether it applied (and rolled back) a group, or why it failed. */
export type ProbeResult =
  | { readonly ok: true; readonly applied: boolean }
  | { readonly ok: false; readonly code: string; readonly reseed: boolean };

export type AlertKind =
  | "halt"
  | "reseed-required"
  | "route-c-stale"
  | "image-rebuilt"
  | "halt-cleared"
  | "margin-low"
  | "lag-high"
  | "images-missing"
  | "collection-created"
  | "index-drift"
  | "reverse.stray-write"
  | "reverse.lost-write";

/** A page, value-free: a kind, a code and a namespace or null. */
export interface Alert {
  readonly kind: AlertKind;
  readonly code: string;
  readonly ns: string | null;
}

/** Delivers alerts (src/ops). Never rejects; main() guards it anyway. */
export interface AlertSink {
  send(alert: Alert): Promise<void>;
}

/** The dead-man (src/ops): beat() when healthy, stop() for good on any halt. */
export interface Heartbeat {
  beat(): void;
  stop(): void;
}

export interface CheckpointState {
  readonly state: "STREAMING" | "HALTED" | "RESEED_REQUIRED";
  /** The code the state was marked with, or null. */
  readonly reason: string | null;
  /** The last committed resume token, or null before the first commit. */
  readonly token: Uint8Array | null;
  readonly startAt: OplogTs;
  readonly t0: OplogTs;
}

export interface ControlState {
  readonly startMode: StartMode;
  readonly haltKind: HaltKind | null;
  /** The clusterTime of the last committed group, or null before the first. */
  readonly resumeAt: OplogTs | null;
  readonly routeCStaleSince: Date | null;
}

export interface CheckpointStore {
  init(bounds: { startAt: OplogTs; t0: OplogTs; mode?: StartMode }): Promise<void>;
  /** Null when the store has never been initialised. */
  load(): Promise<CheckpointState | null>;
  loadControl(): Promise<ControlState | null>;
  /** Also sets the Route C stale mark. With a fence, refused (StoreError writer-epoch-fenced) unless the epoch is current. */
  markReseedRequired(code: string, fence?: WriterFence): Promise<void>;
  /** With a fence, refused (StoreError writer-epoch-fenced) unless the epoch is current. */
  markHalted(code: string, kind?: HaltKind, fence?: WriterFence): Promise<void>;
  /** Compare-and-set from HALTED with `reason`; throws a StoreError coded halt-changed otherwise. */
  clearHalt(clear: { reason: string; operator: string }): Promise<void>;
  /**
   * The caught-up heartbeat (W1 S4a; src/state/store.ts): stamps the database
   * clock and `through` on the checkpoint. True when it wrote; false when the
   * row is not STREAMING, another epoch holds the lock or the mark would
   * move back. `run` only, under its fence. Optional, so a port without it
   * writes none (the admin gate then stays closed).
   */
  markCaughtUp?(through: OplogTs, fence: WriterFence): Promise<boolean>;
  /**
   * Clears the heartbeat this writer just stamped at `through` (security
   * review L1): used when its write finished after its evidence went stale.
   * True when it cleared. Optional, like markCaughtUp.
   */
  clearCaughtUp?(through: OplogTs, fence: WriterFence): Promise<boolean>;
}

/**
 * The single-writer lock (src/state/writer-lock.ts). Only `run` takes it,
 * before it reads the checkpoint, and again after losing it.
 */
export interface WriterLockPort {
  /**
   * Resolves with the writer epoch this acquisition claimed (null when there
   * is no checkpoint row) once this process holds the lock. Waits with
   * backoff while another session holds it and while its session cannot be
   * opened or fails; `onWait` hears each such attempt, the next wait, why,
   * and a failed session's transport code (ECONNREFUSED; null when there is
   * none). Rejects only for what no wait fixes. Runs again after the lock is
   * lost.
   */
  acquire(
    onWait: (attempt: number, nextInMs: number, cause: LockWaitCause, transport: string | null) => void,
  ): Promise<bigint | null>;
  /** False once the lock is known lost. */
  readonly held: boolean;
  /** One confirmation on the lock's own session; rejects unless it still holds the lock. */
  confirm(): Promise<void>;
}

/**
 * The reads behind the 5-minute source checks (src/ops/checks.ts,
 * src/capture/preopen.ts). Read-only. `maxTimeMS` is each read's server-side
 * time limit, the check's timeout, so the server ends a read the check gave
 * up on.
 */
export interface SourceCheckPort {
  /** The `db.coll` namespaces of the application database whose changeStreamPreAndPostImages is not enabled. */
  imagesMissing(options: { readonly maxTimeMS: number }): Promise<readonly string[]>;
  /**
   * The oplog and image windows at `at`, with the margin left on each: the
   * resume rules at a stored resume point, or with `archive` the archive
   * rules at an archive start no group has committed past.
   */
  window(at: OplogTs, options: { readonly archive: boolean; readonly maxTimeMS: number }): Promise<WindowResult>;
}

export interface Ports<Batch, Group> {
  readonly store: CheckpointStore;
  preOpen(start: StreamStart, options?: { readonly resumeAt?: OplogTs | null }): Promise<PreOpenResult>;
  /**
   * The lag gate (plan §7.5) reads each batch's `operationTime` and
   * `resumeClusterTime` and each group's `maxClusterTime` as {t, i} when they
   * are there (src/capture/stream.ts and grouper.ts set them); a batch or
   * group without them reads as unknown, which keeps the dead-man silent.
   */
  stream(start: StreamStart): AsyncIterable<Batch>;
  /**
   * Returns the groups each batch closes; an open group waits for later
   * batches. `open` is false when no group or split event is pending.
   */
  grouper(t0: OplogTs): { push(batch: Batch): readonly Group[]; readonly open?: boolean };
  readonly applier: {
    apply(group: Group): Promise<unknown>;
    /**
     * Arms the single-writer fences at the checkpoint the run resumed from
     * and the epoch its lock claimed: each group then commits only while that
     * epoch is current (writer-epoch-fenced otherwise) and on top of the
     * checkpoint this process last saw (checkpoint-fenced otherwise;
     * src/apply/applier.ts).
     */
    resumeFrom(token: Uint8Array | null, epoch: bigint): void;
  };
  readonly writerLock: WriterLockPort;
  /**
   * clear-halt only: opens the stream at `start`, applies the first closed
   * group above `t0` in a transaction that is always rolled back, and aborts
   * the stream. Writes nothing.
   */
  probe(start: StreamStart, t0: OplogTs): Promise<ProbeResult>;
  /** `run` only: the 5-minute source checks' reads; absent, no check runs. */
  readonly checks?: SourceCheckPort;
  /**
   * After a group commits, when ownership is configured: pages stray rows
   * the group recorded. A throw must not drop the next group. Absent when
   * ownership is not configured.
   */
  pageStrays?(): Promise<void>;
  close(): Promise<void>;
}

export interface Writer {
  write(chunk: string): unknown;
}

export interface Deps<Batch, Group> {
  /**
   * Read for SYNC_BRIDGE_MONGO_URI, SYNC_BRIDGE_PG_URL and
   * NODE_TLS_REJECT_UNAUTHORIZED only. Pass the real process environment: a
   * filtered copy would skip the PG_TLS_VERIFY_DISABLED check.
   */
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly stdout: Writer;
  readonly stderr: Writer;
  readFile(path: string): Promise<string>;
  now(): Date;
  connect(config: BridgeConfig): Promise<Ports<Batch, Group>>;
  /** Pages; absent, alerts are only printed to stderr. */
  readonly alerts?: AlertSink;
  /** The dead-man; absent, nothing is pinged. */
  readonly heartbeat?: Heartbeat;
}

/** A code is printed and stored only in this shape; anything else could carry a value. */
const CODE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const NAMESPACE = /^[A-Za-z0-9_-]{1,63}\.[A-Za-z0-9_.-]{1,200}$/;
const ERROR_NAME = /^[A-Za-z][A-Za-z0-9]{0,63}$/;
const ERRNO = /^E[A-Z0-9]{1,31}$/;
const UNEXPECTED = "unexpected-error";
/** Error classes whose string `code` is a bridge halt code. */
const CODED_ERRORS = new Set(["HaltError", "CaptureError"]);
/**
 * The server codeNames that mean the stored resume point is lost or unusable
 * (plan §7.3 triggers). Resuming can never succeed, so the store is marked
 * RESEED_REQUIRED rather than HALTED: clearing a halt would only halt again.
 */
const RESEED_CODE_NAMES = new Set(["ChangeStreamHistoryLost", "InvalidResumeToken", "ChangeStreamFatalError"]);

function field(error: unknown, name: string): unknown {
  return typeof error === "object" && error !== null ? (error as Record<string, unknown>)[name] : undefined;
}

/**
 * The driver's transient failures: the server could not be reached or did
 * not answer in time. They carry no server codeName and no value-free code
 * of their own, so they are stored as `network-error` with kind `server`:
 * clear-halt's probe then only has to open the stream, which is exactly what
 * shows the network is back.
 */
const TRANSIENT_ERRORS = new Set(["MongoNetworkError", "MongoNetworkTimeoutError", "MongoServerSelectionError"]);
const NETWORK_ERROR = "network-error";

/** The halt kind of each coded error class; any other value is unexpected. */
const KIND_OF_ERROR: Readonly<Record<string, HaltKind>> = {
  HaltError: "apply",
  CaptureError: "capture",
  MongoServerError: "server",
  MongoNetworkError: "server",
  MongoNetworkTimeoutError: "server",
  MongoServerSelectionError: "server",
};

export interface ErrorClass {
  /** The code to store and print; never derived from a message. */
  readonly code: string;
  readonly kind: HaltKind;
  /** A server error that only a re-seed recovers from (plan §7.3 triggers). */
  readonly reseed: boolean;
}

/**
 * How a thrown value stops the bridge: its value-free code, its halt kind,
 * and whether only a re-seed recovers from it. Read from `name`, `code` and
 * `codeName` only, never from a message. Shared with the clear-halt probe in
 * src/connect.ts, so both classify the same failure the same way.
 */
export function classifyError(error: unknown): ErrorClass {
  const name = field(error, "name");
  const kind = (typeof name === "string" && Object.hasOwn(KIND_OF_ERROR, name) ? KIND_OF_ERROR[name] : undefined) ?? "unexpected";
  const code = field(error, "code");
  if (typeof name === "string" && CODED_ERRORS.has(name) && typeof code === "string") {
    return { code: CODE.test(code) ? code : UNEXPECTED, kind, reseed: false };
  }
  const codeName = field(error, "codeName");
  if (name === "MongoServerError" && typeof codeName === "string" && CODE.test(codeName)) {
    return { code: codeName, kind, reseed: RESEED_CODE_NAMES.has(codeName) };
  }
  if (typeof name === "string" && TRANSIENT_ERRORS.has(name)) return { code: NETWORK_ERROR, kind, reseed: false };
  return { code: UNEXPECTED, kind, reseed: false };
}

function errorName(error: unknown): string {
  const name = field(error, "name");
  return typeof name === "string" && ERROR_NAME.test(name) ? name : "a non-Error value";
}

function printableCode(code: string | null): string {
  if (code === null) return "no reason recorded";
  return CODE.test(code) ? code : "(reason not printable)";
}

function safeCode(code: string): string {
  return CODE.test(code) ? code : UNEXPECTED;
}

function formatTs(ts: OplogTs): string {
  return `Timestamp(${ts.t}, ${ts.i})`;
}

/** What a failed pre-open verdict adds to its line: the missing count, never a name; empty without one. */
function missingNote(verdict: { readonly missing?: number }): string {
  const n = verdict.missing;
  if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 1) return "";
  return `: ${n} contracted collection${n === 1 ? " is" : "s are"} missing`;
}

/** Halt kinds whose clear needs the probe to apply a group, not only to open the stream. */
const PROBE_MUST_APPLY: ReadonlySet<HaltKind | null> = new Set(["apply", "capture", "unexpected"]);

/**
 * image-rebuilt pages at most once per namespace per hour. A namespace
 * without images rebuilds on every update, so a page per group would flood
 * the route; the groups in between are counted in the next page's line.
 */
const REBUILT_PAGE_INTERVAL_MS = 60 * 60 * 1000;

/** Per namespace: when it was last paged, and the rebuilt groups committed since. */
type RebuiltPages = Map<string, { at: number; since: number }>;

/** The code every lag-high page carries: the apply-lag p99 over the window exceeded the limit. */
const LAG_HIGH_CODE = "apply-lag-p99-high";

const isUint32 = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 0xffff_ffff;

/** A batch's or a group's Mongo timestamp field, read as {t, i}; anything else is unknown (null). */
function tsField(value: unknown, name: string): OplogTs | null {
  const ts = field(value, name);
  const t = field(ts, "t");
  const i = field(ts, "i");
  return isUint32(t) && isUint32(i) ? { t, i } : null;
}

/** The namespaces an apply outcome rebuilt from a delta (A's ApplyOutcome.rebuilt), checked one by one. */
function rebuiltOf(outcome: unknown): string[] {
  const rebuilt = field(outcome, "rebuilt");
  if (!Array.isArray(rebuilt)) return [];
  return rebuilt.filter((ns): ns is string => typeof ns === "string" && NAMESPACE.test(ns));
}

/** Index or collection changes that page index-drift and block a flip (plan §7.1). */
const INDEX_DRIFT_OPS: ReadonlySet<string> = new Set(["createIndexes", "dropIndexes", "modify"]);

/**
 * One page per expanded event this commit recorded (A's ApplyOutcome.ddl).
 * A replay returns an empty list, and nothing here re-reads the table, so a
 * later batch or a 5-minute check does not page the same event again.
 * Anything but `create` and the index-drift operation types is ignored: an
 * operation type or a namespace outside its shape could carry a value.
 */
function ddlPages(outcome: unknown): { kind: "collection-created" | "index-drift"; code: string; ns: string | null }[] {
  const ddl = field(outcome, "ddl");
  if (!Array.isArray(ddl)) return [];
  const pages: { kind: "collection-created" | "index-drift"; code: string; ns: string | null }[] = [];
  for (const event of ddl) {
    const operationType = field(event, "operationType");
    if (typeof operationType !== "string") continue;
    const kind = operationType === "create" ? "collection-created" : INDEX_DRIFT_OPS.has(operationType) ? "index-drift" : null;
    if (kind === null) continue;
    const ns = field(event, "ns");
    pages.push({ kind, code: operationType, ns: typeof ns === "string" && NAMESPACE.test(ns) ? ns : null });
  }
  return pages;
}

/** The stream start a stored state resumes from. */
function startOf(state: CheckpointState): StreamStart {
  return state.token !== null ? { kind: "resume", token: state.token } : { kind: "archive", startAt: state.startAt };
}

interface Context<Batch, Group> {
  readonly deps: Deps<Batch, Group>;
  readonly ports: Ports<Batch, Group>;
  out(line: string): void;
  err(line: string): void;
  /**
   * Prints the alert to stderr, with `note` (counts only) appended to the
   * line, and sends it to the sink, if any. Never throws or rejects.
   */
  alert(kind: AlertKind, code: string, ns: string | null, note?: string): Promise<void>;
  /**
   * Marks RESEED_REQUIRED, which also marks Route C readers stale, and pages
   * both. Returns exit 3, or exit 6 without a page when `fence` is given and
   * the writer epoch refuses the mark.
   */
  reseed(code: string, why: string, fence?: WriterFence): Promise<number>;
}

export async function main<Batch, Group>(argv: readonly string[], deps: Deps<Batch, Group>): Promise<number> {
  const out = (line: string) => deps.stdout.write(`sync-bridge: ${line}\n`);
  const err = (line: string) => deps.stderr.write(`sync-bridge: ${line}\n`);

  let config: BridgeConfig;
  let bounds: ArchiveBounds | null = null;
  try {
    config = parseConfig(argv, deps.env);
    // Read and check the archive bounds before connecting, so a bad file
    // never touches either target.
    if (config.command === "init") {
      let json: string;
      try {
        json = await deps.readFile(config.archiveMetaPath!);
      } catch (error) {
        const errno = field(error, "code");
        err(`cannot read the archive-meta file (${typeof errno === "string" && ERRNO.test(errno) ? errno : errorName(error)}); nothing was written`);
        return EXIT.USAGE;
      }
      bounds = parseArchiveMeta(json, config.archiveKey);
    }
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    // ConfigError messages are value-free by construction (src/config.ts).
    err(`${error.code}: ${error.message}`);
    return EXIT.USAGE;
  }

  // A draft the ledger would refuse is refused before anything is touched,
  // because one refused after the clear is too late (as ops-run does).
  if (config.clearHalt !== null) {
    const problems = clearHaltDraftProblems(plannedDraft(config.clearHalt, deps.now()));
    if (problems.length > 0) {
      err(`refusing clear-halt (ledger-draft): ${problems.join("; ")}; nothing was written`);
      return EXIT.USAGE;
    }
  }

  let ports: Ports<Batch, Group>;
  try {
    ports = await deps.connect(config);
  } catch (error) {
    if (error instanceof DispositionInputError) {
      // Codes and, for the register, its base name only: never a path or key.
      err(error.message);
      return EXIT.USAGE;
    }
    if (error instanceof CanaryWithholdError) {
      // Codes and, for the plan, its base name only: never a path or id.
      err(error.message);
      return EXIT.USAGE;
    }
    if (error instanceof OwnershipConfigError) {
      err(`USAGE: ${error.message}`);
      return EXIT.USAGE;
    }
    if (error instanceof OwnershipNotReady) {
      err(`not initialised: ${error.message}`);
      return EXIT.NOT_INITIALISED;
    }
    err(`could not connect or prepare the targets (${errorName(error)}); no checkpoint was read or written`);
    return EXIT.HALTED;
  }

  const alert = async (kind: AlertKind, code: string, ns: string | null, note?: string) => {
    const printed = safeCode(code);
    const where = ns !== null && NAMESPACE.test(ns) ? ns : null;
    err(`alert ${kind} (${printed})${where === null ? "" : ` in ${where}`}${note === undefined ? "" : `; ${note}`}`);
    if (deps.alerts === undefined) return;
    try {
      await deps.alerts.send({ kind, code: printed, ns: where });
    } catch (error) {
      err(`the alert sink failed (${errorName(error)})`);
    }
  };
  const context: Context<Batch, Group> = {
    deps,
    ports,
    out,
    err,
    alert,
    async reseed(code, why, fence) {
      const printed = safeCode(code);
      try {
        await ports.store.markReseedRequired(printed, fence);
        err(`${why} (${printed}); marked RESEED_REQUIRED and Route C readers stale; re-seed from a fresh archive (plan §7.3)`);
      } catch (markError) {
        if (isEpochFenced(markError)) {
          err(`${why} (${printed}); ${EPOCH_REFUSED_MARK}`);
          return EXIT.NOT_WRITER;
        }
        err(`${why} (${printed}); marking the store RESEED_REQUIRED failed (${errorName(markError)})`);
      }
      await alert("reseed-required", printed, null);
      await alert("route-c-stale", printed, null);
      return EXIT.RESEED_REQUIRED;
    },
  };

  try {
    if (config.command === "clear-halt") return await clearHalt(context, config, config.clearHalt!);
    return await initOrRun(context, config, bounds);
  } finally {
    stopHeartbeat(context);
    await ports.close().catch((error: unknown) => {
      err(`closing the connections failed (${errorName(error)})`);
    });
  }
}

function beat<Batch, Group>({ deps, err }: Context<Batch, Group>): void {
  try {
    deps.heartbeat?.beat();
  } catch (error) {
    // The dead-man notices a missing ping; a failed ping must not halt the stream.
    err(`the heartbeat failed (${errorName(error)})`);
  }
}

/**
 * Pages image-rebuilt for `ns` unless it was paged within the last hour, and
 * never waits for the page: a slow or unreachable paging endpoint must not
 * add to the apply lag. The alert itself never rejects.
 */
function pageRebuilt<Batch, Group>(context: Context<Batch, Group>, pages: RebuiltPages, ns: string): void {
  const now = context.deps.now().getTime();
  const page = pages.get(ns);
  const since = (page?.since ?? 0) + 1;
  if (page !== undefined && now - page.at < REBUILT_PAGE_INTERVAL_MS) {
    page.since = since;
    return;
  }
  pages.set(ns, { at: now, since: 0 });
  const note = `${since} rebuilt group${since === 1 ? "" : "s"} since the last page for it`;
  // alert() catches the sink's failures; this catch covers a stderr that throws.
  context.alert("image-rebuilt", "image-rebuilt", ns, note).catch(() => undefined);
}

/**
 * Pages each DDL event of a committed group and never waits for the page.
 * `create` is collection-created; createIndexes, dropIndexes and modify are
 * index-drift. The stderr note is the count (always 1: one page per event)
 * and the operation type. A duplicate group's empty list pages nothing.
 */
/**
 * Pages stray rows the group just committed. A failure is one value-free
 * line: the group stays committed and the next one still applies. recordLost
 * and purge are not called here; the 5-minute tick is the source-check clock.
 */
async function pageStrays<Batch, Group>(context: Context<Batch, Group>): Promise<void> {
  const page = context.ports.pageStrays;
  if (page === undefined) return;
  try {
    await page();
  } catch (error) {
    context.err(`stray page failed (${errorName(error)})`);
  }
}

function pageDdl<Batch, Group>(context: Context<Batch, Group>, outcome: unknown): void {
  for (const page of ddlPages(outcome)) {
    // alert() catches the sink's failures; this catch covers a stderr that throws.
    context.alert(page.kind, page.code, page.ns, `1 ${page.code}`).catch(() => undefined);
  }
}

/**
 * Pages lag-high when the apply-lag p99 over the last 5 minutes exceeds 15 s,
 * at most once per 5 minutes, and, like image-rebuilt, never waits for the
 * page. The stderr line carries durations and counts only.
 */
function pageLagHigh<Batch, Group>(context: Context<Batch, Group>, lag: LagMonitor, at: number): void {
  const page = lag.lagHighDue(at);
  if (page === null) return;
  // alert() catches the sink's failures; this catch covers a stderr that throws.
  context.alert("lag-high", LAG_HIGH_CODE, null, lagHighNote(lag, page)).catch(() => undefined);
}

/**
 * Starts the 5-minute source checks when a run is due (src/ops/checks.ts) and
 * never waits for them: the reads run beside the apply loop, each with a
 * timeout that the server also enforces (maxTimeMS), and each read's page or
 * failure line follows when it settles. The window is checked at the stored
 * resume point, the last committed group's clusterTime read from the store,
 * by the resume rules; before the first commit at the archive start by the
 * archive rules, which a restart would meet; a resume start without a
 * resume point has nothing to check.
 */
function startChecks<Batch, Group>(context: Context<Batch, Group>, checks: SourceChecks, start: StreamStart, at: number): void {
  const port = context.ports.checks;
  if (port === undefined || !checks.start(at)) return;
  const maxTimeMS = checks.limits.timeoutMs;
  const reads: CheckReads = {
    imagesMissing: () => port.imagesMissing({ maxTimeMS }),
    window: async () => {
      const control = await context.ports.store.loadControl();
      const resumeAt = control?.resumeAt ?? null;
      if (resumeAt !== null) return port.window(resumeAt, { archive: false, maxTimeMS });
      return start.kind === "archive" ? port.window(start.startAt, { archive: true, maxTimeMS }) : null;
    },
  };
  void checks.run(reads, at, {
    // alert() catches the sink's failures; this catch covers a stderr that throws.
    page: (page) => void context.alert(page.kind, page.code, page.ns, page.note).catch(() => undefined),
    fail: (line) => context.err(line),
  });
}

function stopHeartbeat<Batch, Group>({ deps, err }: Context<Batch, Group>): void {
  try {
    deps.heartbeat?.stop();
  } catch (error) {
    err(`stopping the heartbeat failed (${errorName(error)})`);
  }
}

/** When this process last tried the caught-up heartbeat, on the bridge clock; kept across passes. */
interface CaughtUpCadence {
  triedAt: number | null;
}

/**
 * The caught-up heartbeat (W1 S4a; apps/admin-api README gaps 1 and 10). At
 * the end of every batch, once its closed groups have committed and, idle,
 * its token has moved the high-water mark, attests on sync.checkpoint that
 * this writer is caught up through the high-water mark, stamped on the
 * database clock (src/state/store.ts markCaughtUp), which the admin session
 * snapshot ages. Only while the lag monitor allows it (CAUGHT_UP_LIMITS:
 * within a cluster second, on evidence at most a second old), at most one
 * try per minIntervalMs of bridge clock, a refused or failed try included,
 * under this pass's fence, and only by a process that still holds the lock.
 * The store refuses a row that is not STREAMING, another epoch and a mark
 * that would move back, silently. A failure is one value-free line and the
 * run goes on: without a heartbeat the admin gate closes, so nothing here
 * can open it. A halted, ended or crashed run writes none, so the stamp ages
 * and the gate closes on its own.
 *
 * Two rules from the W1 S4a security review keep the stamp honest:
 * - M1: while the grouper holds a group open for longer than the evidence
 *   limit (maxEvidenceAgeMs of bridge clock), nothing is attested. On an idle
 *   primary the last write's group stays open until a later oplog entry
 *   passes it, and operationTime stalls at that write, so the lag and its
 *   evidence look fresh while the write is not applied. A group that stays
 *   open therefore closes the admin gate until it commits; that fails closed.
 * - L1: the stamp is the database's receipt of the write, after any wait for
 *   a pool connection. When the write finishes after the evidence went stale,
 *   the stamp is cleared at once, so it never rests on stale evidence.
 */
async function attestCaughtUp<Batch, Group>(
  context: Context<Batch, Group>,
  lag: LagMonitor,
  cadence: CaughtUpCadence,
  fence: WriterFence | undefined,
  batchAt: number,
  openSince: number | null,
): Promise<void> {
  const { deps, ports, err } = context;
  if (ports.store.markCaughtUp === undefined || fence === undefined) return;
  const at = deps.now().getTime();
  if (openSince !== null && !(at - openSince <= CAUGHT_UP_LIMITS.maxEvidenceAgeMs)) return;
  const through = lag.caughtUpThrough(at, batchAt);
  if (through === null) return;
  if (cadence.triedAt !== null && !(at - cadence.triedAt >= CAUGHT_UP_LIMITS.minIntervalMs)) return;
  // A lost lock stops the pass here, as before an apply: the next holder attests for itself.
  ensureWriter(ports);
  cadence.triedAt = at;
  try {
    const wrote = await ports.store.markCaughtUp(through, fence);
    // The evidence rule again, on the clock after the write returned.
    if (wrote && lag.caughtUpThrough(deps.now().getTime(), batchAt) === null) {
      await ports.store.clearCaughtUp?.(through, fence);
      err("the caught-up heartbeat outlived its evidence and was cleared");
    }
  } catch (error) {
    err(`the caught-up heartbeat failed (${errorName(error)})`);
  }
}

/** Returned by a `run` pass that lost the writer lock or was fenced: main() takes the lock again in the same process. */
const RETAKE = Symbol("retake");
type Pass = number | typeof RETAKE;

/** Counted across every pass of one `run`. */
interface Progress {
  batches: number;
  groups: number;
}

/** What `run` holds during a pass: the writer epoch its lock acquisition claimed (null: no checkpoint row then). */
interface WriterTerm {
  readonly epoch: bigint | null;
}

async function initOrRun<Batch, Group>(
  context: Context<Batch, Group>,
  config: BridgeConfig,
  bounds: ArchiveBounds | null,
): Promise<number> {
  const progress: Progress = { batches: 0, groups: 0 };
  // Kept across passes: the histogram, the last lag-high page and the lag line's period.
  const lag = new LagMonitor(context.deps.now().getTime());
  // Kept across passes too: the check interval and the last pages.
  const checks = new SourceChecks(context.deps.now().getTime());
  // And the caught-up heartbeat's last try, so a re-taken lock keeps its pace.
  const caughtUp: CaughtUpCadence = { triedAt: null };
  try {
    if (config.command === "init") {
      const pass = await onePass(context, config, bounds, null, progress, lag, checks, caughtUp);
      // Only a pass with a writer term retakes.
      return pass === RETAKE ? EXIT.NOT_WRITER : pass;
    }
    // The lock comes before the first read: a process that reads the
    // checkpoint and then waits would resume from a stale token. A lost lock
    // or a fenced group comes back here, never to an exit: a PlanetScale
    // failover, resize or upgrade ends the lock's direct connection, and a
    // restart would spend one of Railway's ON_FAILURE retries.
    for (let again = false; ; again = true) {
      const term = await takeWriterLock(context, again);
      if (typeof term === "number") return term;
      const pass = await onePass(context, config, null, term, progress, lag, checks, caughtUp);
      if (pass !== RETAKE) return pass;
    }
  } finally {
    // A check still in flight reports nothing once the run is over.
    checks.close();
  }
}

/**
 * `init`, or one `run` pass under one writer term: reads the checkpoint, runs
 * the pre-open check, arms the fences, opens the stream and applies. Returns
 * the exit code, or RETAKE when the pass lost the writer lock or a fence
 * refused a group: nothing is applied after that, nothing is marked or paged,
 * and the dead-man is not stopped, because the next term beats it again.
 */
async function onePass<Batch, Group>(
  context: Context<Batch, Group>,
  config: BridgeConfig,
  bounds: ArchiveBounds | null,
  term: WriterTerm | null,
  progress: Progress,
  lag: LagMonitor,
  checks: SourceChecks,
  caughtUp: CaughtUpCadence,
): Promise<Pass> {
  const { deps, ports, out, err } = context;
  let fence: WriterFence | undefined;
  const rebuiltPages: RebuiltPages = new Map();
  try {
    const state = await ports.store.load();

    if (config.command === "init") {
      if (state !== null) {
        err(`refusing to init (already-initialised): the checkpoint store is ${state.state}; nothing was written`);
        return EXIT.USAGE;
      }
      const { startAt, t0, mode } = bounds!;
      await ports.store.init({ startAt, t0, mode });
      out(`initialised (${mode}): start ${formatTs(startAt)}, T0 ${formatTs(t0)}`);
      if (mode === "empty-oplog-fallback") {
        out(
          "the archive's oplog was empty, so the start is the archive key's time minus 10 minutes (plan §6.1): " +
            "the loader gives every snapshot row _src_ts = the start, and no unique constraint is built and no verify runs " +
            "until the checkpoint passes the dump's end time",
        );
      }
      return EXIT.OK;
    }

    if (state === null) {
      err("not initialised: run `sync-bridge init --archive-meta <path>` first");
      return EXIT.NOT_INITIALISED;
    }
    if (term !== null && term.epoch === null) {
      // The claim found no checkpoint row, but the read did: init ran in
      // between. Claim an epoch on the row that now exists.
      err("the checkpoint was created while the writer lock was being taken; taking the writer lock again");
      return RETAKE;
    }
    if (term !== null && term.epoch !== null) fence = { epoch: term.epoch };
    if (state.state === "RESEED_REQUIRED") {
      err(`the checkpoint store is RESEED_REQUIRED (${printableCode(state.reason)}); re-seed from a fresh archive (plan §7.3)`);
      return EXIT.RESEED_REQUIRED;
    }
    if (state.state === "HALTED") {
      err(`the checkpoint store is HALTED (${printableCode(state.reason)}); fix the cause, then run clear-halt`);
      return EXIT.HALTED;
    }

    const start = startOf(state);
    // A resume is checked at the stored resume point, as clear-halt checks it,
    // so a point the windows no longer cover is a re-seed here, before the
    // contracted collections are asserted and before any stream opens.
    const verdict =
      start.kind === "resume"
        ? await ports.preOpen(start, { resumeAt: (await ports.store.loadControl())?.resumeAt ?? null })
        : await ports.preOpen(start);
    if (!verdict.ok) {
      const code = safeCode(verdict.code);
      if (!(await stillWriter(context, code, "pre-open check failed"))) return RETAKE;
      // Nothing has beaten in this pass; stopping first still keeps the rule in one place.
      stopHeartbeat(context);
      // A check from an earlier pass may still be in flight: no page follows a halt.
      checks.close();
      if (verdict.reseed) return await context.reseed(code, "pre-open check failed; opened no stream", fence);
      try {
        await ports.store.markHalted(code, "pre-open", fence);
      } catch (markError) {
        if (!isEpochFenced(markError)) throw markError;
        err(`pre-open check failed (${code}); ${EPOCH_REFUSED_MARK}`);
        return EXIT.NOT_WRITER;
      }
      err(`pre-open check failed (${code})${missingNote(verdict)}; marked HALTED and opened no stream`);
      await context.alert("halt", code, null);
      return EXIT.HALTED;
    }

    // Every group from here commits only while the claimed epoch is current
    // and on top of the checkpoint this pass read after the claim, then on
    // top of its own last group.
    ports.applier.resumeFrom(state.token, fence!.epoch);
    out(start.kind === "resume" ? "resuming from the stored token" : `starting at the archive start ${formatTs(start.startAt)}`);
    const grouper = ports.grouper(state.t0);
    // A new stream: its position is learnt again from its own replies.
    lag.restart();
    // When the group the grouper holds open was first seen open, on the
    // bridge clock (security review M1). The grouper holds at most one: a
    // batch that closed any group closed the one held before it.
    let openSince: number | null = null;
    // An idle stream still yields a batch per getMore (about a second), so a
    // lost lock is acted on within one batch even when nothing is written.
    for await (const batch of ports.stream(start)) {
      ensureWriter(ports);
      progress.batches += 1;
      const batchAt = deps.now().getTime();
      lag.observe(tsField(batch, "operationTime"), batchAt);
      const closed = grouper.push(batch);
      for (const group of closed) {
        ensureWriter(ports);
        const outcome = await ports.applier.apply(group);
        progress.groups += 1;
        // Committed, but by a process that has since lost the lock: stop
        // without the beat, so the dead-man hears only the lock holder.
        ensureWriter(ports);
        const at = deps.now().getTime();
        lag.committed(tsField(group, "maxClusterTime"), at);
        // Committed: the checkpoint moved. The bridge is healthy once that
        // is within 60 s of operationTime and the group waited at most 60 s
        // (plan §7.5); during a catch-up the dead-man stays silent.
        if (lag.caughtUp(at, batchAt)) beat(context);
        pageLagHigh(context, lag, at);
        for (const ns of rebuiltOf(outcome)) pageRebuilt(context, rebuiltPages, ns);
        pageDdl(context, outcome);
        await pageStrays(context);
      }
      if (closed.length === 0 && grouper.open === false) {
        // Idle: the batch closed nothing and nothing is pending, so every
        // event up to its postBatchResumeToken is applied.
        lag.consumedTo(tsField(batch, "resumeClusterTime"));
        if (lag.caughtUp(deps.now().getTime(), batchAt)) beat(context);
      }
      // Everything this batch let the high-water mark reach is committed:
      // attest it on the database clock when caught up (W1 S4a).
      if (!grouper.open) openSince = null;
      else if (closed.length > 0 || openSince === null) openSince = batchAt;
      await attestCaughtUp(context, lag, caughtUp, fence, batchAt, openSince);
      const report = lag.reportDue(deps.now().getTime());
      if (report !== null) out(lagReportLine(lag, report));
      startChecks(context, checks, start, deps.now().getTime());
    }
    stopHeartbeat(context);
    // A group still open here was never committed, so the stored token
    // replays it on the next run.
    out(`the stream ended after ${progress.batches} batches; ${progress.groups} groups applied`);
    return EXIT.OK;
  } catch (error) {
    const done = `after ${progress.batches} batches; ${progress.groups} groups applied`;
    const notWriter = term === null ? null : notWriterCode(error);
    if (notWriter !== null) {
      // Leaving the loop closed the stream; the open group, if any, is
      // dropped and replays from the stored token.
      err(
        `stopped applying (${notWriter}) ${done}: ${NOT_WRITER_WHY[notWriter] ?? "this process is not the single writer"}; ` +
          "the store was not marked; taking the writer lock again, then resuming from the stored checkpoint",
      );
      return RETAKE;
    }
    const { code, kind, reseed } = classifyError(error);
    const ns = field(error, "ns");
    const where = typeof ns === "string" && NAMESPACE.test(ns) ? ns : null;
    if (term !== null && !(await stillWriter(context, code, `stopped ${done}`))) return RETAKE;
    // No ping may follow a halt, so the dead-man stops before the mark, and
    // no check page either, so a check still in flight reports nothing.
    stopHeartbeat(context);
    checks.close();
    if (reseed) return await context.reseed(code, `the resume point is lost ${done}`, fence);
    try {
      await ports.store.markHalted(code, kind, fence);
      err(`halted (${code})${where === null ? "" : ` in ${where}`} ${done}`);
    } catch (markError) {
      if (isEpochFenced(markError)) {
        err(`halted (${code})${where === null ? "" : ` in ${where}`} ${done}; ${EPOCH_REFUSED_MARK}`);
        return EXIT.NOT_WRITER;
      }
      err(`halted (${code})${where === null ? "" : ` in ${where}`} ${done}; marking the store HALTED failed (${errorName(markError)})`);
    }
    await context.alert("halt", code, where);
    return EXIT.HALTED;
  }
}

/** stderr reports the wait on the first attempt, on a change of cause, and every 20th (about every 5 minutes at the 15 s cap). */
const WAIT_REPORT_EVERY = 20;

const WAIT_WHY: Readonly<Record<LockWaitCause, string>> = {
  held: "another bridge session holds it",
  "session-failed": "its session could not be opened or was lost (a failover, resize or upgrade ends direct connections)",
};

/** A SqlError's SQLSTATE when it has one: five characters, value-free. */
function sqlStateOf(error: unknown): string | null {
  const state = field(error, "sqlState");
  return typeof state === "string" && /^[0-9A-Z]{5}$/.test(state) ? state : null;
}

/** A transport code (ECONNREFUSED, DEPTH_ZERO_SELF_SIGNED_CERT) when it is printable: upper-case words, value-free. */
const TRANSPORT_CODE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/;

function printableTransport(transport: unknown): string | null {
  return typeof transport === "string" && transport.length <= 64 && TRANSPORT_CODE.test(transport) ? transport : null;
}

/** What to check for a lock session failure no wait fixes, by its transport class. */
const FATAL_TRANSPORT_WHY: Readonly<Record<FatalTransport, string>> = {
  "tls-verify":
    "the server's TLS certificate failed verification under sslmode=verify-full; check the certificate chain and host name " +
    "the server presents, and sslrootcert in SYNC_BRIDGE_PG_URL",
  "host-not-found": "the host name in SYNC_BRIDGE_PG_URL does not resolve; check it for a typo",
};

/**
 * `run` only: takes the single-writer lock before anything is read, and again
 * after it was lost (`again`). While another bridge session holds it, or its
 * session cannot be opened or fails, the lock waits with backoff and never
 * gives up: a Railway deploy overlap ends when the old process is killed, and
 * a failover when the new primary accepts connections. Returns the claimed
 * epoch once held, or the exit code of what no wait fixes: 6 for a lock its
 * claim cannot confirm on its own session (a pooler), 5 for a store without
 * the sync schema or the writer_epoch column, 4 for any other refused session
 * (as a failed connect; nothing marked), a server certificate that fails
 * verification and a host name that does not resolve (on the first take only;
 * on a re-take the lock waits ENOTFOUND out) among them. A failed
 * session's transport code is printed with the wait, so a refused, timed-out
 * or reset connection that does not clear can be told apart from a failover.
 */
async function takeWriterLock<Batch, Group>(context: Context<Batch, Group>, again: boolean): Promise<WriterTerm | number> {
  const { ports, err } = context;
  let waited = 0;
  let lastCause: LockWaitCause | null = null;
  let epoch: bigint | null;
  try {
    epoch = await ports.writerLock.acquire((attempt, _nextInMs, cause, transport) => {
      waited = attempt;
      if (attempt === 1 || attempt % WAIT_REPORT_EVERY === 0 || cause !== lastCause) {
        const code = printableTransport(transport);
        err(
          `waiting for the writer lock (attempt ${attempt}${code === null ? "" : `, cause ${code}`}): ` +
            `${WAIT_WHY[cause] ?? "it is not free"}; nothing is read or applied until this process holds it`,
        );
      }
      lastCause = cause;
    });
  } catch (error) {
    if (field(error, "name") === "WriterLockError" && field(error, "code") === "writer-lock-unconfirmed") {
      err(
        "refusing to run (writer-lock-unconfirmed): the advisory lock was granted but its claim does not show the lock, " +
          "or the bridge's owner marker, on the bridge's own session; SYNC_BRIDGE_PG_URL must be a direct connection, " +
          "not a connection pooler; no checkpoint was read or written",
      );
      return EXIT.NOT_WRITER;
    }
    const state = sqlStateOf(error);
    if (state === "42P01" || state === "42703") {
      err(
        `not initialised for this bridge (SqlError ${state}): the store has no sync.checkpoint or no writer_epoch column; ` +
          "run `sync-bridge init --archive-meta <path>` (on an initialised store it adds the column and refuses without writing a row)",
      );
      return EXIT.NOT_INITIALISED;
    }
    const transport = state === null ? printableTransport(field(error, "transport")) : null;
    const fatal = errorName(error) === "SqlError" ? fatalTransport(transport) : null;
    if (fatal !== null) {
      err(
        `could not take the writer lock (SqlError ${transport}): ${FATAL_TRANSPORT_WHY[fatal]}; ` +
          "no wait fixes it; no checkpoint was read or written",
      );
      return EXIT.HALTED;
    }
    const code = state ?? transport;
    err(`could not take the writer lock (${errorName(error)}${code === null ? "" : ` ${code}`}); no checkpoint was read or written`);
    return EXIT.HALTED;
  }
  if (waited > 0 || again) {
    const attempts = waited > 0 ? ` after ${waited} attempt${waited === 1 ? "" : "s"}` : "";
    err(`took the writer lock${again ? " again" : ""}${attempts}${epoch === null ? "" : ` (writer epoch ${epoch})`}`);
  }
  return { epoch };
}

/** Throws writer-lock-lost once the lock is known lost; checked around every batch and apply. */
function ensureWriter<Batch, Group>(ports: Ports<Batch, Group>): void {
  if (!ports.writerLock.held) throw new WriterLockError("writer-lock-lost");
}

const NOT_WRITER_WHY: Readonly<Record<string, string>> = {
  "writer-lock-lost": "this process no longer holds the writer lock",
  [FENCED]: "another process moved the checkpoint since this one last read it",
  [EPOCH_FENCED]: "another process claimed the writer lock since this one did",
};

/** The line for a mark the writer epoch refused. */
const EPOCH_REFUSED_MARK =
  "the mark was refused (writer-epoch-fenced): another process holds the writer lock; the store was not marked and nothing was paged";

function isEpochFenced(error: unknown): boolean {
  return field(error, "name") === "StoreError" && field(error, "code") === "writer-epoch-fenced";
}

/** The code of a failure that means this process is not, or is no longer, the single writer, or null. */
function notWriterCode(error: unknown): string | null {
  const name = field(error, "name");
  const code = field(error, "code");
  if (name === "WriterLockError" && code === "writer-lock-lost") return code;
  if (name === "HaltError" && (code === FENCED || code === EPOCH_FENCED)) return code;
  return null;
}

/**
 * `run` only, before any mark: confirms on the lock's own session that this
 * process still holds the writer lock. One that lost it marks nothing,
 * because the store may be the next holder's; it takes the lock again, and a
 * real failure recurs there and is marked then.
 */
async function stillWriter<Batch, Group>(context: Context<Batch, Group>, code: string, why: string): Promise<boolean> {
  try {
    await context.ports.writerLock.confirm();
    return true;
  } catch {
    context.err(
      `${why} (${safeCode(code)}), but this process no longer holds the writer lock (writer-lock-lost); ` +
        "the store was not marked; taking the writer lock again, then resuming from the stored checkpoint",
    );
    return false;
  }
}

/** The draft as clear-halt would print it now, with the outcome fields at their planned values. */
function plannedDraft(args: ClearHaltArgs, now: Date): ClearHaltDraftInput {
  return {
    environment: args.environment,
    operator: args.operator,
    reason: args.reason,
    haltKind: null,
    probe: "skipped",
    marginLow: false,
    appliedAt: formatAppliedAt(now),
    planDigest: args.confirmPlanDigest ?? null,
  };
}

/**
 * The plan a clear-halt would carry out, as the founder approves it: the
 * environment and both targets (fingerprints only), the halt (code and
 * kind), the stream position (start, T0 and the resume point) and what the
 * read-only check and the probe showed. Codes, timestamps and fingerprints
 * only.
 */
type ClearHaltPlan = Readonly<Record<string, string | boolean | null>>;

/**
 * sha256 over the plan's canonical JSON (keys sorted), sliced to 16 hex, as
 * apps/ops-run's plan digest is: it proves the operator confirms the plan the
 * founder read, so a stale or mistyped approval refuses. The threat is a
 * stale terminal or a typo, not an adversary searching for a collision.
 * reverse-clear-halt (src/reverse/service.ts) digests its plan the same way.
 */
export function planDigestOf(plan: ClearHaltPlan): string {
  const canonical = JSON.stringify(Object.fromEntries(Object.keys(plan).sort().map((key) => [key, plan[key]])));
  return createHash("sha256").update(canonical).digest("hex").slice(0, 16);
}

/**
 * `clear-halt` (plan §7 errors: resume only after a fix and inside the
 * retention margin, otherwise RESEED_REQUIRED; runbook section 12: resuming
 * needs the founder). In order:
 *
 * 1. The store must be HALTED with exactly --reason. RESEED_REQUIRED is never
 *    cleared here (exit 3); STREAMING or another reason exits 2.
 * 2. The read-only pre-open check of the start, with the resume point: a
 *    re-seed verdict marks RESEED_REQUIRED (exit 3), any other failure exits
 *    4 and writes nothing. Under the margin it pages margin-low and goes on.
 * 3. Unless the halt came from the pre-open check, the probe: the first group
 *    the stream closes is applied in a transaction that is always rolled
 *    back. An apply, capture or unexpected halt needs that group to apply; a
 *    server halt only needs the stream to open.
 * 4. The plan and its digest are printed. On production the clear needs
 *    --confirm-plan-digest (runbook section 12: resuming needs the founder):
 *    without it the run stops here and exits 2, so the founder can approve
 *    the printed plan_digest; a confirmed digest that is not the live plan's
 *    exits 2 too. Preview clears without it, and checks it when given.
 * 5. The compare-and-set clear, the halt-cleared page and the ledger draft.
 *
 * Nothing here marks HALTED: the store already is, and a new reason would
 * make the operator's --reason stale.
 */
async function clearHalt<Batch, Group>(
  context: Context<Batch, Group>,
  config: BridgeConfig,
  args: ClearHaltArgs,
): Promise<number> {
  const { deps, ports, out, err } = context;
  try {
    const state = await ports.store.load();
    if (state === null) {
      err("not initialised: run `sync-bridge init --archive-meta <path>` first");
      return EXIT.NOT_INITIALISED;
    }
    if (state.state === "RESEED_REQUIRED") {
      err(`the checkpoint store is RESEED_REQUIRED (${printableCode(state.reason)}); clear-halt never clears it: re-seed from a fresh archive (plan §7.3)`);
      return EXIT.RESEED_REQUIRED;
    }
    if (state.state !== "HALTED") {
      err("refusing clear-halt (not-halted): the checkpoint store is STREAMING; nothing was written");
      return EXIT.USAGE;
    }
    if (state.reason !== args.reason) {
      err(`refusing clear-halt (reason-mismatch): the store is HALTED with ${printableCode(state.reason)}, not ${args.reason}; nothing was written`);
      return EXIT.USAGE;
    }
    const control = await ports.store.loadControl();
    if (control === null) {
      err("not initialised: run `sync-bridge init --archive-meta <path>` first");
      return EXIT.NOT_INITIALISED;
    }

    const start = startOf(state);
    const verdict = await ports.preOpen(start, { resumeAt: control.resumeAt });
    if (!verdict.ok) {
      const code = safeCode(verdict.code);
      if (verdict.reseed) return await context.reseed(code, "the pre-open check shows the resume point is gone");
      err(`refusing clear-halt: cause-persists (${code})${missingNote(verdict)} in the pre-open check; the store stays HALTED and nothing was written`);
      return EXIT.HALTED;
    }
    const marginLow = verdict.marginLow === true;
    if (marginLow) await context.alert("margin-low", "RESUME_MARGIN_LOW", null);

    let probe: ClearHaltDraftInput["probe"] = "skipped";
    if (control.haltKind !== "pre-open") {
      let result: ProbeResult;
      try {
        result = await ports.probe(start, state.t0);
      } catch (error) {
        const { code, reseed } = classifyError(error);
        result = { ok: false, code, reseed };
      }
      if (!result.ok) {
        const code = safeCode(result.code);
        if (result.reseed) return await context.reseed(code, "the probe shows the resume point is gone");
        err(`refusing clear-halt: cause-persists (${code}) in the rolled-back probe; the store stays HALTED and nothing was written`);
        return EXIT.HALTED;
      }
      if (!result.applied && PROBE_MUST_APPLY.has(control.haltKind)) {
        err(
          `refusing clear-halt: probe-no-group; a ${control.haltKind} halt needs the probe to apply a group, ` +
            "and the stream closed none; the store stays HALTED and nothing was written",
        );
        return EXIT.HALTED;
      }
      probe = result.applied ? "applied" : "no-group";
    }

    const planDigest = planDigestOf({
      step: "d4-clear-halt",
      version: "1",
      environment: args.environment,
      mongo: config.mongo.fingerprint,
      pg: config.pg.fingerprint,
      reason: args.reason,
      halt_kind: control.haltKind,
      start_at: formatTs(state.startAt),
      t0: formatTs(state.t0),
      resume_at: control.resumeAt === null ? null : formatTs(control.resumeAt),
      probe,
      margin_low: marginLow,
    });
    out(
      `clear-halt plan on ${args.environment}: reason ${args.reason}, halt kind ${control.haltKind ?? "not recorded"}, ` +
        `resume point ${control.resumeAt === null ? "none (the archive start)" : formatTs(control.resumeAt)}, ` +
        `probe ${probe}${marginLow ? ", under the 24 h margin" : ""}`,
    );
    out(`plan_digest: ${planDigest}`);
    if (args.confirmPlanDigest === undefined && args.environment === "production") {
      err(
        "refusing clear-halt (confirmation-required): resuming production needs the founder's approval (runbook section 12); " +
          "once the founder approves this plan_digest, rerun with --confirm-plan-digest <plan_digest>; the store stays HALTED and nothing was cleared",
      );
      return EXIT.USAGE;
    }
    if (args.confirmPlanDigest !== undefined && args.confirmPlanDigest !== planDigest) {
      err(
        "refusing clear-halt (plan-digest-mismatch): the live plan is not the one confirmed; " +
          "read the printed plan again and get it approved; the store stays HALTED and nothing was cleared",
      );
      return EXIT.USAGE;
    }

    try {
      await ports.store.clearHalt({ reason: args.reason, operator: args.operator });
    } catch (error) {
      if (field(error, "name") === "StoreError" && field(error, "code") === "halt-changed") {
        err("refusing clear-halt (halt-changed): the store left HALTED with that reason during the check; nothing was cleared");
        return EXIT.USAGE;
      }
      throw error;
    }
    const appliedAt = formatAppliedAt(deps.now());
    out(`cleared the halt (${args.reason}); the store is STREAMING and the next run resumes from the stored checkpoint`);
    await context.alert("halt-cleared", args.reason, null);
    const draft: ClearHaltDraftInput = { ...plannedDraft(args, deps.now()), haltKind: control.haltKind, probe, marginLow, appliedAt };
    try {
      const text = renderClearHaltDraft(draft);
      out("ledger draft (save under docs/migration/ledger/entries/, then the founder fills the approval fields and signs it):");
      deps.stdout.write(text);
    } catch {
      // The planned values passed the same check before connecting, so this
      // is a bug; the clear itself stands.
      err("the ledger draft could not be rendered; write the d4-clear-halt entry by hand");
    }
    return EXIT.OK;
  } catch (error) {
    const { code, reseed } = classifyError(error);
    if (reseed) return await context.reseed(code, "the resume point is lost");
    err(`clear-halt stopped (${code}, ${errorName(error)}); the store stays as it was and nothing was cleared`);
    return EXIT.HALTED;
  }
}
