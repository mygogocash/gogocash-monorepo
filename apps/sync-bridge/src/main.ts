/**
 * sync-bridge: `init` records the stream bounds from the seeding archive;
 * `run` resumes from the stored token (or starts at the archive start),
 * checks the source before opening the stream, then applies each closed group
 * in stream order through one applier (plan §6.1, §7 and §7.1).
 *
 * Everything the run touches is injected through `Deps`, and the ports are
 * declared here structurally, so the capture, state and apply modules can be
 * built and tested apart. The real ports are composed only in
 * bin/sync-bridge.ts.
 *
 * Output is value-free by construction: codes, namespaces, counts and the
 * archive timestamps. Never a document value, a connection string, or an
 * error message, which can quote a document value (E11000 does).
 */
import type { OplogTs } from "../../../packages/data-model/src/archive/oplog.ts";
import { ConfigError, parseArchiveMeta, parseConfig, type ArchiveBounds, type BridgeConfig } from "./config.ts";

export const EXIT = {
  OK: 0,
  /** Usage, configuration or archive-meta refusal, or init on an initialised store. Nothing was written. */
  USAGE: 2,
  /** The store is (or was just marked) RESEED_REQUIRED. */
  RESEED_REQUIRED: 3,
  /** The store is (or was just marked) HALTED, or the run could not connect. */
  HALTED: 4,
  /** `run` before `init`. */
  NOT_INITIALISED: 5,
} as const;

export type StreamStart =
  | { readonly kind: "resume"; readonly token: Uint8Array }
  | { readonly kind: "archive"; readonly startAt: OplogTs };

export type PreOpenResult = { readonly ok: true } | { readonly ok: false; readonly code: string; readonly reseed: boolean };

export interface CheckpointState {
  readonly state: "STREAMING" | "HALTED" | "RESEED_REQUIRED";
  /** The code the state was marked with, or null. */
  readonly reason: string | null;
  /** The last committed resume token, or null before the first commit. */
  readonly token: Uint8Array | null;
  readonly startAt: OplogTs;
  readonly t0: OplogTs;
}

export interface CheckpointStore {
  init(bounds: { startAt: OplogTs; t0: OplogTs }): Promise<void>;
  /** Null when the store has never been initialised. */
  load(): Promise<CheckpointState | null>;
  markReseedRequired(code: string): Promise<void>;
  markHalted(code: string): Promise<void>;
}

export interface Ports<Batch, Group> {
  readonly store: CheckpointStore;
  preOpen(start: StreamStart): Promise<PreOpenResult>;
  stream(start: StreamStart): AsyncIterable<Batch>;
  /** Returns the groups each batch closes; an open group waits for later batches. */
  grouper(t0: OplogTs): { push(batch: Batch): readonly Group[] };
  readonly applier: { apply(group: Group): Promise<unknown> };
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

/** The code a thrown value halts the bridge with. Never derived from a message. */
function haltCode(error: unknown): string {
  const name = field(error, "name");
  const code = field(error, "code");
  if (typeof name === "string" && CODED_ERRORS.has(name) && typeof code === "string") {
    return CODE.test(code) ? code : UNEXPECTED;
  }
  const codeName = field(error, "codeName");
  if (name === "MongoServerError" && typeof codeName === "string" && CODE.test(codeName)) return codeName;
  return UNEXPECTED;
}

/** A server error that only a re-seed recovers from. Never derived from a message. */
function needsReseed(error: unknown): boolean {
  const codeName = field(error, "codeName");
  return field(error, "name") === "MongoServerError" && typeof codeName === "string" && RESEED_CODE_NAMES.has(codeName);
}

function errorName(error: unknown): string {
  const name = field(error, "name");
  return typeof name === "string" && ERROR_NAME.test(name) ? name : "a non-Error value";
}

function printableCode(code: string | null): string {
  if (code === null) return "no reason recorded";
  return CODE.test(code) ? code : "(reason not printable)";
}

function formatTs(ts: OplogTs): string {
  return `Timestamp(${ts.t}, ${ts.i})`;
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
      bounds = parseArchiveMeta(json);
    }
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    // ConfigError messages are value-free by construction (src/config.ts).
    err(`${error.code}: ${error.message}`);
    return EXIT.USAGE;
  }

  let ports: Ports<Batch, Group>;
  try {
    ports = await deps.connect(config);
  } catch (error) {
    err(`could not connect or prepare the targets (${errorName(error)}); no checkpoint was read or written`);
    return EXIT.HALTED;
  }

  let batches = 0;
  let groups = 0;
  try {
    const state = await ports.store.load();

    if (config.command === "init") {
      if (state !== null) {
        err(`refusing to init (already-initialised): the checkpoint store is ${state.state}; nothing was written`);
        return EXIT.USAGE;
      }
      await ports.store.init(bounds!);
      out(`initialised: start ${formatTs(bounds!.startAt)}, T0 ${formatTs(bounds!.t0)}`);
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
      err(`the checkpoint store is HALTED (${printableCode(state.reason)}); fix the cause, then clear the halt`);
      return EXIT.HALTED;
    }

    const start: StreamStart =
      state.token !== null ? { kind: "resume", token: state.token } : { kind: "archive", startAt: state.startAt };

    const verdict = await ports.preOpen(start);
    if (!verdict.ok) {
      const code = CODE.test(verdict.code) ? verdict.code : UNEXPECTED;
      if (verdict.reseed) {
        await ports.store.markReseedRequired(code);
        err(`pre-open check failed (${code}); marked RESEED_REQUIRED and opened no stream`);
        return EXIT.RESEED_REQUIRED;
      }
      await ports.store.markHalted(code);
      err(`pre-open check failed (${code}); marked HALTED and opened no stream`);
      return EXIT.HALTED;
    }

    out(start.kind === "resume" ? "resuming from the stored token" : `starting at the archive start ${formatTs(start.startAt)}`);
    const grouper = ports.grouper(state.t0);
    for await (const batch of ports.stream(start)) {
      batches += 1;
      for (const group of grouper.push(batch)) {
        await ports.applier.apply(group);
        groups += 1;
      }
    }
    // A group still open here was never committed, so the stored token
    // replays it on the next run.
    out(`the stream ended after ${batches} batches; ${groups} groups applied`);
    return EXIT.OK;
  } catch (error) {
    const code = haltCode(error);
    const ns = field(error, "ns");
    const where = typeof ns === "string" && NAMESPACE.test(ns) ? ` in ${ns}` : "";
    const progress = `after ${batches} batches; ${groups} groups applied`;
    if (needsReseed(error)) {
      try {
        await ports.store.markReseedRequired(code);
        err(`the resume point is lost (${code}); marked RESEED_REQUIRED ${progress}; re-seed from a fresh archive (plan §7.3)`);
      } catch (markError) {
        err(
          `the resume point is lost (${code}) ${progress}; ` +
            `marking the store RESEED_REQUIRED failed (${errorName(markError)})`,
        );
      }
      return EXIT.RESEED_REQUIRED;
    }
    try {
      await ports.store.markHalted(code);
      err(`halted (${code})${where} ${progress}`);
    } catch (markError) {
      err(`halted (${code})${where} ${progress}; marking the store HALTED failed (${errorName(markError)})`);
    }
    return EXIT.HALTED;
  } finally {
    await ports.close().catch((error: unknown) => {
      err(`closing the connections failed (${errorName(error)})`);
    });
  }
}
