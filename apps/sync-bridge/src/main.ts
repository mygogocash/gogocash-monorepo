/**
 * sync-bridge: `init` records the stream bounds from the seeding archive;
 * `run` takes the single-writer lock, resumes from the stored token (or
 * starts at the archive start), checks the source before opening the stream,
 * then applies each closed group in stream order through one applier (plan
 * §6.1, §7 and §7.1; the lock and the fence: #3020, #3012);
 * `clear-halt` returns a HALTED store to STREAMING once a read-only check
 * and a rolled-back probe show the cause is gone (plan §7 errors, §7.3), and,
 * on production, only with the plan digest the founder approved.
 *
 * Everything the run touches is injected through `Deps`, and the ports are
 * declared here structurally, so the capture, state, apply and ops modules
 * can be built and tested apart. The real ports are composed only in
 * bin/sync-bridge.ts.
 *
 * Output is value-free by construction: codes, namespaces, counts, operator
 * names and the archive timestamps. Never a document value, a connection
 * string, an archive key, a paging or dead-man URL, or an error message,
 * which can quote a document value (E11000 does).
 */
import { createHash } from "node:crypto";

import type { OplogTs } from "../../../packages/data-model/src/archive/oplog.ts";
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
import type { HaltKind } from "./state/store.ts";
import { FENCED, WriterLockError } from "./state/writer-lock.ts";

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
  /** `run` or `clear-halt` before `init`. */
  NOT_INITIALISED: 5,
  /**
   * `run` is not, or is no longer, the single writer: its writer lock was
   * lost or could not be confirmed, or the checkpoint compare-and-set refused
   * its group. It marked nothing; a restart waits for the lock and resumes.
   */
  NOT_WRITER: 6,
} as const;

export type StreamStart =
  | { readonly kind: "resume"; readonly token: Uint8Array }
  | { readonly kind: "archive"; readonly startAt: OplogTs };

export type PreOpenResult =
  /** marginLow: the resume point is inside both windows but under the 24 h margin. */
  | { readonly ok: true; readonly marginLow?: boolean }
  | { readonly ok: false; readonly code: string; readonly reseed: boolean };

/** What the clear-halt probe showed: whether it applied (and rolled back) a group, or why it failed. */
export type ProbeResult =
  | { readonly ok: true; readonly applied: boolean }
  | { readonly ok: false; readonly code: string; readonly reseed: boolean };

export type AlertKind = "halt" | "reseed-required" | "route-c-stale" | "image-rebuilt" | "halt-cleared" | "margin-low";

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
  /** Also sets the Route C stale mark. */
  markReseedRequired(code: string): Promise<void>;
  markHalted(code: string, kind?: HaltKind): Promise<void>;
  /** Compare-and-set from HALTED with `reason`; throws a StoreError coded halt-changed otherwise. */
  clearHalt(clear: { reason: string; operator: string }): Promise<void>;
}

/**
 * The single-writer lock (src/state/writer-lock.ts). Only `run` takes it,
 * before it reads the checkpoint, and holds it until close().
 */
export interface WriterLockPort {
  /** Resolves once this process holds the lock, waiting while another session holds it; `onWait` hears each such attempt. */
  acquire(onWait: (attempt: number) => void): Promise<void>;
  /** False once the lock is known lost. */
  readonly held: boolean;
  /** One confirmation on the lock's own session; rejects unless it still holds the lock. */
  confirm(): Promise<void>;
}

export interface Ports<Batch, Group> {
  readonly store: CheckpointStore;
  preOpen(start: StreamStart, options?: { readonly resumeAt?: OplogTs | null }): Promise<PreOpenResult>;
  stream(start: StreamStart): AsyncIterable<Batch>;
  /**
   * Returns the groups each batch closes; an open group waits for later
   * batches. `open` is false when no group or split event is pending.
   */
  grouper(t0: OplogTs): { push(batch: Batch): readonly Group[]; readonly open?: boolean };
  readonly applier: {
    apply(group: Group): Promise<unknown>;
    /**
     * Arms the single-writer fence at the checkpoint the run resumed from:
     * each group then commits only on top of the checkpoint this process
     * last saw, or fails with checkpoint-fenced (src/apply/applier.ts).
     */
    resumeFrom(token: Uint8Array | null): void;
  };
  readonly writerLock: WriterLockPort;
  /**
   * clear-halt only: opens the stream at `start`, applies the first closed
   * group above `t0` in a transaction that is always rolled back, and aborts
   * the stream. Writes nothing.
   */
  probe(start: StreamStart, t0: OplogTs): Promise<ProbeResult>;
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

/** The namespaces an apply outcome rebuilt from a delta (A's ApplyOutcome.rebuilt), checked one by one. */
function rebuiltOf(outcome: unknown): string[] {
  const rebuilt = field(outcome, "rebuilt");
  if (!Array.isArray(rebuilt)) return [];
  return rebuilt.filter((ns): ns is string => typeof ns === "string" && NAMESPACE.test(ns));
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
  /** Marks RESEED_REQUIRED, which also marks Route C readers stale, and pages both. Returns exit 3. */
  reseed(code: string, why: string): Promise<number>;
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
    async reseed(code, why) {
      const printed = safeCode(code);
      try {
        await ports.store.markReseedRequired(printed);
        err(`${why} (${printed}); marked RESEED_REQUIRED and Route C readers stale; re-seed from a fresh archive (plan §7.3)`);
      } catch (markError) {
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

function stopHeartbeat<Batch, Group>({ deps, err }: Context<Batch, Group>): void {
  try {
    deps.heartbeat?.stop();
  } catch (error) {
    err(`stopping the heartbeat failed (${errorName(error)})`);
  }
}

async function initOrRun<Batch, Group>(
  context: Context<Batch, Group>,
  config: BridgeConfig,
  bounds: ArchiveBounds | null,
): Promise<number> {
  const { ports, out, err } = context;
  // The lock comes before the first read: a process that reads the
  // checkpoint and then waits would resume from a stale token.
  if (config.command === "run") {
    const refused = await takeWriterLock(context);
    if (refused !== null) return refused;
  }
  let batches = 0;
  let groups = 0;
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
    if (state.state === "RESEED_REQUIRED") {
      err(`the checkpoint store is RESEED_REQUIRED (${printableCode(state.reason)}); re-seed from a fresh archive (plan §7.3)`);
      return EXIT.RESEED_REQUIRED;
    }
    if (state.state === "HALTED") {
      err(`the checkpoint store is HALTED (${printableCode(state.reason)}); fix the cause, then run clear-halt`);
      return EXIT.HALTED;
    }

    const start = startOf(state);
    const verdict = await ports.preOpen(start);
    if (!verdict.ok) {
      const code = safeCode(verdict.code);
      // Nothing has beaten yet; stopping first still keeps the rule in one place.
      stopHeartbeat(context);
      if (!(await stillWriter(context, code, "pre-open check failed"))) return EXIT.NOT_WRITER;
      if (verdict.reseed) return await context.reseed(code, "pre-open check failed; opened no stream");
      await ports.store.markHalted(code, "pre-open");
      err(`pre-open check failed (${code}); marked HALTED and opened no stream`);
      await context.alert("halt", code, null);
      return EXIT.HALTED;
    }

    // Every group from here commits only on top of the checkpoint this
    // process read under the lock, then on top of its own last group.
    ports.applier.resumeFrom(state.token);
    out(start.kind === "resume" ? "resuming from the stored token" : `starting at the archive start ${formatTs(start.startAt)}`);
    const grouper = ports.grouper(state.t0);
    // An idle stream still yields a batch per getMore (about a second), so a
    // lost lock is acted on within one batch even when nothing is written.
    for await (const batch of ports.stream(start)) {
      ensureWriter(ports);
      batches += 1;
      const closed = grouper.push(batch);
      for (const group of closed) {
        ensureWriter(ports);
        const outcome = await ports.applier.apply(group);
        groups += 1;
        // Committed, but by a process that has since lost the lock: stop
        // without the beat, so the dead-man hears only the lock holder.
        ensureWriter(ports);
        // Committed: the checkpoint moved, so the bridge is healthy.
        beat(context);
        for (const ns of rebuiltOf(outcome)) pageRebuilt(context, rebuiltPages, ns);
      }
      // Idle and healthy: the batch closed nothing and nothing is pending.
      if (closed.length === 0 && grouper.open === false) beat(context);
    }
    stopHeartbeat(context);
    // A group still open here was never committed, so the stored token
    // replays it on the next run.
    out(`the stream ended after ${batches} batches; ${groups} groups applied`);
    return EXIT.OK;
  } catch (error) {
    // No ping may follow a halt, so the dead-man stops before the mark.
    stopHeartbeat(context);
    const progress = `after ${batches} batches; ${groups} groups applied`;
    const notWriter = notWriterCode(error);
    if (notWriter !== null) {
      err(
        `stopped (${notWriter}) ${progress}: ${NOT_WRITER_WHY[notWriter] ?? "this process is not the single writer"}; ` +
          "the store was not marked; a restart waits for the writer lock and resumes from the stored checkpoint",
      );
      return EXIT.NOT_WRITER;
    }
    const { code, kind, reseed } = classifyError(error);
    const ns = field(error, "ns");
    const where = typeof ns === "string" && NAMESPACE.test(ns) ? ns : null;
    if (config.command === "run" && !(await stillWriter(context, code, `stopped ${progress}`))) return EXIT.NOT_WRITER;
    if (reseed) return await context.reseed(code, `the resume point is lost ${progress}`);
    try {
      await ports.store.markHalted(code, kind);
      err(`halted (${code})${where === null ? "" : ` in ${where}`} ${progress}`);
    } catch (markError) {
      err(`halted (${code})${where === null ? "" : ` in ${where}`} ${progress}; marking the store HALTED failed (${errorName(markError)})`);
    }
    await context.alert("halt", code, where);
    return EXIT.HALTED;
  }
}

/** stderr reports the wait on the first attempt and then every 20th (about every 5 minutes at the 15 s cap). */
const WAIT_REPORT_EVERY = 20;

/**
 * `run` only: takes the single-writer lock before anything is read. While
 * another bridge session holds it, the lock waits with backoff (it never
 * gives up: a Railway deploy overlap ends when the old process is killed, and
 * its session with it). Returns null once held, or the exit code: 6 when the
 * lock cannot be confirmed on its own session (a transaction pooler), 4 when
 * the lock's connection fails (as a failed connect does; nothing marked).
 */
async function takeWriterLock<Batch, Group>(context: Context<Batch, Group>): Promise<number | null> {
  const { ports, err } = context;
  let waited = 0;
  try {
    await ports.writerLock.acquire((attempt) => {
      waited = attempt;
      if (attempt === 1 || attempt % WAIT_REPORT_EVERY === 0) {
        err(
          `waiting for the writer lock (attempt ${attempt}): another bridge session holds it; ` +
            "nothing is read or applied until it is released",
        );
      }
    });
  } catch (error) {
    if (field(error, "name") === "WriterLockError" && field(error, "code") === "writer-lock-unconfirmed") {
      err(
        "refusing to run (writer-lock-unconfirmed): the advisory lock was granted but pg_locks does not show it on the " +
          "bridge's own session; SYNC_BRIDGE_PG_URL must be a direct connection, not a transaction pooler; " +
          "no checkpoint was read or written",
      );
      return EXIT.NOT_WRITER;
    }
    err(`could not take the writer lock (${errorName(error)}); no checkpoint was read or written`);
    return EXIT.HALTED;
  }
  if (waited > 0) err(`took the writer lock after ${waited} attempt${waited === 1 ? "" : "s"}`);
  return null;
}

/** Throws writer-lock-lost once the lock is known lost; checked around every batch and apply. */
function ensureWriter<Batch, Group>(ports: Ports<Batch, Group>): void {
  if (!ports.writerLock.held) throw new WriterLockError("writer-lock-lost");
}

const NOT_WRITER_WHY: Readonly<Record<string, string>> = {
  "writer-lock-lost": "this process no longer holds the writer lock",
  [FENCED]: "another process moved the checkpoint since this one last read it",
};

/** The code of a failure that means this process is not the single writer, or null. */
function notWriterCode(error: unknown): string | null {
  const name = field(error, "name");
  const code = field(error, "code");
  if (name === "WriterLockError" && typeof code === "string" && CODE.test(code)) return code;
  if (name === "HaltError" && code === FENCED) return FENCED;
  return null;
}

/**
 * `run` only, before any mark: confirms on the lock's own session that this
 * process still holds the writer lock. One that lost it marks nothing,
 * because the store is the next holder's; a real failure recurs there and
 * the holder marks it.
 */
async function stillWriter<Batch, Group>(context: Context<Batch, Group>, code: string, why: string): Promise<boolean> {
  try {
    await context.ports.writerLock.confirm();
    return true;
  } catch {
    context.err(
      `${why} (${safeCode(code)}), but this process no longer holds the writer lock (writer-lock-lost); ` +
        "the store was not marked; a restart waits for the writer lock and resumes from the stored checkpoint",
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
 */
function planDigestOf(plan: ClearHaltPlan): string {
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
      err(`refusing clear-halt: cause-persists (${code}) in the pre-open check; the store stays HALTED and nothing was written`);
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
