/**
 * The bridge configuration: the command from argv, the two targets from the
 * environment, and nothing else.
 *
 * Connection strings come only from SYNC_BRIDGE_MONGO_URI and
 * SYNC_BRIDGE_PG_URL, never from argv, so they stay out of shell history and
 * the process list. This mirrors apps/ops-run/src/target.ts (parseTarget)
 * without importing it: the Mongo URI must name an application database (the
 * driver's silent default, `test`, is a real database name on preview), and
 * `admin`, `local` and `config` are refused.
 *
 * Value safety. No error message echoes a URI, host, user or password, and the
 * parsed `uri` and `url` are non-enumerable, so JSON.stringify and
 * util.inspect of a config never show them. A target is identified by its
 * `fingerprint`, a 16-hex sha256 prefix over the scheme, the sorted
 * lower-cased hosts and the database: equal for the same target whatever the
 * credentials, options or host order, and it never contains a host name.
 */
import { createHash } from "node:crypto";

import { compareTs, type OplogTs } from "../../../packages/data-model/src/archive/oplog.ts";

export type ConfigErrorCode =
  | "MONGO_URI_MISSING"
  | "MONGO_URI_INVALID"
  | "MONGO_URI_NO_DATABASE"
  | "MONGO_URI_SERVER_DATABASE"
  | "PG_URL_MISSING"
  | "PG_URL_INVALID"
  | "PG_URL_SSLMODE"
  | "START_NOW_REFUSED"
  | "ARCHIVE_META_INVALID"
  | "ARCHIVE_OPLOG_EMPTY"
  | "USAGE";

export class ConfigError extends Error {
  readonly code: ConfigErrorCode;

  constructor(code: ConfigErrorCode, message: string) {
    super(message);
    this.name = "ConfigError";
    this.code = code;
  }
}

export interface MongoTarget {
  readonly database: string;
  readonly fingerprint: string;
  /** Non-enumerable. */
  readonly uri: string;
}

export interface PgTarget {
  readonly fingerprint: string;
  /** Non-enumerable. */
  readonly url: string;
}

export interface BridgeConfig {
  readonly command: "init" | "run";
  /** The archive-meta/v1 file for `init`; null for `run`. */
  readonly archiveMetaPath: string | null;
  readonly mongo: MongoTarget;
  readonly pg: PgTarget;
}

export interface ArchiveBounds {
  /** archive-meta oplog.first_ts: the inclusive stream start (plan §6.1). */
  readonly startAt: OplogTs;
  /** archive-meta oplog.last_ts: T0, the snapshot point. */
  readonly t0: OplogTs;
}

const MONGO_ENV = "SYNC_BRIDGE_MONGO_URI";
const PG_ENV = "SYNC_BRIDGE_PG_URL";

const USAGE_TEXT =
  "usage: sync-bridge init --archive-meta <path> | sync-bridge run " +
  `(connection strings come from ${MONGO_ENV} and ${PG_ENV} only)`;

const CONNECTION_STRING = /[a-z][a-z0-9+.-]*:\/\//i;
const MONGO_SHAPE = /^(mongodb(?:\+srv)?):\/\/([^/?#]+)(\/[^?#]*)?(\?[^#]*)?$/i;
const PG_SHAPE = /^(postgres(?:ql)?):\/\/([^/?#]+)(\/[^?#]*)?(\?[^#]*)?$/i;
const HOST = /^(?:[a-z0-9-]+(?:\.[a-z0-9-]+)*|\[[0-9a-f:.]+\])(?::(\d{1,5}))?$/;
/** Stricter than either server, so a name is always safe to print. */
const DATABASE_NAME = /^[A-Za-z0-9_-]{1,63}$/;
const SERVER_DATABASES = new Set(["admin", "local", "config"]);
/**
 * Query parameters the bridge accepts on the Postgres URL. node-postgres also
 * reads host, port, user, password and database from the query string, where
 * they would silently override the URL the fingerprint describes.
 */
const PG_PARAMETERS = new Set(["sslmode", "sslrootcert", "sslcert", "sslkey", "sslnegotiation"]);
const UINT32_MAX = 0xffff_ffff;

function fingerprint(scheme: string, hosts: readonly string[], database: string): string {
  return createHash("sha256").update(`${scheme}\n${hosts.join(",")}\n${database}`).digest("hex").slice(0, 16);
}

/** Lower-cased hosts with the default port made explicit, de-duplicated and sorted, or null if any is unreadable. */
function normalizeHosts(authority: string, defaultPort: number | null): string[] | null {
  // Everything before the last `@` is credentials and is never kept.
  const hosts = authority.slice(authority.lastIndexOf("@") + 1).toLowerCase().split(",");
  const normalized: string[] = [];
  for (const host of hosts) {
    const match = HOST.exec(host);
    if (match === null) return null;
    normalized.push(match[1] === undefined && defaultPort !== null ? `${host}:${defaultPort}` : host);
  }
  return [...new Set(normalized)].sort();
}

function decodeDatabase(path: string | undefined): string | null {
  try {
    return decodeURIComponent((path ?? "").slice(1));
  } catch {
    return null;
  }
}

function withSecret<T extends object, K extends string>(target: T, key: K, value: string): T & Record<K, string> {
  return Object.freeze(Object.defineProperty(target, key, { value, enumerable: false })) as T & Record<K, string>;
}

function parseMongoUri(raw: string | undefined): MongoTarget {
  const uri = raw?.trim() ?? "";
  if (uri === "") throw new ConfigError("MONGO_URI_MISSING", `${MONGO_ENV} is not set`);
  const match = MONGO_SHAPE.exec(uri);
  if (match === null) {
    throw new ConfigError("MONGO_URI_INVALID", `${MONGO_ENV} is not a mongodb:// or mongodb+srv:// connection string (value not echoed)`);
  }
  const scheme = match[1]!.toLowerCase();
  const hosts = normalizeHosts(match[2]!, scheme === "mongodb" ? 27017 : null);
  if (hosts === null) {
    throw new ConfigError("MONGO_URI_INVALID", `${MONGO_ENV} has a host list the bridge cannot read (value not echoed)`);
  }
  const database = decodeDatabase(match[3]);
  if (database === null) {
    throw new ConfigError("MONGO_URI_INVALID", `${MONGO_ENV} has a database name that is not valid percent-encoding (value not echoed)`);
  }
  if (database === "") {
    throw new ConfigError("MONGO_URI_NO_DATABASE", `${MONGO_ENV} names no database; the bridge needs an explicit /<database> in the path`);
  }
  if (!DATABASE_NAME.test(database)) {
    throw new ConfigError("MONGO_URI_INVALID", `${MONGO_ENV} names a database the bridge does not accept (letters, digits, '_' and '-' only; value not echoed)`);
  }
  if (SERVER_DATABASES.has(database)) {
    throw new ConfigError("MONGO_URI_SERVER_DATABASE", `${MONGO_ENV} names the server database ${database}; name the application database instead`);
  }
  return withSecret({ database, fingerprint: fingerprint(scheme, hosts, database) }, "uri", uri);
}

function parsePgUrl(raw: string | undefined): PgTarget {
  const url = raw?.trim() ?? "";
  if (url === "") throw new ConfigError("PG_URL_MISSING", `${PG_ENV} is not set`);
  const match = PG_SHAPE.exec(url);
  if (match === null) {
    throw new ConfigError("PG_URL_INVALID", `${PG_ENV} is not a postgres:// or postgresql:// connection string without a fragment (value not echoed)`);
  }
  const hosts = normalizeHosts(match[2]!, 5432);
  if (hosts === null || hosts.length !== 1) {
    throw new ConfigError("PG_URL_INVALID", `${PG_ENV} must name exactly one host the bridge can read (value not echoed)`);
  }
  const database = decodeDatabase(match[3]);
  if (database === null || database === "" || !DATABASE_NAME.test(database)) {
    throw new ConfigError("PG_URL_INVALID", `${PG_ENV} must name a database in its path (letters, digits, '_' and '-' only; value not echoed)`);
  }
  const params = new URLSearchParams((match[4] ?? "").slice(1));
  const seen = new Set<string>();
  for (const name of params.keys()) {
    if (!PG_PARAMETERS.has(name)) {
      throw new ConfigError("PG_URL_INVALID", `${PG_ENV} has a query parameter the bridge does not accept (only ${[...PG_PARAMETERS].join(", ")}; value not echoed)`);
    }
    // node-postgres keeps the last of a repeated parameter.
    if (seen.has(name)) throw new ConfigError("PG_URL_INVALID", `${PG_ENV} repeats the ${name} parameter`);
    seen.add(name);
  }
  if (params.get("sslmode") !== "verify-full") {
    throw new ConfigError("PG_URL_SSLMODE", `${PG_ENV} must set sslmode=verify-full, so the server certificate and host name are verified`);
  }
  return withSecret({ fingerprint: fingerprint("postgresql", hosts, database) }, "url", url);
}

interface ParsedArgs {
  command: "init" | "run";
  archiveMetaPath: string | null;
}

function parseArgs(argv: readonly string[]): ParsedArgs {
  // Before anything else, so no later error can echo one.
  if (argv.some((arg) => CONNECTION_STRING.test(arg))) {
    throw new ConfigError(
      "USAGE",
      `a connection string was passed as an argument (not echoed); the bridge reads ${MONGO_ENV} and ${PG_ENV} only`,
    );
  }
  // The bridge starts from a stored resume token or the archive-derived start,
  // never from "now" or any other operator-chosen point (plan §7.3).
  if (argv.some((arg) => arg.startsWith("--start"))) {
    throw new ConfigError(
      "START_NOW_REFUSED",
      "the bridge never takes a start point from argv; it resumes from its stored token or starts at the archive-meta oplog start",
    );
  }

  const [command, ...rest] = argv;
  if (command !== "init" && command !== "run") throw new ConfigError("USAGE", USAGE_TEXT);

  let archiveMetaPath: string | null = null;
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index]!;
    const eq = arg.indexOf("=");
    const flag = eq === -1 ? arg : arg.slice(0, eq);
    if (command !== "init" || flag !== "--archive-meta") {
      throw new ConfigError("USAGE", `unexpected argument for ${command} (not echoed). ${USAGE_TEXT}`);
    }
    let value: string | undefined = eq === -1 ? undefined : arg.slice(eq + 1);
    if (value === undefined) {
      const next = rest[index + 1];
      if (next !== undefined && !next.startsWith("--")) {
        value = next;
        index += 1;
      }
    }
    if (value === undefined || value === "") throw new ConfigError("USAGE", "--archive-meta needs a path");
    if (archiveMetaPath !== null) throw new ConfigError("USAGE", "--archive-meta was given more than once");
    archiveMetaPath = value;
  }
  if (command === "init" && archiveMetaPath === null) {
    throw new ConfigError("USAGE", "init needs --archive-meta <path>, the archive-meta/v1 file of the seeding archive");
  }
  return { command, archiveMetaPath };
}

/** argv first, so a usage refusal never depends on, or reads, the environment. */
export function parseConfig(argv: readonly string[], env: Readonly<Record<string, string | undefined>>): BridgeConfig {
  const args = parseArgs(argv);
  const mongo = parseMongoUri(env[MONGO_ENV]);
  const pg = parsePgUrl(env[PG_ENV]);
  return Object.freeze({ command: args.command, archiveMetaPath: args.archiveMetaPath, mongo, pg });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUint32(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= UINT32_MAX;
}

function readTs(value: unknown, field: string): OplogTs {
  if (!isRecord(value) || !isUint32(value.t) || !isUint32(value.i)) {
    throw new ConfigError("ARCHIVE_META_INVALID", `archive-meta oplog.${field} is not a {t, i} timestamp of two uint32 values`);
  }
  return { t: value.t, i: value.i };
}

/**
 * The stream bounds from an archive-meta/v1 file (packages/data-model
 * bin/archive-meta.ts): the start is oplog.first_ts (inclusive) and T0 is
 * oplog.last_ts (plan §6.1). An archive whose oplog is empty has null bounds;
 * its fallback start (the key's time minus 10 minutes) is out of scope here,
 * so it is refused.
 */
export function parseArchiveMeta(json: string): ArchiveBounds {
  let meta: unknown;
  try {
    meta = JSON.parse(json);
  } catch {
    // The parser's message quotes the input; it is never passed on.
    throw new ConfigError("ARCHIVE_META_INVALID", "the archive-meta file is not valid JSON");
  }
  if (!isRecord(meta) || meta.schema !== "archive-meta/v1") {
    throw new ConfigError("ARCHIVE_META_INVALID", "the archive-meta file is not archive-meta/v1");
  }
  const oplog = meta.oplog;
  if (!isRecord(oplog) || !("first_ts" in oplog) || !("last_ts" in oplog)) {
    throw new ConfigError("ARCHIVE_META_INVALID", "the archive-meta file has no oplog.first_ts and oplog.last_ts");
  }
  if (oplog.first_ts === null || oplog.last_ts === null) {
    throw new ConfigError(
      "ARCHIVE_OPLOG_EMPTY",
      "the archive's oplog is empty (null bounds); the empty-oplog fallback start is not supported, so take a fresh archive",
    );
  }
  const startAt = readTs(oplog.first_ts, "first_ts");
  const t0 = readTs(oplog.last_ts, "last_ts");
  if (compareTs(startAt, t0) > 0) {
    throw new ConfigError("ARCHIVE_META_INVALID", "archive-meta oplog.first_ts is after oplog.last_ts");
  }
  return { startAt, t0 };
}
