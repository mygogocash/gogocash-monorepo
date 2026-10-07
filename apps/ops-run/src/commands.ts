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
 * names at all: only the fixed reads built below (the oplog-window timestamps
 * and the preimage-storage oplog sizes), matched byte for byte, so a wider
 * projection, another sort or another collection is refused there. A
 * listed database (`listed:<name>`, any other non-system database, for the
 * images-coverage check) is held to one such read, `listCollectionsRead()`,
 * so no write, `find` or `aggregate` can reach it in any phase.
 *
 * `insert` is allowed into one collection only, the plan's `sync_barrier`
 * (#3016), and only as one `{_id, at}` barrier document per command, which
 * is all the insert-only ops_barrier role (#3015 G6) may write.
 *
 * `rolesInfo` is held to one command on admin, `rolesInfoRead()`, matched
 * byte for byte: the g6-roles-drift check's read (#3015 G6 step 5).
 *
 * `createRole`, `updateRole` and `dropRole` are allowed on admin only, and
 * only for a role name in the g6-roles/v1 plan (`G6_PLAN_ROLE_NAMES`), so the
 * digest-gated g6-roles-create and g6-roles-revoke steps can apply the plan
 * without opening grantRolesToUser, createUser or an unplanned role (#3042).
 */
import { BSON } from "mongodb";

import { G6_PLAN_ROLE_NAMES } from "../../../scripts/migration/lib/g6-roles.mjs";
import type { CommandDocument, CommandReply, DatabaseName, ListedDatabase, OpsDb } from "./types.ts";

const G6_PLAN_ROLE_NAME_SET: ReadonlySet<string> = new Set(G6_PLAN_ROLE_NAMES as readonly string[]);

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
  "dbStats",
]);

/**
 * Reads held to one database. preimage-storage sends `dbStats` to the target
 * only, so admin (or any other database) gets no `dbStats` either.
 */
const READ_COMMAND_HOMES: ReadonlyMap<string, DatabaseName> = new Map<string, DatabaseName>([["dbStats", "target"]]);

/** Each write command and the only database it may run on. */
const WRITE_COMMANDS: ReadonlyMap<string, DatabaseName> = new Map<string, DatabaseName>([
  ["collMod", "target"],
  ["update", "target"],
  ["insert", "target"],
  ["replSetResizeOplog", "admin"],
  ["setClusterParameter", "admin"],
  ["createRole", "admin"],
  ["updateRole", "admin"],
  ["dropRole", "admin"],
]);

/** The only top-level fields a G6 plan createRole / updateRole may carry. */
const ROLE_UPSERT_FIELDS: ReadonlySet<string> = new Set(["createRole", "updateRole", "privileges", "roles"]);

/**
 * Why `doc` is not a G6 plan role create/update, or null when it is one: a
 * known plan role name, a privileges array, and roles: [] (no inheritance).
 * Never quotes the privileges.
 */
function roleUpsertProblem(doc: CommandDocument, verb: "createRole" | "updateRole"): string | null {
  if (!Object.keys(doc).every((key) => ROLE_UPSERT_FIELDS.has(key))) {
    return "a role create or update takes only privileges and roles";
  }
  const role = doc[verb];
  if (typeof role !== "string" || !G6_PLAN_ROLE_NAME_SET.has(role)) {
    return "names only a g6-roles/v1 plan role";
  }
  if (!Array.isArray(doc.privileges)) return "needs a privileges array";
  if (!Array.isArray(doc.roles) || doc.roles.length !== 0) {
    return "a plan role inherits no role (roles must be [])";
  }
  return null;
}

/** Why `doc` is not a G6 plan dropRole, or null when it is one. */
function dropRoleProblem(doc: CommandDocument): string | null {
  if (Object.keys(doc).join(",") !== "dropRole") return "a dropRole takes only the role name";
  const role = doc.dropRole;
  if (typeof role !== "string" || !G6_PLAN_ROLE_NAME_SET.has(role)) {
    return "names only a g6-roles/v1 plan role";
  }
  return null;
}

/**
 * The barrier collection of the zero-loss plan (§8 step 2, §8.1 flip step 1,
 * §9.4 T+15), in the target database: the only collection `insert` may
 * reach, and only with one barrier document (see `barrierInsertProblem`).
 */
export const SYNC_BARRIER_COLLECTION = "sync_barrier";

/**
 * A barrier `_id`: `barrier-<UTC second as YYYYMMDDTHHMMSSZ>-<8 lower-case
 * hex>`. A string, so the forward bridge keys its raw.docs row by the exact
 * BSON of `{_id: <id>}`, and never a 24-hex id the ledger checker refuses.
 * apps/sync-bridge/src/flip/barrier.ts accepts the same shape.
 */
export const SYNC_BARRIER_ID_PATTERN = /^barrier-\d{8}T\d{6}Z-[0-9a-f]{8}$/;

/** The only top-level fields a barrier insert may carry. */
const BARRIER_INSERT_FIELDS: ReadonlySet<string> = new Set(["insert", "documents", "ordered", "writeConcern"]);

/**
 * Why `doc` is not a barrier insert, or null when it is one: into
 * sync_barrier, exactly one document, and that document exactly
 * `{_id: <barrier id>, at: <date>}`. Never quotes the document.
 */
function barrierInsertProblem(doc: CommandDocument): string | null {
  if (doc.insert !== SYNC_BARRIER_COLLECTION) return `inserts only into ${SYNC_BARRIER_COLLECTION}`;
  if (!Object.keys(doc).every((key) => BARRIER_INSERT_FIELDS.has(key))) {
    return "a barrier insert takes only documents, ordered and writeConcern";
  }
  const documents = doc.documents;
  if (!Array.isArray(documents) || documents.length !== 1) return "inserts exactly one barrier document";
  const barrier: unknown = documents[0];
  if (
    !isRecord(barrier) ||
    Object.keys(barrier).sort().join(",") !== "_id,at" ||
    typeof barrier._id !== "string" ||
    !SYNC_BARRIER_ID_PATTERN.test(barrier._id) ||
    !(barrier.at instanceof Date)
  ) {
    return "a barrier document is exactly {_id: <barrier id>, at: <date>}";
  }
  return null;
}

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

/**
 * The oplog's sizes, for the preimage-storage check (#3014): `size` and
 * `maxSize` are the g5-runbook worksheet's `O_now` and `O_max`, and
 * `storageSize` is the oplog's bytes on disk. `$collStats` alone would also
 * return the host name and every WiredTiger statistic, so the `$project`
 * keeps the three sizes and nothing else.
 */
export function oplogStorageRead(): CommandDocument {
  return {
    aggregate: "oplog.rs",
    pipeline: [
      { $collStats: { storageStats: {} } },
      { $project: { _id: 0, size: "$storageStats.size", maxSize: "$storageStats.maxSize", storageSize: "$storageStats.storageSize" } },
    ],
    cursor: {},
    maxTimeMS: SERVER_READ_MAX_TIME_MS,
  };
}

/**
 * The one command the guard allows on a listed database, for the
 * images-coverage check: every collection with its options (`nameOnly: false`,
 * so `changeStreamPreAndPostImages` is in the reply), whatever the connected
 * user's own collection privileges (`authorizedCollections: false`, so a
 * missing privilege is an error rather than a shorter list). The reply carries
 * collection names and options, never document values. images-on and
 * images-off send the same command on the target.
 */
export function listCollectionsRead(): CommandDocument {
  return { listCollections: 1, nameOnly: false, authorizedCollections: false };
}

const LISTED_PREFIX = "listed:";
/** MongoDB's limit is 64 bytes; target.ts already caps the target at 63 characters. */
const LISTED_NAME_MAX_BYTES = 63;
/** The characters MongoDB refuses in a database name on Unix: / \ . space " $ and NUL. */
const LISTED_NAME_FORBIDDEN = /[\/\\. "$\0]/;
/** Each has its own handle and rules; none may be reached as a listed database. */
const SERVER_DATABASE_NAMES: ReadonlySet<string> = new Set(["admin", "local", "config"]);

/** Why `name` cannot be a listed database, or null when it can. Never quotes the name. */
function listedNameProblem(name: string): string | null {
  if (name === "") return "is empty";
  if (Buffer.byteLength(name, "utf8") > LISTED_NAME_MAX_BYTES) return `is over ${LISTED_NAME_MAX_BYTES} bytes`;
  if (LISTED_NAME_FORBIDDEN.test(name)) return "contains a character MongoDB refuses in a database name";
  if (SERVER_DATABASE_NAMES.has(name)) return "is a server database (admin, local or config)";
  return null;
}

/**
 * The guard's handle for a database `listDatabases` returned. It throws for a
 * name that is empty, over 63 bytes, contains `/`, `\`, `.`, a space, `"`,
 * `$` or NUL, or is admin, local or config. The error never quotes the name.
 */
export function listedDatabase(name: string): ListedDatabase {
  const problem = listedNameProblem(name);
  if (problem !== null) throw new Error(`a listed database name ${problem}; the name is not echoed.`);
  return `${LISTED_PREFIX}${name}`;
}

/** The encoded form of every command allowed on the server's own databases. */
const SERVER_DATABASE_READS: ReadonlyMap<string, readonly Uint8Array[]> = new Map([
  ["local", [oplogEdgeRead(1), oplogEdgeRead(-1), oplogStorageRead()].map((doc) => BSON.serialize(doc, { ignoreUndefined: false }))],
  ["config", [BSON.serialize(oldestPreImageRead(), { ignoreUndefined: false })]],
]);

/**
 * The g6-roles-drift check's read (#3015, G6 step 5): every custom role
 * defined in admin with its own privileges. It returns role names, resources
 * and actions only, never a user or a credential, and needs `viewRole` on
 * admin. The guard allows no other `rolesInfo`, so a wider form
 * (`showAuthenticationRestrictions`, `showBuiltinRoles`, another database)
 * is refused.
 */
export function rolesInfoRead(): CommandDocument {
  return { rolesInfo: 1, showPrivileges: true };
}

interface ExactRead {
  home: DatabaseName;
  allowed: readonly Uint8Array[];
}

/**
 * Reads on target or admin held to exact commands, matched byte for byte
 * like the server-database reads, each on one database.
 */
const EXACT_READS: ReadonlyMap<string, ExactRead> = new Map<string, ExactRead>([
  ["rolesInfo", { home: "admin", allowed: [BSON.serialize(rolesInfoRead(), { ignoreUndefined: false })] }],
]);

/** The encoded form of the only command allowed on a listed database. */
const LISTED_DATABASE_READS: readonly Uint8Array[] = [BSON.serialize(listCollectionsRead(), { ignoreUndefined: false })];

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
      : forbidden(name, `only the fixed oplog-window and preimage-storage reads may run on the ${database} database`);
  }
  if (typeof database === "string" && database.startsWith(LISTED_PREFIX)) {
    // target.ts validates the name again before selecting the database; this
    // copy keeps the guard from passing a server database under the prefix.
    if (listedNameProblem(database.slice(LISTED_PREFIX.length)) !== null) {
      return forbidden(name, "a listed database needs a valid, non-server database name");
    }
    return isExactRead(doc, LISTED_DATABASE_READS)
      ? { kind: "read", name, reason: null }
      : forbidden(name, "only the images-coverage listCollections may run on a listed database");
  }
  if (database !== "target" && database !== "admin") return forbidden(name, "unknown database");

  if (READ_COMMANDS.has(name)) {
    const readHome = READ_COMMAND_HOMES.get(name);
    if (readHome !== undefined && database !== readHome) return forbidden(name, `runs only on the ${readHome} database`);
    const exact = EXACT_READS.get(name);
    if (exact !== undefined && (database !== exact.home || !isExactRead(doc, exact.allowed))) {
      return forbidden(name, `only the fixed g6-roles-drift read may run, on the ${exact.home} database`);
    }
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
    if (name === "insert") {
      const problem = barrierInsertProblem(doc);
      if (problem !== null) return forbidden(name, problem);
    }
    if (name === "createRole" || name === "updateRole") {
      const problem = roleUpsertProblem(doc, name);
      if (problem !== null) return forbidden(name, problem);
    }
    if (name === "dropRole") {
      const problem = dropRoleProblem(doc);
      if (problem !== null) return forbidden(name, problem);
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
