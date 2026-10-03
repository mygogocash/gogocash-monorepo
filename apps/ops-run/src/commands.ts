/**
 * The one place that decides which MongoDB commands ops-run may send.
 *
 * Every step talks to the database through the guarded `OpsDb` built here,
 * so a dry-run, a refusal path, `plan` and `verify` can only ever read:
 * a write outside the apply phase is refused before it reaches the driver,
 * and anything not on either list is refused in every phase. The lists are
 * deliberately short; a new step that needs another command adds it here,
 * in review, rather than reaching around the guard.
 *
 * The guard classifies what the driver will put on the wire, not the object
 * a step handed it: BSON encodes a `Map` as a document and replaces any value
 * that has a `toBSON()` with its result, so a JavaScript object can look like
 * a read and still encode as `$merge`, `$out` or another command. The guard
 * therefore encodes the command, decodes it again, classifies the decoded
 * copy and sends that copy, so the classified document is the sent document.
 *
 * The server's own `local` and `config` databases get no allowlist of command
 * names at all: only the fixed reads built below, matched byte for byte, so a
 * wider projection, another sort or another collection is refused there.
 */
import { BSON } from "mongodb";

import type { CommandDocument, CommandReply, DatabaseName, OpsDb } from "./types.ts";

const READ_COMMANDS: ReadonlySet<string> = new Set([
  "listCollections",
  "listDatabases",
  "count",
  "aggregate",
  "find",
  "usersInfo",
  "rolesInfo",
  "getClusterParameter",
  "getParameter",
  "serverStatus",
  "replSetGetStatus",
  "hello",
  "ping",
  "getCmdLineOpts",
]);

/** Each write command and the only database it may run on. */
const WRITE_COMMANDS: ReadonlyMap<string, DatabaseName> = new Map<string, DatabaseName>([
  ["collMod", "target"],
  ["update", "target"],
  ["replSetResizeOplog", "admin"],
  ["setClusterParameter", "admin"],
]);

/**
 * Bounds each read on `local` and `config`. The oplog edge reads return at
 * once; the pre-image read scans its collection, and oplog-window reports a
 * timeout there as an unknown age rather than halting.
 */
export const SERVER_READ_MAX_TIME_MS = 60_000;

/**
 * The first (`order` 1) or last (-1) oplog entry, timestamp only, for the
 * oplog-window check. The oplog's `$natural` order is insertion order, so each
 * read returns one entry without scanning.
 */
export function oplogEdgeRead(order: 1 | -1): CommandDocument {
  return {
    find: "oplog.rs",
    filter: {},
    projection: { _id: 0, ts: 1 },
    sort: { $natural: order },
    limit: 1,
    singleBatch: true,
    maxTimeMS: SERVER_READ_MAX_TIME_MS,
  };
}

/**
 * The oldest change stream pre-image, timestamp only, for the oplog-window
 * check. The projection returns `_id.ts` as `ts`, never `preImage`. The
 * collection is clustered by `{nsUUID, ts, applyOpsIndex}`, so its natural
 * order is oldest-first per collection, not overall: finding the oldest across
 * collections is one collection scan with a top-1 sort (explain on 8.0.28:
 * COLLSCAN, then SORT with limitAmount 1), bounded by maxTimeMS. Its result is
 * reported, never judged, so a timeout costs the age and not the verdict.
 */
export function oldestPreImageRead(): CommandDocument {
  return {
    find: "system.preimages",
    filter: {},
    projection: { _id: 0, ts: "$_id.ts" },
    sort: { "_id.ts": 1 },
    limit: 1,
    singleBatch: true,
    maxTimeMS: SERVER_READ_MAX_TIME_MS,
  };
}

/** The encoded form of every command allowed on the server's own databases. */
const SERVER_DATABASE_READS: ReadonlyMap<string, readonly Uint8Array[]> = new Map([
  ["local", [oplogEdgeRead(1), oplogEdgeRead(-1)].map((doc) => BSON.serialize(doc, { ignoreUndefined: false }))],
  ["config", [BSON.serialize(oldestPreImageRead(), { ignoreUndefined: false })]],
]);

/** True when `doc` encodes to exactly one of `allowed`. */
function isExactRead(doc: CommandDocument, allowed: readonly Uint8Array[]): boolean {
  let bytes: Uint8Array;
  try {
    bytes = BSON.serialize(doc, { ignoreUndefined: false });
  } catch {
    return false;
  }
  return allowed.some((candidate) => Buffer.compare(candidate, bytes) === 0);
}

export type CommandKind = "read" | "write" | "forbidden";

export interface CommandVerdict {
  kind: CommandKind;
  /** The command name when it is a plain identifier, otherwise a placeholder, so refusals never echo arbitrary input. */
  name: string;
  reason: string | null;
}

export type CommandPhase = "read" | "apply";

export class CommandRefusedError extends Error {
  readonly command: string;
  readonly reason: string;

  constructor(command: string, reason: string) {
    super(`refused ${command}: ${reason}`);
    this.name = "CommandRefusedError";
    this.command = command;
    this.reason = reason;
  }
}

const COMMAND_NAME = /^[A-Za-z][A-Za-z0-9]{0,63}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * True when a `$out` or `$merge` key appears anywhere in the pipeline. The
 * server only accepts them as the last top-level stage, but searching every
 * depth costs nothing and refuses a nested one the server might accept in a
 * future version.
 */
function pipelineWrites(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(pipelineWrites);
  if (!isRecord(value)) return false;
  return Object.entries(value).some(([key, item]) => key === "$out" || key === "$merge" || pipelineWrites(item));
}

/** Classifies a plain decoded document; the guard always passes it the wire copy from `toWire`. */
export function classifyCommand(database: DatabaseName, doc: CommandDocument): CommandVerdict {
  const forbidden = (name: string, reason: string): CommandVerdict => ({ kind: "forbidden", name, reason });

  if (!isRecord(doc)) return forbidden("(not a document)", "a command must be a document");
  const first = Object.keys(doc)[0];
  if (first === undefined) return forbidden("(empty)", "a command needs a name");
  const name = COMMAND_NAME.test(first) ? first : "(unnamed)";
  const serverReads = SERVER_DATABASE_READS.get(database);
  if (serverReads !== undefined) {
    return isExactRead(doc, serverReads)
      ? { kind: "read", name, reason: null }
      : forbidden(name, `only the oplog-window reads may run on the ${database} database`);
  }
  if (database !== "target" && database !== "admin") return forbidden(name, "unknown database");

  if (READ_COMMANDS.has(name)) {
    if (name === "aggregate" && pipelineWrites(doc.pipeline)) {
      return forbidden(name, "a pipeline with $out or $merge is a write");
    }
    // A projection keeps verify reading the fields it checks, not whole
    // documents that would carry personal data into memory and error text.
    if (name === "find" && !(isRecord(doc.projection) && Object.keys(doc.projection).length > 0)) {
      return forbidden(name, "find needs a non-empty projection");
    }
    return { kind: "read", name, reason: null };
  }

  const home = WRITE_COMMANDS.get(name);
  if (home !== undefined) {
    if (database !== home) return forbidden(name, `runs only on the ${home} database`);
    if (name === "collMod" || name === "update") {
      const collection = doc[name];
      if (typeof collection !== "string" || collection === "" || collection.startsWith("system.")) {
        return forbidden(name, "needs a named, non-system collection");
      }
    }
    return { kind: "write", name, reason: null };
  }

  return forbidden(name, "not on the ops-run allowlist");
}

/**
 * The command exactly as the driver will encode it, or null when it does not
 * encode. `ignoreUndefined: false` matches the driver's default (undefined is
 * sent as null), and `promoteValues: false` keeps Int32, Double and Long
 * wrappers, so re-encoding the copy gives the same bytes as the original.
 */
function toWire(doc: CommandDocument): CommandDocument | null {
  try {
    return BSON.deserialize(BSON.serialize(doc, { ignoreUndefined: false }), { promoteValues: false, bsonRegExp: true });
  } catch {
    return null;
  }
}

export interface CommandGuard {
  /** Hand this to steps; never the inner connection. */
  readonly db: OpsDb;
  /** Only main() moves the phase, and only after the digest and G4 checks pass. */
  setPhase(phase: CommandPhase): void;
  /** Commands handed to the driver so far. */
  readonly sent: { reads: number; writes: number };
}

export function createCommandGuard(inner: OpsDb): CommandGuard {
  let phase: CommandPhase = "read";
  const sent = { reads: 0, writes: 0 };

  const db: OpsDb = {
    command(database: DatabaseName, doc: CommandDocument): Promise<CommandReply> {
      const wire = toWire(doc);
      if (wire === null) {
        return Promise.reject(new CommandRefusedError("(not encodable)", "the command does not encode as BSON"));
      }
      const verdict = classifyCommand(database, wire);
      if (verdict.kind === "forbidden") {
        return Promise.reject(new CommandRefusedError(verdict.name, verdict.reason ?? "refused"));
      }
      if (verdict.kind === "write" && phase !== "apply") {
        return Promise.reject(new CommandRefusedError(verdict.name, "writes are refused outside the apply phase"));
      }
      if (verdict.kind === "write") sent.writes += 1;
      else sent.reads += 1;
      return inner.command(database, wire);
    },
  };

  return {
    db,
    setPhase(next: CommandPhase) {
      phase = next;
    },
    get sent() {
      return { ...sent };
    },
  };
}
