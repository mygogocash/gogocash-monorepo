// The reverse mirror's consumer (#3016 V2 and V3; plan section 8.1,
// ADR-0002): one consumer copies the PG-owned field groups that
// sync.mirror_outbox names back to Mongo, so a rollback stays lossless (I5b,
// I8).
//
// One batch is one Postgres transaction:
//
//   BEGIN
//   SET TRANSACTION ISOLATION LEVEL REPEATABLE READ
//   SET LOCAL idle_in_transaction_session_timeout, statement_timeout
//   LOCK TABLE sync.mirror_consumer IN EXCLUSIVE MODE NOWAIT   -- 55P03: consumer-busy
//   SELECT state FROM sync.mirror_consumer                     -- the snapshot starts here;
//                                                                 HALTED: consumer-halted (V3)
//   SELECT the outbox, ORDER BY xid, seq LIMIT the batch's limit
//   SELECT the PG-owned groups, then each document through its codec
//   per document: INSERT its intent into sync.mirror_writes on a session
//     of its own (V4), SELECT 1 (the session is alive), then one Mongo
//     write acknowledged with w:'majority', j:true; a write refused with
//     E11000 is retried after the others, in rounds while a round writes one
//   DELETE exactly the outbox rows read, by seq
//   COMMIT
//
// - The lock comes before the snapshot. LOCK, like SET, takes no snapshot,
//   so a REPEATABLE READ snapshot starts at the first SELECT, after the lock
//   is held. (A SELECT pg_try_advisory_xact_lock() would start the snapshot
//   before the lock, and a consumer that waited behind another would write
//   that stale snapshot over the other's newer state.)
// - No watermark. seq has gaps and a lower xid can commit after a higher one,
//   so the consumer deletes the rows it read, by seq, and nothing else. A row
//   enqueued after the snapshot is never touched and is read by a later batch.
// - At least once. A crash between a Mongo write and COMMIT leaves the rows;
//   the next batch rewrites the same or a newer state, and every write is
//   idempotent (an upsert to the snapshot's image, or a delete).
// - Unique moves. Every image comes from the one snapshot, so a document can
//   take a unique value that a document written after it releases. Its
//   E11000 sends it behind the round's other writes, and the retry lands once
//   the holder is written. When a full batch's last round is all E11000, the
//   holder's first row may lie past the limit, so the batch rolls back and
//   runs again in a fresh transaction with twice the rows, up to
//   maxBatchSize (V3). A swap, a value nothing within the cap releases, or a
//   batch that is not full still rejects (ADR-0002, Unique values that move).
// - HALTED stops a batch before it reads the outbox (V3). The state SELECT is
//   the batch's first snapshot statement, after the lock, so a mark committed
//   before the lock is always seen, and none commits during the batch (the
//   mark's UPDATE waits for the EXCLUSIVE lock). The consumer never writes the
//   state itself: the runner (./runner.ts) classifies a rejection
//   (./classify.ts) and marks the halt (./state.ts).
// - Fail closed, before any write. Every document in the batch is planned
//   first; a row whose group is not PG-owned in the snapshot, an unconfigured
//   namespace or group, an extras-owning group under partial ownership, a
//   document that does not survive a JS roundtrip or a doc_id that does not
//   name exactly one _id rejects the batch with nothing written and every
//   row kept. A refused row stays as evidence (ADR-0002, rollback step 3).
// - Value-free errors. Every failure is a ReverseError carrying a code, a
//   namespace and a number, SQLSTATE, group or class name; no Postgres or
//   Mongo message is kept.
// - Write-ahead intents (V4). Given `intents`, each write's rows go into
//   sync.mirror_writes (./echo/ledger.ts) before the write is sent: one
//   INSERT per write, on a session of its own that commits it at once, never
//   in the batch's transaction, which commits only after every write. So an
//   echo, however fast, finds its row, and a write whose batch then rolls
//   back still has one; without it the echo would look stray. A write's rows
//   are the groups it covers (an update's outbox groups, a replace's every
//   group, a delete's every PG-owned group), each with the keyed hash of
//   what it writes there (./echo/paths-hash.ts). The hashes are computed
//   while planning, so a write that cannot be hashed rejects the batch
//   before any write, and no write is sent without its intent committed.
//   A write re-sent within one consumeBatch (an E11000 round, a grown batch)
//   records only the rows its echo cannot match among those already there
//   (record, below): an update's echo names only the groups it changed, so
//   a group whose hash its key last recorded keeps that row; a replace's or
//   delete's names every group it covers, so it keeps every row when it is
//   re-sent exactly, and otherwise only a row of equal hash that no landed
//   write has carried, since a landed write's echo has marked that row. A
//   second row for a write that changes nothing in Mongo would wait for an
//   echo that never comes; a missing one would make the echo a stray. A
//   failed write keeps its intent, so the lost-write scan reports it after
//   60 s. The intent comes before the session check: a process that pauses
//   past the check and sends its write after another consumer has written a
//   newer image has an older row, which the newer image's echo marks, so
//   the late write's own echo matches no row and is a stray write (V5,
//   ADR-0002).
//
// Not here: matching echoes and the lost-write scan (the forward side and
// the wiring slice, ./echo/ledger.ts), the stray-write detector (V5,
// ./stray/), ownership writes and the flip and rollback planners (V6),
// erasure ordering (V7). Nothing skips or dead-letters a row: a halt is
// fixed forward, then cleared.
// Nothing here is wired into main.ts yet; the wiring slice constructs a
// consumer with the bridge_reverse Postgres role (SELECT on the mirrored
// tables and sync.ownership, SELECT and DELETE on sync.mirror_outbox, SELECT
// and UPDATE on sync.mirror_consumer, INSERT on sync.mirror_writes for the
// intents; the consumer names only ns, doc_id, field_group and paths_hash,
// but ../flip/grants.ts grants INSERT on the whole table, see ADR-0002), the
// injected paths hasher, and a Mongo client authenticated as bridge_reverse.

import { createHash } from "node:crypto";

import { BSON } from "mongodb";

import { SqlError, type SqlClient, type SqlQueryable } from "../sql/client.ts";
import type { ReverseCodec } from "./codec.ts";
import { recordIntent, type WriteIntent } from "./echo/ledger.ts";
import type { PathsHasher } from "./echo/paths-hash.ts";
import type { MirrorSpec } from "./enqueue-trigger.ts";
import { writeErrorOf, type ReverseTarget, type WriteResult } from "./mongo-writer.ts";
import { projectOp, ReverseError, type MongoOp } from "./project.ts";

export { ReverseError } from "./project.ts";

/** One mirrored namespace: its capture spec, each group's Mongo paths, and its codec. */
export interface ReverseNamespace {
  /** The V1 capture spec; its ns and group names are what the outbox holds. */
  readonly mirror: MirrorSpec;
  /** Per group of `mirror`, the top-level Mongo fields its columns hold. */
  readonly paths: Readonly<Record<string, readonly string[]>>;
  readonly codec: ReverseCodec;
}

/** Test seams. A hook's throw rejects the batch (consumer-failed), and the transaction rolls back. */
export interface ConsumerHooks {
  /** Before each Mongo write is sent (a retry included), once its intent is committed. */
  readonly beforeMongoWrite?: (op: MongoOp) => Promise<void> | void;
  /** After each acknowledged Mongo write, before the outbox delete. */
  readonly afterMongoWrite?: (op: MongoOp) => Promise<void> | void;
  /** After the outbox delete, before COMMIT. */
  readonly beforeCommit?: () => Promise<void> | void;
}

/** Where each write's intent goes (V4): sync.mirror_writes, through ./echo/ledger.ts recordIntent. */
export interface ReverseIntents {
  /**
   * A client whose statements run outside the batch's transaction, each
   * committing on its own: another pool, or the batch's pg pool when it has
   * a second connection free (max 2 or more). Never the batch's connection
   * (a one-connection pool or PGlite would wait on the batch itself).
   */
  readonly sql: SqlClient;
  /** The keyed paths hasher (./echo/paths-hash.ts), built from the injected key; the consumer never makes one. */
  readonly hasher: PathsHasher;
}

export interface ReverseConsumerOptions {
  readonly sql: SqlClient;
  readonly target: ReverseTarget;
  readonly namespaces: readonly ReverseNamespace[];
  /** Outbox rows per batch (default 100). */
  readonly batchSize?: number;
  /**
   * The batch transaction's idle_in_transaction_session_timeout and
   * statement_timeout (default 60 s): a consumer that hangs, between
   * statements or inside one, loses its transaction and its lock instead of
   * holding them. The consumer checks its session before each Mongo write,
   * so the longest idle gap is one write: this must exceed the writer's
   * timeoutMS.
   */
  readonly idleInTransactionTimeoutMs?: number;
  /**
   * The most rows one batch may grow to (default 1_000, or batchSize when that
   * is larger; at least batchSize, at most 10_000). A full batch whose last
   * round of writes is all E11000 may only lack the value's holder, whose
   * first row lies past the limit: the batch rolls back and runs again in a
   * fresh transaction with twice the rows, up to this cap (V3).
   */
  readonly maxBatchSize?: number;
  /**
   * Records a write-ahead intent per write (V4). The wiring slice must pass
   * it: without it nothing is recorded, as in V2 and V3, so no echo can
   * match and no lost write is found.
   */
  readonly intents?: ReverseIntents;
  readonly hooks?: ConsumerHooks;
}

export interface BatchCounts {
  /** Outbox rows read, and so deleted. */
  readonly rows: number;
  /** Mongo writes: one per document. */
  readonly documents: number;
  readonly updated: number;
  readonly replaced: number;
  /** Updates and replaces that inserted the document. */
  readonly upserted: number;
  readonly deleted: number;
  /** Deletes of a document Mongo no longer held: an idempotent success. */
  readonly deletedAbsent: number;
}

export interface DrainResult extends BatchCounts {
  readonly batches: number;
  /** True when the last batch read no rows; false when maxBatches stopped it first. */
  readonly drained: boolean;
}

export interface ReverseConsumer {
  /** One batch; resolves with what it wrote, or rejects with a ReverseError and keeps every row. */
  consumeBatch(): Promise<BatchCounts>;
  /** Batches until one reads no rows, at most `maxBatches`; stops at the first error (rollback step 2). */
  drain(options: { readonly maxBatches: number }): Promise<DrainResult>;
}

export type ReverseSpecErrorCode =
  | "ns-shape"
  | "ns-duplicate"
  | "paths-missing"
  | "group-unknown"
  | "path-invalid"
  | "path-in-two-groups"
  | "batch-size"
  | "idle-timeout"
  | "max-batch-size"
  | "max-batches"
  /** The runner's idleMs (./runner.ts) is not an integer from 50 ms to 1 h. */
  | "idle-ms";

/** A configuration the consumer, or its runner, refuses at construction. The message is the code and identifiers only. */
export class ReverseSpecError extends Error {
  readonly code: ReverseSpecErrorCode;

  constructor(code: ReverseSpecErrorCode, detail: string) {
    super(`${code} ${detail}`);
    this.name = "ReverseSpecError";
    this.code = code;
  }
}

/** `db.collection`, as V1's generator checks it. */
const NS_SHAPE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_.-]+$/;
/** The columns that carry a document's undeclared keys (D1 extras). */
const EXTRAS_COLUMNS: ReadonlySet<string> = new Set(["_extra_ejson", "_extra", "_extra_bson"]);
const DEFAULT_BATCH = 100;
const DEFAULT_MAX_BATCH = 1_000;
const MAX_BATCH = 10_000;
const DEFAULT_IDLE_MS = 60_000;
const LOCK_NOT_AVAILABLE = "55P03";
/** Mongo's code for a write a unique index refused. */
const DUPLICATE_KEY = 11000;

const duplicateKey = (error: ReverseError) => error.code === "mongo-write-failed" && error.detail === DUPLICATE_KEY;

/**
 * Thrown inside a batch's transaction, so that it rolls back, when a full
 * batch's last round was all E11000 and the batch may grow. Never leaves
 * consumeBatch.
 */
class GrowBatch extends Error {
  constructor() {
    super("grow-batch");
    this.name = "GrowBatch";
  }
}

interface Configured {
  readonly ns: string;
  readonly codec: ReverseCodec;
  /** Every group of the spec, in spec order. */
  readonly groups: readonly string[];
  readonly paths: ReadonlyMap<string, readonly string[]>;
  /** Groups holding an extras column. */
  readonly extras: ReadonlySet<string>;
}

/** A top-level field the consumer may $set or $unset by name. */
function validPath(path: unknown): path is string {
  return (
    typeof path === "string" &&
    path !== "" &&
    path !== "_id" &&
    path !== "__proto__" &&
    !path.startsWith("$") &&
    !path.includes(".") &&
    !path.includes("\u0000")
  );
}

function configure(namespaces: readonly ReverseNamespace[]): Map<string, Configured> {
  const byNs = new Map<string, Configured>();
  for (const { mirror, paths, codec } of namespaces) {
    if (typeof mirror.ns !== "string" || !NS_SHAPE.test(mirror.ns)) throw new ReverseSpecError("ns-shape", "namespace");
    if (byNs.has(mirror.ns)) throw new ReverseSpecError("ns-duplicate", mirror.ns);
    const groups = mirror.groups.map((group) => group.name);
    for (const group of Object.keys(paths)) {
      if (!groups.includes(group)) throw new ReverseSpecError("group-unknown", `${mirror.ns} ${group}`);
    }
    const owner = new Map<string, string>();
    const byGroup = new Map<string, readonly string[]>();
    for (const group of groups) {
      const list = Object.hasOwn(paths, group) ? paths[group]! : [];
      if (list.length === 0) throw new ReverseSpecError("paths-missing", `${mirror.ns} ${group}`);
      for (const path of list) {
        if (!validPath(path)) throw new ReverseSpecError("path-invalid", `${mirror.ns} ${group}`);
        if (owner.has(path)) throw new ReverseSpecError("path-in-two-groups", `${mirror.ns} ${group}`);
        owner.set(path, group);
      }
      byGroup.set(group, [...list]);
    }
    byNs.set(mirror.ns, {
      ns: mirror.ns,
      codec,
      groups,
      paths: byGroup,
      extras: new Set(
        mirror.groups.filter((group) => group.columns.some((column) => EXTRAS_COLUMNS.has(column))).map((group) => group.name),
      ),
    });
  }
  return byNs;
}

function boundedInteger(value: number, min: number, max: number): boolean {
  return Number.isInteger(value) && value >= min && value <= max;
}

interface OutboxRow extends Record<string, unknown> {
  readonly seq: bigint;
  readonly ns: string;
  readonly doc_id: string;
  readonly field_group: string;
}

/** One document's outbox rows, in the order of its first (xid, seq) row. */
interface PendingDocument {
  readonly ns: string;
  readonly docId: string;
  /** Distinct groups, in first-seen order. */
  readonly groups: string[];
}

/** A document's write and its intent rows: one per group it covers, none without `intents`. */
interface Planned {
  readonly op: MongoOp;
  /** The ns and doc_id, which key the document's last sent write in Recorded. */
  readonly doc: string;
  readonly intents: readonly WriteIntent[];
  /**
   * A replace's document bytes as their SHA-256 in hex, or "delete": a
   * replace or delete re-sent exactly as its document's last one changes
   * nothing in Mongo once that one has landed. Null for an update, and
   * without `intents`.
   */
  readonly sent: string | null;
}

/** What one consumeBatch has recorded, across its E11000 rounds and growth attempts (V4). */
interface Recorded {
  /** Per intent key, the hash of its last row and whether a write carrying that row has landed since. */
  readonly rows: Map<string, { readonly hash: string; landed: boolean }>;
  /** Per document, its last write's Planned.sent: a replace's digest or "delete"; none after an update. */
  readonly sent: Map<string, string>;
}

/** A class name such as TypeError: an identifier, never a value. */
const CLASS_NAME = /^[A-Za-z][A-Za-z0-9]{0,63}$/;
/** A data-model error code such as presence-mismatch, or a ReverseError code. */
const ERROR_CODE = /^[a-z][a-z0-9-]{0,63}$/;

/**
 * sql-failed with the statement's SQLSTATE or, for a failure that did not
 * come from the server, its transport code (ECONNRESET,
 * DEPTH_ZERO_SELF_SIGNED_CERT; #3229), or neither: a value-free code that the
 * classifier reads (./classify.ts).
 */
function sqlFailedOf(error: SqlError, ns: string | null): ReverseError {
  return new ReverseError("sql-failed", ns, error.sqlState ?? error.transport);
}

/** The value-free ReverseError for anything a batch threw. */
function reverseErrorOf(error: unknown): ReverseError {
  if (error instanceof ReverseError) return error;
  if (error instanceof SqlError) return sqlFailedOf(error, null);
  const name = typeof error === "object" && error !== null ? (error as { name?: unknown }).name : undefined;
  return new ReverseError("consumer-failed", null, typeof name === "string" && CLASS_NAME.test(name) ? name : null);
}

/**
 * A codec failure, value-free: its ReverseError with the namespace, a
 * SQLSTATE, or a data-model code. A SqlError with no SQLSTATE did not come
 * from the server (the connection was lost or refused), so it is sql-failed,
 * which retries, rather than a refusal; a SQLSTATE stays the codec's, and a
 * transient one (a lock or statement timeout, say) retries too.
 */
function codecErrorOf(error: unknown, ns: string, fallback: "codec-failed" | "key-invalid"): ReverseError {
  if (error instanceof ReverseError) return new ReverseError(error.code, ns, error.detail);
  if (error instanceof SqlError) return error.sqlState === null ? sqlFailedOf(error, ns) : new ReverseError(fallback, ns, error.sqlState);
  const code = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
  return new ReverseError(fallback, ns, typeof code === "string" && ERROR_CODE.test(code) ? code : null);
}

/**
 * A failure hashing or recording an intent, value-free, with the namespace:
 * the INSERT's sql-failed (a SQLSTATE, a transport code, or neither), or
 * consumer-failed with the class name (an EchoError, whose code may name a
 * shape but never a value).
 */
function intentErrorOf(error: unknown, ns: string): ReverseError {
  if (error instanceof SqlError) return sqlFailedOf(error, ns);
  const failed = reverseErrorOf(error);
  return new ReverseError(failed.code, ns, failed.detail);
}

const intentKey = (intent: WriteIntent) => `${intent.ns}\u0000${intent.docId}\u0000${intent.group}`;
const hexOf = (hash: Uint8Array) => Buffer.from(hash).toString("hex");

/** What Planned.sent compares: a replace's document bytes, as one digest rather than a copy per document. */
const sentOf = (op: MongoOp) =>
  op.kind === "update"
    ? null
    : op.kind === "replace"
      ? createHash("sha256").update(BSON.serialize(op.document)).digest("hex")
      : "delete";

const zero = () => ({ rows: 0, documents: 0, updated: 0, replaced: 0, upserted: 0, deleted: 0, deletedAbsent: 0 });

function tally(counts: ReturnType<typeof zero>, result: WriteResult): void {
  counts.documents += 1;
  if (result.kind === "delete") {
    if (result.deleted > 0) counts.deleted += 1;
    else counts.deletedAbsent += 1;
    return;
  }
  if (result.kind === "update") counts.updated += 1;
  else counts.replaced += 1;
  if (result.upserted) counts.upserted += 1;
}

export function createReverseConsumer(options: ReverseConsumerOptions): ReverseConsumer {
  const { sql, target, intents, hooks } = options;
  const byNs = configure(options.namespaces);
  const batchSize = options.batchSize ?? DEFAULT_BATCH;
  if (!boundedInteger(batchSize, 1, MAX_BATCH)) throw new ReverseSpecError("batch-size", String(batchSize));
  const maxBatchSize = options.maxBatchSize ?? Math.max(DEFAULT_MAX_BATCH, batchSize);
  if (!boundedInteger(maxBatchSize, batchSize, MAX_BATCH)) throw new ReverseSpecError("max-batch-size", String(maxBatchSize));
  const idleMs = options.idleInTransactionTimeoutMs ?? DEFAULT_IDLE_MS;
  if (!boundedInteger(idleMs, 1_000, 3_600_000)) throw new ReverseSpecError("idle-timeout", String(idleMs));

  /** The PG-owned groups per namespace, from the batch's snapshot. */
  async function pgOwned(tx: SqlQueryable): Promise<Map<string, Set<string>>> {
    const { rows } = await tx.query<{ ns: string; field_group: string }>(
      "SELECT ns, field_group FROM sync.ownership WHERE owner = 'pg'",
    );
    const owned = new Map<string, Set<string>>();
    for (const row of rows) {
      let groups = owned.get(row.ns);
      if (groups === undefined) {
        groups = new Set();
        owned.set(row.ns, groups);
      }
      groups.add(row.field_group);
    }
    return owned;
  }

  /** The document's one write, after every fail-closed check. */
  async function plan(tx: SqlQueryable, doc: PendingDocument, owned: Map<string, Set<string>>): Promise<MongoOp> {
    const config = byNs.get(doc.ns);
    // The ns comes from the outbox; it is reported only when it is shaped like one.
    if (config === undefined) throw new ReverseError("ns-unconfigured", NS_SHAPE.test(doc.ns) ? doc.ns : null);
    const pg = owned.get(doc.ns) ?? new Set<string>();
    for (const group of doc.groups) {
      if (!config.paths.has(group)) throw new ReverseError("group-unknown", doc.ns);
      if (!pg.has(group)) throw new ReverseError("group-not-pg-owned", doc.ns, group);
    }

    let key: unknown;
    try {
      key = config.codec.key(doc.docId);
    } catch (error) {
      throw codecErrorOf(error, doc.ns, "key-invalid");
    }
    let bytes: Uint8Array | null;
    try {
      bytes = await config.codec.read(tx, doc.docId);
    } catch (error) {
      throw codecErrorOf(error, doc.ns, "codec-failed");
    }
    if (bytes === null) return projectOp({ ns: doc.ns, key, bytes, paths: [] });

    const whole = config.groups.every((group) => pg.has(group));
    if (!whole) {
      // An extras group's undeclared keys are not in its paths, so a partial
      // write could not $unset a removed one without reading Mongo (#3026).
      for (const group of doc.groups) {
        if (config.extras.has(group)) throw new ReverseError("extras-group-partial", doc.ns, group);
      }
    }
    // The written groups' paths, in spec order.
    const paths = whole
      ? "all"
      : config.groups.filter((group) => doc.groups.includes(group)).flatMap((group) => config.paths.get(group)!);
    return projectOp({ ns: doc.ns, key, bytes, paths });
  }

  /**
   * The rows of `op`'s intent, each with the hash of what the write puts in
   * its group: an update covers its outbox groups, a replace every group,
   * and a delete every PG-owned group, which is what the forward side sees
   * a delete event remove (../apply/ownership.ts OwnedEvent).
   */
  function intentsOf(doc: PendingDocument, op: MongoOp, pg: ReadonlySet<string>): WriteIntent[] {
    if (intents === undefined) return [];
    const config = byNs.get(doc.ns)!;
    const covered =
      op.kind === "delete"
        ? config.groups.filter((group) => pg.has(group))
        : op.kind === "replace"
          ? config.groups
          : config.groups.filter((group) => doc.groups.includes(group));
    try {
      return covered.map((group) => {
        const row = { ns: doc.ns, docId: doc.docId, group };
        return { ...row, hash: intents.hasher.hash({ ...row, paths: config.paths.get(group)! }, { kind: "op", op }) };
      });
    } catch (error) {
      throw intentErrorOf(error, doc.ns);
    }
  }

  /**
   * Commits the rows of the planned write's intent that its echo needs and
   * no earlier row of this consumeBatch can give it, on the intents session.
   * A write re-sent (an E11000 round, a grown batch) keeps a row when:
   * - it is a replace or a delete sent exactly as its document's last write:
   *   every row. If that write landed, this one changes nothing in Mongo and
   *   has no echo; if it was refused, its rows are still unechoed, and this
   *   one's echo matches them;
   * - it is an update, and the row's key last recorded an equal hash. Its
   *   echo names only the groups whose paths it changed, so an equal group
   *   has none if the last write landed, and matches its unechoed row if
   *   that was refused;
   * - it is a changed replace or delete, and the key last recorded an equal
   *   hash that no landed write has carried. Its echo names every group it
   *   covers, and a landed write's echo has already marked that row.
   */
  async function record({ op, doc, intents: rows, sent }: Planned, recorded: Recorded): Promise<void> {
    if (intents === undefined) return;
    const resent = sent !== null && recorded.sent.get(doc) === sent;
    const fresh = resent
      ? []
      : rows.filter((row) => {
          const last = recorded.rows.get(intentKey(row));
          if (last === undefined || last.hash !== hexOf(row.hash)) return true;
          return op.kind !== "update" && last.landed;
        });
    if (fresh.length > 0) {
      try {
        await recordIntent(intents.sql, fresh);
      } catch (error) {
        throw intentErrorOf(error, op.ns);
      }
    }
    for (const row of fresh) recorded.rows.set(intentKey(row), { hash: hexOf(row.hash), landed: false });
    if (sent === null) recorded.sent.delete(doc);
    else recorded.sent.set(doc, sent);
  }

  /** After the planned write landed: its rows are carried, so its echo, if any, marks them. */
  function landed({ intents: rows }: Planned, recorded: Recorded): void {
    for (const row of rows) {
      const last = recorded.rows.get(intentKey(row));
      if (last !== undefined) last.landed = true;
    }
  }

  async function write(op: MongoOp): Promise<WriteResult> {
    try {
      return await target.write(op);
    } catch (error) {
      throw writeErrorOf(error, op.ns);
    }
  }

  async function batch(tx: SqlQueryable, limit: number, recorded: Recorded): Promise<BatchCounts> {
    await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    // SET takes no parameters; idleMs is a checked integer. One bound for
    // every statement (a codec read blocked behind DDL) and every idle gap.
    await tx.query(`SET LOCAL idle_in_transaction_session_timeout = ${idleMs}`);
    await tx.query(`SET LOCAL statement_timeout = ${idleMs}`);
    try {
      await tx.query("LOCK TABLE sync.mirror_consumer IN EXCLUSIVE MODE NOWAIT");
    } catch (error) {
      if (error instanceof SqlError && error.sqlState === LOCK_NOT_AVAILABLE) throw new ReverseError("consumer-busy");
      throw error;
    }

    // The first statement that takes a snapshot: everything below reads it,
    // and a HALTED row stops the batch before it reads the outbox (V3).
    const state = await tx.query<{ state: string; halt_code: string | null }>(
      "SELECT state, halt_code FROM sync.mirror_consumer WHERE id = 1",
    );
    const consumer = state.rows[0];
    if (consumer === undefined) throw new ReverseError("consumer-state-missing");
    if (consumer.state !== "RUNNING") {
      const code = consumer.halt_code;
      throw new ReverseError("consumer-halted", null, typeof code === "string" && ERROR_CODE.test(code) ? code : null);
    }

    const { rows } = await tx.query<OutboxRow>(
      "SELECT seq, ns, doc_id, field_group FROM sync.mirror_outbox ORDER BY xid, seq LIMIT $1",
      [limit],
    );
    if (rows.length === 0) return zero();
    const owned = await pgOwned(tx);

    const documents = new Map<string, PendingDocument>();
    for (const row of rows) {
      const id = `${row.ns}\u0000${row.doc_id}`;
      let doc = documents.get(id);
      if (doc === undefined) {
        doc = { ns: row.ns, docId: row.doc_id, groups: [] };
        documents.set(id, doc);
      }
      if (!doc.groups.includes(row.field_group)) doc.groups.push(row.field_group);
    }
    const planned: Planned[] = [];
    for (const [id, doc] of documents) {
      const op = await plan(tx, doc, owned);
      // A replace's document serializes back to exactly the codec's bytes (projectOp).
      const sent = intents === undefined ? null : sentOf(op);
      planned.push({ op, doc: id, intents: intentsOf(doc, op, owned.get(doc.ns) ?? new Set()), sent });
    }

    const counts = zero();
    // Each document gets its image from one snapshot, so a unique value it
    // takes from another document of the batch is free in Mongo only once
    // that document is written, whichever was changed first. A write a unique
    // index refuses waits for the round's other writes and is retried, in
    // order, in rounds; a round that writes nothing rejects with its first
    // refusal. That ends a cycle (a swap) and a value no write of the batch
    // releases. Every round but the last writes at least one document, so a
    // batch of n documents runs at most n rounds.
    //
    // A full batch may only lack the holder, whose first row lies past the
    // limit. Then the transaction rolls back (GrowBatch) and consumeBatch
    // runs it again with twice the rows, up to maxBatchSize (V3). A batch
    // that is not full, or at the cap, rejects with the E11000.
    let pending = planned;
    while (pending.length > 0) {
      const refused: { readonly entry: Planned; readonly error: ReverseError }[] = [];
      for (const entry of pending) {
        const { op } = entry;
        // Write-ahead (V4): the intent commits before the session check, so
        // a write sent late, after a pause past the check, has a row older
        // than any newer consumer's.
        await record(entry, recorded);
        await hooks?.beforeMongoWrite?.(op);
        // The session must still hold the lock before each write: a session
        // killed for idling has released it, and another consumer may already
        // have written a newer snapshot. It also keeps the idle gap to one write.
        await tx.query("SELECT 1");
        let result: WriteResult;
        try {
          result = await write(op);
        } catch (error) {
          if (!(error instanceof ReverseError) || !duplicateKey(error)) throw error;
          refused.push({ entry, error });
          continue;
        }
        landed(entry, recorded);
        tally(counts, result);
        await hooks?.afterMongoWrite?.(op);
      }
      if (refused.length === pending.length) {
        if (rows.length === limit && limit < maxBatchSize) throw new GrowBatch();
        throw refused[0]!.error;
      }
      pending = refused.map(({ entry }) => entry);
    }

    const seqs = rows.map((row) => String(row.seq));
    const deleted = await tx.query<{ seq: bigint }>(
      "DELETE FROM sync.mirror_outbox WHERE seq = ANY($1::text[]::bigint[]) RETURNING seq",
      [seqs],
    );
    if (deleted.rows.length !== seqs.length) throw new ReverseError("outbox-changed", null, deleted.rows.length);
    await hooks?.beforeCommit?.();
    counts.rows = seqs.length;
    return counts;
  }

  async function consumeBatch(): Promise<BatchCounts> {
    // At most ceil(log2(maxBatchSize / batchSize)) + 1 transactions, each
    // with a fresh lock, state check and snapshot. The intents they record
    // outlive each rollback, and so do the writes that landed, so a grown
    // batch re-sending a write keeps the rows its echo can still match (V4).
    let limit = batchSize;
    const recorded: Recorded = { rows: new Map(), sent: new Map() };
    for (;;) {
      try {
        return await sql.transaction((tx) => batch(tx, limit, recorded));
      } catch (error) {
        if (error instanceof GrowBatch) {
          limit = Math.min(limit * 2, maxBatchSize);
          continue;
        }
        throw reverseErrorOf(error);
      }
    }
  }

  return {
    consumeBatch,
    async drain({ maxBatches }) {
      if (!boundedInteger(maxBatches, 1, Number.MAX_SAFE_INTEGER)) {
        throw new ReverseSpecError("max-batches", String(maxBatches));
      }
      const total = zero();
      for (let batches = 1; batches <= maxBatches; batches += 1) {
        const counts = await consumeBatch();
        for (const name of Object.keys(total) as (keyof typeof total)[]) total[name] += counts[name];
        if (counts.rows === 0) return { ...total, batches, drained: true };
      }
      return { ...total, batches: maxBatches, drained: false };
    },
  };
}
